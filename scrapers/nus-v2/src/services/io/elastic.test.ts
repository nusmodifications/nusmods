import ElasticPersist, { chunkBulkBody } from './elastic';
import { ModuleInformation } from '../../types/modules';
import logger from '../logger';

const client = vi.hoisted(() => ({
  bulk: vi.fn(),
  delete: vi.fn(),
  helpers: { scrollDocuments: vi.fn() },
  indices: { create: vi.fn(), putMapping: vi.fn() },
  search: vi.fn(),
}));

vi.mock('@elastic/elasticsearch', () => ({
  Client: vi.fn(function Client() {
    return client;
  }),
}));

function makeModules(count: number) {
  return Array.from(
    { length: count },
    (_, i) => ({ moduleCode: `MOD${i}`, title: 'Module' }) as unknown as ModuleInformation,
  );
}

function bulkResponse(body: Array<any>) {
  return {
    body: { items: body.filter((_, i) => i % 2 === 0).map(() => ({ index: { status: 200 } })) },
  };
}

function responseError(statusCode: number, body?: unknown) {
  return Object.assign(new Error('Response Error'), {
    meta: { body, statusCode },
    name: 'ResponseError',
  });
}

beforeEach(() => {
  client.indices.create.mockResolvedValue({});
  client.indices.putMapping.mockResolvedValue({});
  client.bulk.mockImplementation(({ body }) => Promise.resolve(bulkResponse(body)));
});

afterEach(() => {
  vi.useRealTimers();
});

describe(chunkBulkBody, () => {
  test('should split by document count', () => {
    const body = makeModules(2500).flatMap((module) => [
      { index: { _id: module.moduleCode } },
      module,
    ]);
    expect(chunkBulkBody(body).map((chunk) => chunk.length)).toEqual([2000, 2000, 1000]);
  });

  test('should split by payload size and keep action and document together', () => {
    const big = 'x'.repeat(2_400_000);
    const body = ['A', 'B', 'C'].flatMap((id) => [{ index: { _id: id } }, { description: big }]);
    const chunks = chunkBulkBody(body);

    expect(chunks.map((chunk) => chunk.length)).toEqual([4, 2]);
    expect(chunks[1][0]).toEqual({ index: { _id: 'C' } });
  });

  test('should count multi-byte characters by their UTF-8 size', () => {
    // 900k three-byte characters: 2.7 MB of UTF-8, but only 900k UTF-16 code units
    const wide = '\u5b57'.repeat(900_000);
    const body = ['A', 'B'].flatMap((id) => [{ index: { _id: id } }, { description: wide }]);

    expect(chunkBulkBody(body).map((chunk) => chunk.length)).toEqual([2, 2]);
  });

  test('should keep a chunk that is exactly at the byte limit', () => {
    // Each pair is 31 bytes plus the description: two pairs come to exactly 5 MiB
    const description = 'x'.repeat((5 * 1024 * 1024) / 2 - 31);
    const body = ['A', 'B'].flatMap((id) => [{ index: { _id: id } }, { d: description }]);

    expect(chunkBulkBody(body).map((chunk) => chunk.length)).toEqual([4]);
  });

  test('should send a single oversized document on its own', () => {
    const body = [{ index: { _id: 'A' } }, { description: 'x'.repeat(6_000_000) }];
    expect(chunkBulkBody(body)).toEqual([body]);
  });
});

describe('ElasticPersist', () => {
  test('should send large module lists in several bulk requests', async () => {
    await new ElasticPersist().moduleInfo(makeModules(2500));

    expect(client.bulk).toHaveBeenCalledTimes(3);
    expect(client.bulk.mock.calls.map(([{ body }]) => body.length)).toEqual([2000, 2000, 1000]);
  });

  test('should not call bulk for an empty module list', async () => {
    await new ElasticPersist().moduleInfo([]);

    expect(client.bulk).not.toHaveBeenCalled();
  });

  test('should keep sending chunks when some items in a chunk fail', async () => {
    vi.spyOn(logger, 'error').mockImplementation(() => true);
    client.bulk.mockResolvedValueOnce({
      body: {
        items: [{ index: { error: { type: 'es_rejected_execution_exception' }, status: 429 } }],
      },
    });

    await expect(new ElasticPersist().moduleInfo(makeModules(1500))).resolves.toBeUndefined();
    expect(client.bulk).toHaveBeenCalledTimes(2);
  });

  test('should retry a bulk request that timed out', async () => {
    vi.useFakeTimers();
    const timeout = Object.assign(new Error('Request timed out'), { name: 'TimeoutError' });
    client.bulk.mockRejectedValueOnce(timeout);

    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => true);

    const done = new ElasticPersist().moduleInfo(makeModules(2));
    await vi.advanceTimersByTimeAsync(999);
    expect(client.bulk).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await done;

    expect(client.bulk).toHaveBeenCalledTimes(2);
    // Logged under `err` so the serializer drops the request body held in error.meta
    expect(warn).toHaveBeenCalledWith(
      { attempt: 1, delay: 1000, err: timeout },
      'Retrying Elasticsearch bulk request',
    );
  });

  test('should give up after three attempts', async () => {
    vi.useFakeTimers();
    client.bulk.mockRejectedValue(responseError(429));

    const done = new ElasticPersist().moduleInfo(makeModules(2));
    const assertion = expect(done).rejects.toMatchObject({ meta: { statusCode: 429 } });
    await vi.advanceTimersByTimeAsync(2999);
    expect(client.bulk).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    await assertion;

    expect(client.bulk).toHaveBeenCalledTimes(3);
  });

  test('should not retry other bulk errors', async () => {
    client.bulk.mockRejectedValue(responseError(400));

    await expect(new ElasticPersist().moduleInfo(makeModules(2))).rejects.toMatchObject({
      meta: { statusCode: 400 },
    });
    expect(client.bulk).toHaveBeenCalledTimes(1);
  });

  test('should return every module code, beyond the 20k result window', async () => {
    const codes = makeModules(21_000).map((module) => module.moduleCode);
    // A single search, as used before, returns at most index.max_result_window (20k) hits
    client.search.mockResolvedValue({
      body: {
        hits: { hits: codes.slice(0, 20_000).map((moduleCode) => ({ _source: { moduleCode } })) },
      },
    });
    client.helpers.scrollDocuments.mockImplementation(async function* scrollDocuments() {
      for (const moduleCode of codes) {
        yield { moduleCode };
      }
    });

    const result = await new ElasticPersist().getModuleCodes();

    expect(result).toHaveLength(21_000);
    expect(result[20_999]).toBe('MOD20999');
    expect(client.helpers.scrollDocuments).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({ _source: 'moduleCode' }),
        index: 'modules_v2',
      }),
    );
  });

  test('should ignore an index that already exists', async () => {
    client.indices.create.mockRejectedValue(
      responseError(400, { error: { type: 'resource_already_exists_exception' } }),
    );

    await new ElasticPersist().moduleInfo(makeModules(1));
    expect(client.indices.putMapping).toHaveBeenCalled();
  });

  test('should rethrow index errors that have no response body', async () => {
    const error = responseError(502);
    client.indices.create.mockRejectedValue(error);

    const logError = vi.spyOn(logger, 'error').mockImplementation(() => true);

    await expect(new ElasticPersist().moduleInfo(makeModules(1))).rejects.toBe(error);
    expect(logError).toHaveBeenCalledWith({ err: error }, 'Failed to create Elasticsearch index');
  });

  test('should skip deleting a module that is not in the index', async () => {
    client.delete.mockRejectedValue(responseError(404, { result: 'not_found' }));

    await expect(new ElasticPersist().deleteModule('CS1010S')).resolves.toBeUndefined();
  });

  test('should log and rethrow other delete errors', async () => {
    const error = responseError(502);
    client.delete.mockRejectedValue(error);
    const logError = vi.spyOn(logger, 'error').mockImplementation(() => true);

    await expect(new ElasticPersist().deleteModule('CS1010S')).rejects.toBe(error);
    expect(logError).toHaveBeenCalledWith(
      { err: error, moduleCode: 'CS1010S' },
      'Failed to delete module from Elasticsearch',
    );
  });
});

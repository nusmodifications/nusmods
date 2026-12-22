import { Client } from '@elastic/elasticsearch';

import { Persist } from '../../types/persist';
import { ModuleCode, ModuleInformation } from '../../types/modules';
import config from '../../config';
import logger from '../logger';

const INDEX_NAME = 'modules_v2';

// Keep each bulk request well below the size that times out with the full corpus
const BULK_MAX_DOCUMENTS = 1000;
const BULK_MAX_BYTES = 5 * 1024 * 1024;
// By default the client already retries connection errors and 502/503/504, but not timeouts or 429
const BULK_MAX_ATTEMPTS = 3;
const BULK_RETRY_DELAY_MS = 1000;
const SCROLL_PAGE_SIZE = 5000;

// Tokenizes a string into an array of digits
const first_digit_tokenizer = {
  pattern: '[1-9]{1}',
  type: 'simple_pattern',
};

// Only pick the first token
const first_token_limit_filter = {
  max_token_count: 1,
  type: 'limit',
};

// Add 3 '0's to a number token
const thousandizer_filter = {
  pattern: '(\\d+)',
  replacement: '$1000',
  type: 'pattern_replace',
};

async function createIndex(client: Client): Promise<Client> {
  try {
    await client.indices.create({
      body: {
        settings: {
          analysis: {
            analyzer: {
              // An analyzer that produces a level string from a modcode, i.e.
              // "CNS1010SX" => "1000", "CS2030" => "2000", etc.
              level_analyzer: {
                filter: ['first_token_limit_filter', 'thousandizer_filter'],
                tokenizer: 'first_digit_tokenizer',
                type: 'custom',
              },
            },
            filter: { first_token_limit_filter, thousandizer_filter },
            tokenizer: { first_digit_tokenizer },
          },
          index: {
            max_result_window: 20_000, // Default limit is 10k, but we have >11k mods
          },
        },
      },
      index: INDEX_NAME,
    });
  } catch (error) {
    // Ignore resource exist exception as we will handle cases where the index
    // already exists.
    if (
      error?.name !== 'ResponseError' ||
      error.meta?.body?.error?.type !== 'resource_already_exists_exception'
    ) {
      logger.error({ err: error }, 'Failed to create Elasticsearch index');
      throw error;
    }
  }

  await client.indices.putMapping({
    body: {
      properties: {
        moduleCode: {
          fields: {
            keyword: {
              ignore_above: 10,
              type: 'keyword',
            },
            level: {
              analyzer: 'level_analyzer',
              fielddata: true, // To allow usage in MultiList on the frontend
              type: 'text',
            },
          },
          type: 'text',
        },
        moduleCredit: { type: 'short' },
        semesterData: {
          type: 'nested',
        },
        workload: { type: 'text' },
      },
    },
    index: INDEX_NAME,
  });

  return client;
}

/**
 * Splits a bulk body (alternating action and document lines) into chunks of at most
 * BULK_MAX_DOCUMENTS documents and BULK_MAX_BYTES of serialized NDJSON (a single larger
 * document is sent on its own).
 */
export function chunkBulkBody(bulkBody: Array<any>): Array<Array<any>> {
  const chunks: Array<Array<any>> = [];
  let chunk: Array<any> = [];
  let chunkBytes = 0;

  for (let i = 0; i < bulkBody.length; i += 2) {
    const pair = bulkBody.slice(i, i + 2);
    const pairBytes = pair.reduce(
      (total, line) => total + Buffer.byteLength(JSON.stringify(line)) + 1,
      0,
    );
    const isFull =
      chunk.length / 2 >= BULK_MAX_DOCUMENTS || chunkBytes + pairBytes > BULK_MAX_BYTES;

    if (chunk.length > 0 && isFull) {
      chunks.push(chunk);
      chunk = [];
      chunkBytes = 0;
    }

    chunk.push(...pair);
    chunkBytes += pairBytes;
  }

  if (chunk.length > 0) {
    chunks.push(chunk);
  }

  return chunks;
}

function isRetryableBulkError(error: any): boolean {
  return (
    error?.name === 'TimeoutError' ||
    (error?.name === 'ResponseError' && error.meta?.statusCode === 429)
  );
}

async function bulkWithRetry(client: Client, body: Array<any>) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await client.bulk({ body, index: INDEX_NAME });
    } catch (error) {
      if (attempt >= BULK_MAX_ATTEMPTS || !isRetryableBulkError(error)) {
        throw error;
      }

      const delay = BULK_RETRY_DELAY_MS * 2 ** (attempt - 1);
      // Log under `err` so the error serializer runs: the raw error's meta holds the request body
      logger.warn({ attempt, delay, err: error }, 'Retrying Elasticsearch bulk request');
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

export default class ElasticPersist implements Persist {
  private readonly client: Promise<Client>;

  constructor() {
    if (!config.elasticConfig) {
      throw new Error('elasticConfig in config.json is not set');
    }

    const client = new Client(config.elasticConfig);

    this.client = createIndex(client);
  }

  deleteModule = async (moduleCode: ModuleCode) => {
    const client = await this.client;
    try {
      await client.delete({
        id: moduleCode,
        index: INDEX_NAME,
      });
    } catch (error) {
      if (error?.name !== 'ResponseError' || error.meta?.body?.result !== 'not_found') {
        logger.error({ err: error, moduleCode }, 'Failed to delete module from Elasticsearch');
        throw error;
      }
      logger.info(`Module ${moduleCode} not found in Elasticsearch index, skipping delete`);
    }
  };

  moduleInfo = async (moduleInfo: Array<ModuleInformation>) => {
    const bulkBody: Array<any> = [];

    for (const module of moduleInfo) {
      bulkBody.push({
        index: { _id: module.moduleCode },
      });

      if (module.attributes) {
        bulkBody.push({
          ...module,
          moduleAttributes: Object.keys(module.attributes),
        });
      } else {
        bulkBody.push(module);
      }
    }

    if (bulkBody.length === 0) {
      return;
    }

    const client = await this.client;
    for (const chunk of chunkBulkBody(bulkBody)) {
      const res = await bulkWithRetry(client, chunk);
      const { items } = res.body;

      // Log errors
      const erroredItems = items.filter((i: any) => {
        const { status } = i.index;
        // Filter out status code 2xx
        return status < 200 || status >= 300;
      });
      if (erroredItems.length) {
        logger.error(`Insertion errors encountered`, {
          erroredLength: erroredItems.length,
          totalLength: items.length,
        });

        for (const item of erroredItems) {
          logger.error('Error importing item', item.index.error);
        }
      }
    }
  };

  facultyDepartments() {
    return Promise.resolve();
  }

  async getModuleCodes() {
    const client = await this.client;
    const moduleCodes: Array<ModuleCode> = [];

    // Scroll instead of a single search so results are not capped by index.max_result_window
    const documents = client.helpers.scrollDocuments<{ moduleCode: ModuleCode }>({
      body: {
        _source: 'moduleCode',
        query: {
          match_all: {},
        },
        size: SCROLL_PAGE_SIZE,
      },
      index: INDEX_NAME,
    });
    for await (const document of documents) {
      moduleCodes.push(document.moduleCode);
    }

    return moduleCodes;
  }

  module() {
    return Promise.resolve();
  }

  moduleAliases() {
    return Promise.resolve();
  }

  moduleInformation() {
    return Promise.resolve();
  }

  moduleList() {
    return Promise.resolve();
  }

  mpeModules() {
    return Promise.resolve();
  }

  semesterData() {
    return Promise.resolve();
  }

  timetable() {
    return Promise.resolve();
  }

  venueInformation() {
    return Promise.resolve();
  }

  venueList() {
    return Promise.resolve();
  }
}

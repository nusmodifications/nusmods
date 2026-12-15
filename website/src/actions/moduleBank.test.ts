import type { Mocked } from 'vitest';
import { range } from 'lodash-es';

import { TimetableConfig } from 'types/timetables';
import {
  Internal,
  fetchAllModuleArchive,
  fetchModule,
  fetchModuleArchive,
  fetchModuleList,
} from 'actions/moduleBank';
import NUSModsApi from 'apis/nusmods';
import { getLRUModules } from './moduleBank-lru';

const jest = vi;
// Mock NUSModsApi as its URLs contain the current AY, breaking the snapshot tests
// every AY.
vi.mock('apis/nusmods');
const mockApi: Mocked<typeof NUSModsApi> = NUSModsApi as any;
mockApi.moduleListUrl.mockReturnValue('test://MOCK_MOD_LIST_URL');
mockApi.moduleDetailsUrl.mockImplementation(
  (...args) => `test://MOCK_MOD_DETAILS_URL/${args.join('/')}`,
);

test('fetchModuleList should return a request action', () => {
  const resultOfAction = fetchModuleList();
  expect(resultOfAction).toMatchSnapshot();
});

describe(fetchModule, () => {
  test('should return a thunk', async () => {
    const thunk = fetchModule('CS1010S');
    expect(thunk).toBeInstanceOf(Function);

    const dispatch = jest.fn().mockResolvedValue(undefined);
    const getState = jest.fn().mockReturnValue({
      moduleBank: { modules: { CS1010S: {} } },
    } as any);

    await thunk(dispatch, getState);

    expect(dispatch.mock.calls).toMatchSnapshot();
  });

  test('should remove LRU modules above limit', async () => {
    const thunk = fetchModule('CS1010S');

    const modules: any = {};
    range(105).forEach((i) => {
      modules[`CS${i}`] = { timestamp: i };
    });

    const dispatch = jest.fn().mockResolvedValue(undefined);
    const getState = jest.fn().mockReturnValue({
      moduleBank: { modules },
      timetables: {},
    } as any);

    await thunk(dispatch, getState);

    expect(dispatch.mock.calls).toMatchSnapshot();
  });

  test('should rethrow errors', async () => {
    const thunk = fetchModule('CS1010S');

    const error = new Error('ModuleBank Test: Error loading module');
    const dispatch = jest.fn().mockRejectedValueOnce(error);
    const getState = jest.fn().mockReturnValue({
      moduleBank: { modules: { CS1010S: {} } },
    } as any);

    await expect(thunk(dispatch, getState)).rejects.toThrowError(error);
  });
});

test('getLRUModule should return the LRU and non-timetable module', () => {
  /* eslint-disable no-useless-computed-key */
  const timetableConfig: TimetableConfig = {
    [1]: {
      ACC1001: {} as any,
    },
  };
  /* eslint-enable */
  const modules: any = {
    ACC1001: { timestamp: 1 },
    ACC1002: { timestamp: 2 },
    ACC1003: { timestamp: 3 }, // To be deleted
    ACC1004: { timestamp: 4 },
  };

  const currentModule = 'ACC1002';
  const resultOfAction = getLRUModules(modules, timetableConfig, currentModule);
  expect(resultOfAction).toMatchSnapshot();
});

test('getLRUModule should not evict modules saved in timetable slots', () => {
  const modules: any = {
    ACC1001: { timestamp: 1 }, // in an inactive slot - must not be evicted
    ACC1002: { timestamp: 2 }, // not referenced anywhere - evictable
    ACC1003: { timestamp: 3 }, // in the live timetable
  };

  // Lesson configs may come from live timetables and saved slots alike
  const lessonConfigs: any = [{ ACC1003: {} }, { ACC1001: {} }];

  expect(getLRUModules(modules, lessonConfigs, 'ACC1004')).toEqual(['ACC1002']);
});

test('removeLRUModule should return an action', () => {
  const resultOfAction = Internal.removeLRUModule(['ACC1001']);
  expect(resultOfAction).toMatchSnapshot();
});

test('updateModuleTimestamp should return an action', () => {
  const resultOfAction = Internal.updateModuleTimestamp('ACC1001');
  expect(resultOfAction).toMatchSnapshot();
});

test('fetchModuleArchive should return a request action', () => {
  expect(fetchModuleArchive('CS1010S', '2016/2017')).toMatchSnapshot();
});

test('fetchAllModuleArchive should return multiple request actions', () => {
  const dispatch = jest.fn().mockReturnValue(Promise.resolve());
  const thunk = fetchAllModuleArchive('CS1010S');
  expect(thunk).toEqual(expect.any(Function));
  thunk(dispatch);
  expect(dispatch.mock.calls).toMatchSnapshot();
});

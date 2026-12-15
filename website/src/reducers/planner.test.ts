import {
  ADD_PLANNER_MODULE,
  MOVE_PLANNER_MODULE,
  REMOVE_PLANNER_MODULE,
  SET_PLACEHOLDER_MODULE,
  SET_PLANNER_MIN_YEAR,
  SET_PLANNER_MAX_YEAR,
  SET_PLANNER_IBLOCS,
  SET_IGNORE_PREREQUISITES_CHECK,
  addPlannerModule,
  addPlanToTakeModule,
  movePlannerModule,
  removePlannerModule,
  setPlaceholderModule,
  setPlannerMinYear,
  setPlannerMaxYear,
  setPlannerIBLOCs,
  setIgnorePrerequisitesCheck,
  IMPORT_PLANNER,
  importPlanner,
  CLEAR_PLANNER,
  clearPlanner,
  ADD_PLANNER_PROGRAMME,
  addPlannerProgramme,
  REMOVE_PLANNER_PROGRAMME,
  removePlannerProgramme,
} from 'actions/planner';
import { PlannerState } from 'types/reducers';
import reducer, { defaultPlannerState, migrateV0toV1, migrateV1toV2, nextId } from './planner';

const defaultState: PlannerState = {
  ...defaultPlannerState,
  minYear: '2017/2018',
  maxYear: '2018/2019',
};

describe(nextId, () => {
  const module: any = {};

  test('should produce next ID', () => {
    expect(nextId({})).toEqual('0');
    expect(nextId({ 0: module })).toEqual('1');
  });
});

describe(SET_PLANNER_MIN_YEAR, () => {
  test('should set min year', () => {
    expect(reducer(defaultState, setPlannerMinYear('2016/2017'))).toEqual({
      ...defaultState,
      minYear: '2016/2017',
      maxYear: '2018/2019',
    });
  });

  test('should set max year if min year is past it', () => {
    expect(reducer(defaultState, setPlannerMinYear('2019/2020'))).toEqual({
      ...defaultState,
      minYear: '2019/2020',
      maxYear: '2019/2020',
    });
  });
});

describe(SET_PLANNER_MAX_YEAR, () => {
  test('should set max year', () => {
    expect(reducer(defaultState, setPlannerMaxYear('2020/2021'))).toEqual({
      ...defaultState,
      minYear: '2017/2018',
      maxYear: '2020/2021',
    });
  });

  test('should set min year if max year is past it', () => {
    expect(reducer(defaultState, setPlannerMaxYear('2016/2017'))).toEqual({
      ...defaultState,
      minYear: '2016/2017',
      maxYear: '2016/2017',
    });
  });
});

describe(SET_PLANNER_IBLOCS, () => {
  test('should set iblocs status', () => {
    expect(reducer(defaultState, setPlannerIBLOCs(true))).toEqual({
      ...defaultState,
      iblocs: true,
    });
  });
});

describe(SET_IGNORE_PREREQUISITES_CHECK, () => {
  test('should set ignorePrereqCheck status', () => {
    expect(reducer(defaultState, setIgnorePrerequisitesCheck(true))).toEqual({
      ...defaultState,
      ignorePrereqCheck: true,
    });
  });
});

describe(ADD_PLANNER_MODULE, () => {
  const initial: PlannerState = {
    ...defaultState,
    modules: {
      0: { id: '0', moduleCode: 'CS1010S', year: '2018/2019', semester: 1, index: 0 },
    },
  };

  test('should add module to semester and year', () => {
    expect(
      reducer(initial, addPlannerModule('2018/2019', 2, { type: 'module', moduleCode: 'CS2030' }))
        .modules,
    ).toEqual({
      0: { id: '0', moduleCode: 'CS1010S', year: '2018/2019', semester: 1, index: 0 },
      1: { id: '1', moduleCode: 'CS2030', year: '2018/2019', semester: 2, index: 0 },
    });

    // Inserts new module in correct position
    expect(
      reducer(initial, addPlannerModule('2018/2019', 1, { type: 'module', moduleCode: 'CS2030' }))
        .modules,
    ).toEqual({
      0: { id: '0', moduleCode: 'CS1010S', year: '2018/2019', semester: 1, index: 0 },
      1: { id: '1', moduleCode: 'CS2030', year: '2018/2019', semester: 1, index: 1 },
    });
  });

  test('can insert multiple modules in order', () => {
    const insertCS1010S = addPlannerModule('2018/2019', 1, {
      type: 'module',
      moduleCode: 'CS1010S',
    });
    const insertCS1231 = addPlannerModule('2018/2019', 1, { type: 'module', moduleCode: 'CS1231' });

    expect(reducer(reducer(defaultState, insertCS1010S), insertCS1231).modules).toEqual({
      0: { id: '0', moduleCode: 'CS1010S', year: '2018/2019', semester: 1, index: 0 },
      1: { id: '1', moduleCode: 'CS1231', year: '2018/2019', semester: 1, index: 1 },
    });
  });

  test('does not add a course to a semester that already has it', () => {
    const again = addPlannerModule('2018/2019', 1, { type: 'module', moduleCode: 'CS1010S' });

    expect(reducer(initial, again)).toBe(initial);
  });

  test('does not add a course already planned in another semester', () => {
    const again = addPlannerModule('2018/2019', 2, { type: 'module', moduleCode: 'CS1010S' });

    expect(reducer(initial, again)).toBe(initial);
  });

  test('does not add a planned course to Plan to Take', () => {
    expect(reducer(initial, addPlanToTakeModule('CS1010S'))).toBe(initial);
  });

  test('adds the same placeholder to a semester more than once', () => {
    const placeholder = addPlannerModule('2018/2019', 2, {
      type: 'placeholder',
      placeholderId: 'ue',
    });

    expect(reducer(reducer(initial, placeholder), placeholder).modules).toEqual({
      0: { id: '0', moduleCode: 'CS1010S', year: '2018/2019', semester: 1, index: 0 },
      1: { id: '1', placeholderId: 'ue', year: '2018/2019', semester: 2, index: 0 },
      2: { id: '2', placeholderId: 'ue', year: '2018/2019', semester: 2, index: 1 },
    });
  });
});

describe(MOVE_PLANNER_MODULE, () => {
  const initial: PlannerState = {
    ...defaultState,

    modules: {
      0: { id: '0', moduleCode: 'CS1010S', year: '2018/2019', semester: 1, index: 0 },
      1: { id: '1', moduleCode: 'CS2030', year: '2018/2019', semester: 2, index: 0 },
      2: { id: '2', moduleCode: 'CS2105', year: '2018/2019', semester: 2, index: 1 },
    },
  };

  test('should move modules between same semester', () => {
    expect(reducer(initial, movePlannerModule('2', '2018/2019', 2, 0)).modules).toEqual({
      0: { id: '0', moduleCode: 'CS1010S', year: '2018/2019', semester: 1, index: 0 },
      1: { id: '1', moduleCode: 'CS2030', year: '2018/2019', semester: 2, index: 1 },
      2: { id: '2', moduleCode: 'CS2105', year: '2018/2019', semester: 2, index: 0 },
    });

    expect(
      reducer(
        {
          ...defaultState,
          modules: {
            0: { id: '0', moduleCode: 'CS1010S', year: '2018/2019', semester: 2, index: 0 },
            1: { id: '1', moduleCode: 'CS2030', year: '2018/2019', semester: 2, index: 1 },
            2: { id: '2', moduleCode: 'CS2105', year: '2018/2019', semester: 2, index: 2 },
          },
        },
        movePlannerModule('2', '2018/2019', 2, 1),
      ).modules,
    ).toEqual({
      0: { id: '0', moduleCode: 'CS1010S', year: '2018/2019', semester: 2, index: 0 },
      1: { id: '1', moduleCode: 'CS2030', year: '2018/2019', semester: 2, index: 2 },
      2: { id: '2', moduleCode: 'CS2105', year: '2018/2019', semester: 2, index: 1 },
    });
  });

  test('should move module to other acad year or semester', () => {
    // Move CS2105 from sem 2 to 1
    expect(reducer(initial, movePlannerModule('2', '2018/2019', 1, 0)).modules).toEqual({
      0: { id: '0', moduleCode: 'CS1010S', year: '2018/2019', semester: 1, index: 1 },
      1: { id: '1', moduleCode: 'CS2030', year: '2018/2019', semester: 2, index: 0 },
      2: { id: '2', moduleCode: 'CS2105', year: '2018/2019', semester: 1, index: 0 },
    });

    expect(reducer(initial, movePlannerModule('0', '2017/2018', 2, 0)).modules).toEqual({
      0: { id: '0', moduleCode: 'CS1010S', year: '2017/2018', semester: 2, index: 0 },
      1: { id: '1', moduleCode: 'CS2030', year: '2018/2019', semester: 2, index: 0 },
      2: { id: '2', moduleCode: 'CS2105', year: '2018/2019', semester: 2, index: 1 },
    });

    expect(reducer(initial, movePlannerModule('0', '2018/2019', 2, 1)).modules).toEqual({
      0: { id: '0', moduleCode: 'CS1010S', year: '2018/2019', semester: 2, index: 1 },
      1: { id: '1', moduleCode: 'CS2030', year: '2018/2019', semester: 2, index: 0 },
      2: { id: '2', moduleCode: 'CS2105', year: '2018/2019', semester: 2, index: 2 },
    });
  });
});

describe(SET_PLACEHOLDER_MODULE, () => {
  const initial: PlannerState = {
    ...defaultState,
    modules: {
      0: { id: '0', moduleCode: 'CS1010S', year: '2018/2019', semester: 1, index: 0 },
      1: { id: '1', placeholderId: 'ue', year: '2018/2019', semester: 2, index: 0 },
    },
  };

  test('picks a course for a placeholder', () => {
    expect(reducer(initial, setPlaceholderModule('1', 'CS2030')).modules[1]).toEqual({
      id: '1',
      placeholderId: 'ue',
      moduleCode: 'CS2030',
      year: '2018/2019',
      semester: 2,
      index: 0,
    });
  });

  test('does not pick a course that is already planned', () => {
    expect(reducer(initial, setPlaceholderModule('1', 'CS1010S'))).toBe(initial);
  });
});

describe(REMOVE_PLANNER_MODULE, () => {
  const initial: PlannerState = {
    ...defaultState,

    modules: {
      0: { id: '0', moduleCode: 'CS1010S', year: '2018/2019', semester: 1, index: 0 },
    },
  };

  test('should remove the specified module', () => {
    expect(reducer(initial, removePlannerModule('0')).modules).toEqual({});
  });
});

describe(IMPORT_PLANNER, () => {
  const initial: PlannerState = {
    ...defaultState,
  };

  const importedState: PlannerState = {
    minYear: '2024/2025',
    maxYear: '2025/2026',
    iblocs: true,
    ignorePrereqCheck: true,
    modules: {
      0: { id: '0', moduleCode: 'CS1010S', year: '2018/2019', semester: 1, index: 0 },
    },
    custom: {
      CS1010A: { title: 'CS1010B', moduleCredit: 4 },
    },
    programmes: ['soc-minor-computer-science'],
  };
  test('should import the given planner', () => {
    expect(reducer(initial, importPlanner(importedState))).toEqual(importedState);
  });
});

describe(CLEAR_PLANNER, () => {
  const initial: PlannerState = {
    ...defaultState,

    modules: {
      0: { id: '0', moduleCode: 'CS1010S', year: '2018/2019', semester: 1, index: 0 },
    },
  };

  test('should clear the planner', () => {
    expect(reducer(initial, clearPlanner())).toEqual(defaultPlannerState);
  });
});

describe(ADD_PLANNER_PROGRAMME, () => {
  test('should add a programme', () => {
    expect(
      reducer(defaultState, addPlannerProgramme('soc-minor-computer-science')).programmes,
    ).toEqual(['soc-minor-computer-science']);
  });

  test('should not add a programme twice', () => {
    const initial: PlannerState = { ...defaultState, programmes: ['soc-minor-computer-science'] };

    expect(reducer(initial, addPlannerProgramme('soc-minor-computer-science')).programmes).toEqual([
      'soc-minor-computer-science',
    ]);
  });
});

describe(REMOVE_PLANNER_PROGRAMME, () => {
  test('should remove a programme', () => {
    const initial: PlannerState = {
      ...defaultState,
      programmes: ['cs-focus-artificial-intelligence', 'soc-minor-computer-science'],
    };

    expect(
      reducer(initial, removePlannerProgramme('cs-focus-artificial-intelligence')).programmes,
    ).toEqual(['soc-minor-computer-science']);
  });
});

describe(migrateV0toV1, () => {
  test('should migrate old modules state to new modules state', () => {
    expect(
      migrateV0toV1({
        _persist: {} as any,
        ...defaultState,
        modules: {
          CS1010S: ['2018/2019', 1, 0],
          MA1101R: ['2018/2019', 1, 1],
          CS1231: ['2018/2019', 2, 0],
        },
      }),
    ).toHaveProperty('modules', {
      0: { id: '0', moduleCode: 'CS1010S', year: '2018/2019', semester: 1, index: 0 },
      1: { id: '1', moduleCode: 'MA1101R', year: '2018/2019', semester: 1, index: 1 },
      2: { id: '2', moduleCode: 'CS1231', year: '2018/2019', semester: 2, index: 0 },
    });
  });
});

describe(migrateV1toV2, () => {
  test('should add an empty programmes array', () => {
    const { programmes, ...v1State } = defaultState;

    expect(migrateV1toV2({ _persist: {} as any, ...v1State })).toHaveProperty('programmes', []);
  });
});

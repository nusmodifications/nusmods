import type { Mock } from 'vitest';
import { flatten, size } from 'lodash-es';
import { shallow } from 'enzyme';
import { act, render } from '@testing-library/react';

import { fourDay, tomorrow, twoHour } from 'apis/weather';
import { waitFor } from 'test-utils/async';
import { EVEN_WEEK, EVERY_WEEK } from 'test-utils/timetable';
import { captureException } from 'utils/error';

import { State } from 'types/state';
import { Props, DaySection, TodayContainerComponent, mapStateToProps } from './TodayContainer';
import forecasts from './__mocks__/forecasts.json';
import DayEvents from '../DayEvents';
import styles from '../DayEvents.scss';

/* eslint-disable no-useless-computed-key */

// apis/weather is auto-mocked below, so each named import is a mock function
const mockTwoHour = twoHour as Mock;
const mockTomorrow = tomorrow as Mock;
const mockFourDay = fourDay as Mock;
const mockCaptureException = captureException as Mock;

const COLORS = {
  CS3216: 1,
  CS1010S: 2,
  PC1222: 3,
};

const CS3216_LESSONS = {
  Lecture: {
    '1|MON|1830|2030|VCRm|1_2_3_4_5_6_7_8_9_10_11_12_13': {
      moduleCode: 'CS3216',
      title: 'Software Product Engineering for Digital Markets',
      classNo: '1',
      lessonType: 'Lecture',
      weeks: EVERY_WEEK,
      day: 'Monday',
      startTime: '1830',
      endTime: '2030',
      venue: 'VCRm',
    },
  },
};

const CS1010S_LESSONS = {
  Recitation: {
    '9|THU|1100|1200|i3-0344|1_2_3_4_5_6_7_8_9_10_11_12_13': {
      moduleCode: 'CS1010S',
      title: 'Programming Methodology',
      classNo: '9',
      lessonType: 'Recitation',
      weeks: EVERY_WEEK,
      day: 'Thursday',
      startTime: '1100',
      endTime: '1200',
      venue: 'i3-0344',
    },
  },
};

const PC1222_LESSONS = {
  Laboratory: {
    'U02|TUE|1400|1700|S12-0402|(4,6,8,10,12)': {
      moduleCode: 'PC1222',
      title: 'Fundamentals of Physics II',
      classNo: 'U02',
      lessonType: 'Laboratory',
      weeks: EVEN_WEEK,
      day: 'Tuesday',
      startTime: '1400',
      endTime: '1700',
      venue: 'S12-0402',
    },
  },
  Tutorial: {
    'T11|WED|0900|1000|CQT/SR0315|1_2_3_4_5_6_7_8_9_10_11_12_13': {
      moduleCode: 'PC1222',
      title: 'Fundamentals of Physics II',
      classNo: 'T11',
      lessonType: 'Tutorial',
      weeks: EVERY_WEEK,
      day: 'Wednesday',
      startTime: '0900',
      endTime: '1000',
      venue: 'CQT/SR0315',
    },
  },
  Lecture: {
    'SL1|TUE|1200|1400|LT25|1_2_3_4_5_6_7_8_9_10_11_12_13': {
      moduleCode: 'PC1222',
      title: 'Fundamentals of Physics II',
      classNo: 'SL1',
      lessonType: 'Lecture',
      weeks: EVERY_WEEK,
      day: 'Tuesday',
      startTime: '1200',
      endTime: '1400',
      venue: 'LT25',
    },
    'SL1|FRI|1200|1400|LT25|1_2_3_4_5_6_7_8_9_10_11_12_13': {
      moduleCode: 'PC1222',
      title: 'Fundamentals of Physics II',
      classNo: 'SL1',
      lessonType: 'Lecture',
      weeks: EVERY_WEEK,
      day: 'Friday',
      startTime: '1200',
      endTime: '1400',
      venue: 'LT25',
    },
  },
};

const LESSONS = {
  CS3216: CS3216_LESSONS,
  CS1010S: CS1010S_LESSONS,
  PC1222: PC1222_LESSONS,
};

vi.mock('apis/weather');
vi.mock('utils/error');
vi.mock('../EventMapInline', () => ({ default: () => null }));

//     August 2016            September 2016         October 2016
// Wk Mo Tu We Th Fr Sa | Wk Mo Tu We Th Fr Sa | Wk Mo Tu We Th Fr Sa
//     2  3  4  5  6    | 04        1  2  3    | 07                 1
// 01  8  9 10 11 12 13 | 05  5  6  7  8  9 10 | 08  3  4  5  6  7  8
// 02 15 16 17 18 19 20 | 06 12 13 14 15 16 17 | 09 10 11 12 13 14 15
// 03 22 23 24 25 26 27 | Re 19 20 21 22 23 24 | 10 17 18 19 20 21 22
// 04 29 30 31          | 07 26 27 28 29 30    | 11 24 25 26 27 28 29
//                      |                      | 12 31
//
//     November 2016    |
// Wk Mo Tu We Th Fr Sa |
// 12     1  2  3  4  5 |
// 13  7  8  9 10 11 12 |
// Re 14 15 16 17 18 19 |
// E1 21 22 23 24 25 26 |
// E2 28 29 30          |
describe(TodayContainerComponent, () => {
  const make = (props: Partial<Props> & { currentTime: Date }) => {
    const componentProps: Props = {
      colors: COLORS,
      matchBreakpoint: false,
      timetableWithLessons: LESSONS,

      ...props,
    };

    return shallow(<TodayContainerComponent {...componentProps} />);
  };

  const getLessons = (wrapper: ReturnType<typeof make>) => {
    const days = wrapper.find(DaySection).find(DayEvents);
    const cards = days.map((w) => w.shallow().find(`.${styles.card}`));
    const titles = cards.map((c) =>
      c.map((ele) => {
        const code = ele.find('h4').text().split(' ')[0];
        const lesson = ele.find('p').first().text();
        return `${code} ${lesson}`;
      }),
    );

    return flatten(titles);
  };

  test('should render', () => {
    // Monday, 8th August 2016, 0800 - week 1
    const now = new Date('2016-08-08T08:00:00+08:00');

    const wrapper = make({
      currentTime: now,
      timetableWithLessons: {},
    });

    expect(getLessons(wrapper)).toHaveLength(0);
  });

  test('should render lessons on a normal week', () => {
    // Monday, 29th August 2016, 0800 - week 4
    const now = new Date('2016-08-29T08:00:00+08:00');
    const wrapper = make({ currentTime: now });

    expect(getLessons(wrapper)).toEqual([
      'CS3216 Lecture 1',
      'PC1222 Lecture SL1',
      'PC1222 Laboratory U02',
      'PC1222 Tutorial T11',
      'CS1010S Recitation 9',
      'PC1222 Lecture SL1',
    ]);
  });

  test('should not render even week lessons on odd weeks', () => {
    // Monday, 22th August 2016, 0800 - week 3
    const now = new Date('2016-08-22T08:00:00+08:00');
    const wrapper = make({ currentTime: now });

    expect(getLessons(wrapper)).toEqual([
      'CS3216 Lecture 1',
      'PC1222 Lecture SL1',
      'PC1222 Tutorial T11',
      'CS1010S Recitation 9',
      'PC1222 Lecture SL1',
    ]);
  });

  test('should capture exception when weather API fails to load', async () => {
    mockFourDay.mockRejectedValueOnce(new Error('Cannot load weather'));

    const now = new Date('2016-08-22T18:00:00+08:00');
    make({ currentTime: now });

    expect(mockTwoHour).toHaveBeenCalled();
    expect(mockTomorrow).toHaveBeenCalled();
    expect(mockFourDay).toHaveBeenCalled();

    await waitFor(() => mockCaptureException.mock.calls.length > 0);

    expect(mockCaptureException).toHaveBeenCalled();
  });

  test('should show icons for the next four days', async () => {
    mockTwoHour.mockResolvedValue('Cloudy');
    mockTomorrow.mockResolvedValue('Fair (Day)');
    mockFourDay.mockResolvedValue(forecasts);

    const now = new Date('2019-02-07T08:00:00+08:00');
    const wrapper = make({ currentTime: now });

    await waitFor(() => size(wrapper.state('weather')) > 3);
    expect(wrapper.state('weather')).toEqual({
      '0': 'Cloudy',
      '1': 'Fair (Day)',
      '2': 'Afternoon thundery showers.',
      '3': 'Fair.',
    });
  });

  test('should work when tomorrow return null', async () => {
    mockTwoHour.mockResolvedValue('Cloudy');
    mockTomorrow.mockResolvedValue(null);
    mockFourDay.mockResolvedValue(forecasts);

    const now = new Date('2019-02-07T08:00:00+08:00');
    const wrapper = make({ currentTime: now });

    await waitFor(() => size(wrapper.state('weather')) > 3);
    expect(wrapper.state('weather')).toEqual({
      '0': 'Cloudy',
      '1': 'Late afternoon thundery showers.',
      '2': 'Afternoon thundery showers.',
      '3': 'Fair.',
    });
  });
});

describe(mapStateToProps, () => {
  const state = {
    moduleBank: { modules: {} },
    timetables: {
      lessons: {
        [1]: {
          CS3216: {},
        },
        [2]: {
          CS1010S: {},
          GEX10105: {},
        },
        [3]: {
          CS1231: {},
        },
        [4]: {
          CS2040: {},
        },
      },
      colors: {
        [1]: COLORS,
        [2]: COLORS,
        [3]: COLORS,
        [4]: COLORS,
      },
      hidden: { [2]: ['GEX1015'] },
      ta: {},
    },
  } as any as State;

  test('should use correct semester (test 1, special case)', () => {
    // On week -1 of sem 2 the semester should be 2, not 1
    const ownProps = {
      // Week -1 of sem 2 of AY2018/2019
      currentTime: new Date('2019-01-09T00:00:00.000Z'),
    };

    // Should return sem 2 timetable, not sem 1
    expect(mapStateToProps(state, ownProps).timetableWithLessons).toHaveProperty('CS1010S');
    // Should hide "hidden" courses
    expect(mapStateToProps(state, ownProps).timetableWithLessons).not.toHaveProperty('GEX1015');
  });

  test('should use correct semester (test 2)', () => {
    // On week -1 of orientation week, it should be special term II
    const ownProps = {
      currentTime: new Date('2024-08-04T00:00:00.000Z'),
    };

    // Should return special term II timetable, not sem 1
    expect(mapStateToProps(state, ownProps).timetableWithLessons).toHaveProperty('CS2040');
  });

  test('should use correct semester (test 3)', () => {
    // On orientation week, it should be sem1
    const ownProps = {
      currentTime: new Date('2024-08-05T00:00:00.000Z'),
    };

    // Should return sem1 timetable
    expect(mapStateToProps(state, ownProps).timetableWithLessons).toHaveProperty('CS3216');
  });

  test('should use correct semester (test 4)', () => {
    // On week -1 of special term I, it should be sem2
    const ownProps = {
      currentTime: new Date('2025-05-11T00:00:00.000Z'),
    };

    // Should return sem2 timetable
    expect(mapStateToProps(state, ownProps).timetableWithLessons).toHaveProperty('CS1010S');
  });

  test('should use correct semester (test 5)', () => {
    // On week -1 of special term II, it should be special term I
    const ownProps = {
      currentTime: new Date('2025-06-22T00:00:00.000Z'),
    };

    // Should return special term I timetable
    expect(mapStateToProps(state, ownProps).timetableWithLessons).toHaveProperty('CS1231');
  });
});

describe(mapStateToProps, () => {
  test('should work with TA lessons', () => {
    // On week -1 of sem 2 the semester should be 2, not 1
    const ownProps = {
      // Week -1 of sem 2 of AY2018/2019
      currentTime: new Date('2019-01-09T00:00:00.000Z'),
    };

    const state = {
      moduleBank: { modules: {} },
      timetables: {
        lessons: {
          [1]: {},
          [2]: {
            CS1010S: {
              Tutorial: [0],
            },
          },
        },
        colors: {
          [1]: COLORS,
          [2]: COLORS,
        },
        hidden: [],
        ta: ['CS1010S'],
      },
    } as any as State;

    expect(mapStateToProps(state, ownProps).timetableWithLessons).toHaveProperty('CS1010S');
  });
});

describe('semester boundaries', () => {
  // Every course has a lecture on each Tuesday and Friday
  const lessonMap = PC1222_LESSONS.Lecture;
  const makeModule = (moduleCode: string, semester: number) => ({
    moduleCode,
    title: `Sem ${semester}`,
    semesterData: [{ semester, lessonMap: { Lecture: lessonMap } }],
  });
  const lessons = { Lecture: Object.keys(lessonMap) };
  const state = {
    moduleBank: {
      modules: {
        AA1000: makeModule('AA1000', 2),
        BB1000: makeModule('BB1000', 3),
        CC1000: makeModule('CC1000', 4),
        DD1000: makeModule('DD1000', 4),
      },
    },
    timetables: {
      lessons: {
        [2]: { AA1000: lessons },
        [3]: { BB1000: lessons },
        [4]: { CC1000: lessons, DD1000: lessons },
      },
      colors: { [2]: { AA1000: 2 }, [3]: { BB1000: 3 }, [4]: { CC1000: 4, DD1000: 5 } },
      hidden: { [4]: ['DD1000'] },
    },
  } as any as State;

  test.each([
    // Sunday before special term I
    ['2025-05-11', ['BB1000 Sem 3 color-3', 'BB1000 Sem 3 color-3']],
    // Thursday before special term II, which has a hidden course
    ['2025-06-19', ['BB1000 Sem 3 color-3', 'CC1000 Sem 4 color-4']],
    // Wednesday in the middle of sem 2
    ['2025-03-12', ['AA1000 Sem 2 color-2', 'AA1000 Sem 2 color-2']],
  ])('should show lessons from the semester each day is in (%s)', async (date, expected) => {
    const props = { currentTime: new Date(`${date}T08:00:00+08:00`), matchBreakpoint: false };
    const { container } = render(
      <TodayContainerComponent {...props} {...mapStateToProps(state, props)} />,
    );
    await act(async () => {}); // Flush the weather requests made on mount

    const cards = Array.from(container.querySelectorAll(`.${styles.card}`));
    expect(
      cards.map((card) => `${card.querySelector('h4')!.textContent} ${card.classList[1]}`),
    ).toEqual(expected);
  });
});

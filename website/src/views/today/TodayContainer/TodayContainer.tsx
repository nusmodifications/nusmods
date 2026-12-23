import React from 'react';
import { connect } from 'react-redux';
import { get, minBy, range, omit } from 'lodash-es';
import NUSModerator, { AcadWeekInfo } from 'nusmoderator';
import classnames from 'classnames';
import {
  addDays,
  differenceInCalendarDays,
  getHours,
  getMinutes,
  isSameDay,
  isWeekend,
  parseISO,
} from 'date-fns';
import { produce } from 'immer';

import { DaysOfWeek, Semester } from 'types/modules';
import { Lesson, ColoredLesson, SemTimetableConfigWithLessons } from 'types/timetables';
import { ColorMapping } from 'types/reducers';
import { EmptyGroupType, SelectedLesson } from 'types/views';

import {
  groupLessonsByDay,
  hydrateSemTimetableWithLessons,
  isLessonAvailable,
  isLessonOngoing,
  timetableLessonsArray,
} from 'utils/timetables';
import { captureException } from 'utils/error';
import Title from 'views/components/Title';
import {
  getSemesterTimetableColors,
  getSemesterTimetableHidden,
  getSemesterTimetableLessons,
} from 'selectors/timetables';
import ExternalLink from 'views/components/ExternalLink';
import { fourDay, tomorrow, twoHour } from 'apis/weather';
import config from 'config';
import withTimer, { TimerData } from 'views/hocs/withTimer';
import makeResponsive from 'views/hocs/makeResponsive';
import NoFooter from 'views/layout/NoFooter';
import MapContext from 'views/components/map/MapContext';
import { formatTime, getDayIndex, toSingaporeTime } from 'utils/timify';
import { breakpointUp } from 'utils/css';
import { State as StoreState } from 'types/state';

import DayEvents from '../DayEvents';
import DayHeader from '../DayHeader';
import EmptyLessonGroup from '../EmptyLessonGroup';
import BeforeLessonCard from '../BeforeLessonCard';
import EventMap from '../EventMap';
import styles from './TodayContainer.scss';

const EMPTY_LESSONS: ColoredLesson[] = [];

// Map the semester property from AcadWeekInfo to semester number
const semesterNameMap: Record<string, number> = {
  'Semester 1': 1,
  'Semester 2': 2,
  'Special Term I': 3,
  'Special Term II': 4,
};

export type OwnProps = TimerData;

type SemesterTimetable = Readonly<{
  timetableWithLessons: SemTimetableConfigWithLessons<Lesson>;
  colors: ColorMapping;
}>;

export type Props = OwnProps &
  SemesterTimetable &
  Readonly<{
    // Set only if the displayed days cross into another semester. Days that fall
    // in that semester use this timetable instead of the one above.
    nextSemesterTimetable?: SemesterTimetable & Readonly<{ semester: Semester }>;
    matchBreakpoint: boolean;
  }>;

type State = Readonly<{
  // Mapping of number of days from today to the weather forecast for that day
  // with zero being today
  weather: { [key: string]: string };

  // Which lesson has an open venue map
  openLesson: SelectedLesson | null;

  isMapExpanded: boolean;
}>;

type DayGroup = {
  offset: number;
  type: EmptyGroupType;
  dates: Date[];
};

// Number of days to display
const DAYS = 7;

function getDayType(date: Date, weekInfo: AcadWeekInfo): EmptyGroupType {
  switch (weekInfo.type) {
    case 'Reading':
      return 'reading';
    case 'Examination':
      return 'examination';
    case 'Orientation':
      return 'orientation';
    case 'Recess':
      return 'recess';
    case 'Vacation': {
      const month = date.getMonth();
      return month > 8 || month < 3 ? 'winter' : 'summer';
    }
    default:
      if (isWeekend(date)) return 'weekend';
      return 'holiday';
  }
}

export const DaySection: React.FC<
  Readonly<{
    children: React.ReactNode;
    date: Date | Date[];
    offset: number;
    forecast?: string;
  }>
> = (props) => (
  <section className={styles.day}>
    <DayHeader date={props.date} offset={props.offset} forecast={props.forecast} />
    {props.children}
  </section>
);
export class TodayContainerComponent extends React.PureComponent<Props, State> {
  override state: State = {
    weather: {},
    openLesson: null,
    isMapExpanded: false,
  };

  override componentDidMount() {
    twoHour(this.props.currentTime)
      .then((weather) => {
        if (!weather) return;
        this.setState((prevState) => ({ weather: { ...prevState.weather, '0': weather } }));
      })
      .catch(captureException);

    tomorrow(this.props.currentTime)
      .then((weather) => {
        if (!weather) return;
        this.setState((prevState) => ({ weather: { ...prevState.weather, '1': weather } }));
      })
      .catch(captureException);

    fourDay(this.props.currentTime)
      .then((forecasts) => {
        this.setState(
          produce((draft) => {
            forecasts.forEach((forecast) => {
              const days = differenceInCalendarDays(
                parseISO(forecast.timestamp),
                this.props.currentTime,
              );

              const key = String(days);
              if (!draft.weather[key]) {
                draft.weather[key] = forecast.forecast;
              }
            });
          }),
        );
      })
      .catch(captureException);
  }

  onToggleMapExpanded = (isMapExpanded: boolean) => {
    this.setState({ isMapExpanded });
  };

  onOpenLesson = (date: Date, lesson: Lesson) => {
    this.setState({ openLesson: { date, lesson } });
  };

  groupLessons() {
    const { nextSemesterTimetable } = this.props;

    // The Today view is Singapore-centric: lesson times are in SGT, so derive
    // "today" and each subsequent day from the SGT wall-clock rather than the
    // viewer's local timezone. Without this, a viewer whose local date differs
    // from Singapore's (e.g. still Monday evening in the US while it is already
    // Tuesday in Singapore) would see the wrong day marked as today and an
    // incorrect "time till next class" countdown.
    const currentTime = toSingaporeTime(this.props.currentTime);

    const groupColoredLessons = ({ colors, timetableWithLessons }: SemesterTimetable) => {
      // Inject color into module
      const coloredTimetableLessons = timetableLessonsArray(timetableWithLessons).map(
        (lesson: Lesson): ColoredLesson => ({ ...lesson, colorIndex: colors[lesson.moduleCode] }),
      );
      return groupLessonsByDay(coloredTimetableLessons);
    };

    const groupedLessons = groupColoredLessons(this.props);
    const nextGroupedLessons = nextSemesterTimetable && groupColoredLessons(nextSemesterTimetable);

    // Group empty days / non-instructional dates together
    const days: React.ReactNode[] = [];
    let currentGroup: DayGroup | null = null;

    const pushCurrentGroup = () => {
      if (!currentGroup) return;
      const { dates, type, offset } = currentGroup;
      days.push(
        <DaySection date={dates} offset={offset} key={offset}>
          <EmptyLessonGroup type={type} />
        </DaySection>,
      );
      days.push();
      currentGroup = null;
    };

    const addEmptyDate = (date: Date, weekInfo: AcadWeekInfo, offset: number) => {
      const type = getDayType(date, weekInfo);
      if (!currentGroup || currentGroup.type !== type) {
        pushCurrentGroup();

        currentGroup = {
          offset,
          type,
          dates: [],
        };
      }

      currentGroup.dates.push(date);
    };

    range(DAYS).forEach((day) => {
      const date = addDays(currentTime, day);
      const dayOfWeek = DaysOfWeek[getDayIndex(date)];
      const weekInfo = NUSModerator.academicCalendar.getAcadWeekInfo(date);
      const isNextSemester = nextSemesterTimetable?.semester === semesterNameMap[weekInfo.sem];
      const semesterLessons = isNextSemester ? nextGroupedLessons : groupedLessons;
      const lessons = get(semesterLessons, dayOfWeek, EMPTY_LESSONS).filter((lesson) =>
        isLessonAvailable(lesson, date, weekInfo),
      );

      if (
        // Non-instructional week
        weekInfo.type !== 'Instructional' ||
        // Holiday during instructional week
        config.holidays.some((holiday) => isSameDay(date, holiday)) ||
        // Weekend with no lesson
        (lessons.length === 0 && isWeekend(date))
      ) {
        addEmptyDate(date, weekInfo, day);
      } else {
        pushCurrentGroup();

        const forecast = this.state.weather[String(day)];

        days.push(
          <DaySection date={date} offset={day} forecast={forecast} key={day}>
            {this.renderDay(date, lessons, day === 0)}
          </DaySection>,
        );
      }
    });

    pushCurrentGroup();

    return days;
  }

  renderDay(date: Date, lessons: ColoredLesson[], isToday: boolean) {
    const dayInfo = NUSModerator.academicCalendar.getAcadWeekInfo(date);

    // In lg and above, we use the sidebar to show the map instead
    // of displaying inline inside the lesson, so the opened lesson is always null
    const openLesson = this.props.matchBreakpoint ? null : this.state.openLesson;

    // If it is a day with no lessons
    if (!lessons.length) {
      return <p>You have no lessons today</p>;
    }

    // If the lesson rendered is today, manage the next lesson marker and the
    // card that shows before the first lesson
    let nextLessonMarker = null;
    let beforeFirstLessonCard = null;

    if (isToday) {
      // Lesson times are in Singapore time, so reason about "now" using the SGT
      // wall-clock instead of the viewer's local timezone. This keeps which
      // lessons are past, whether the next one is ongoing, the now marker, and
      // the countdown in BeforeLessonCard accurate for overseas students.
      const currentTime = toSingaporeTime(this.props.currentTime);
      // Don't show any lessons in the past, and add the current time marker
      const time = getHours(currentTime) * 100 + getMinutes(currentTime);
      // eslint-disable-next-line no-param-reassign
      lessons = lessons.filter((lesson) => parseInt(lesson.endTime, 10) > time);

      const nextLesson = minBy(lessons, (lesson) => lesson.startTime);

      // If there is at least one lesson remaining today...
      if (nextLesson) {
        const marker = <p className={styles.nowMarker}>{formatTime(time)}</p>;

        if (isLessonOngoing(nextLesson, time)) {
          // If the next lesson is still ongoing, we put the marker inside the next lesson
          nextLessonMarker = marker;
        } else {
          // Otherwise add a new card before the next lesson
          beforeFirstLessonCard = (
            <BeforeLessonCard currentTime={currentTime} nextLesson={nextLesson} marker={marker} />
          );
        }
      } else {
        return <p>You have no lessons left today</p>;
      }
    }

    return (
      <>
        {beforeFirstLessonCard}
        <DayEvents
          lessons={lessons}
          date={date}
          dayInfo={dayInfo}
          marker={nextLessonMarker}
          openLesson={openLesson}
          onOpenLesson={this.onOpenLesson}
        />
      </>
    );
  }

  override render() {
    return (
      <div className={styles.todayPage}>
        <Title>Today</Title>

        <div className={styles.schedule}>
          {this.groupLessons()}
          <p className={styles.attribution}>
            Icon made by <ExternalLink href="https://www.freepik.com/">Freepik</ExternalLink> from{' '}
            <ExternalLink href="https://www.flaticon.com/">www.flaticon.com</ExternalLink>
          </p>
        </div>

        {this.props.matchBreakpoint && (
          <>
            <NoFooter />
            <MapContext.Provider value={{ toggleMapExpanded: this.onToggleMapExpanded }}>
              <div
                className={classnames(styles.mapContainer, {
                  [styles.expanded]: this.state.isMapExpanded,
                })}
              >
                <EventMap venue={this.state.openLesson && this.state.openLesson.lesson.venue} />
              </div>
            </MapContext.Provider>
          </>
        )}
      </div>
    );
  }
}

function getSemesterTimetable(state: StoreState, semester: Semester): SemesterTimetable {
  const { modules } = state.moduleBank;
  const timetable = getSemesterTimetableLessons(state)(semester);
  const colors = getSemesterTimetableColors(state)(semester);
  const hidden = getSemesterTimetableHidden(state)(semester);
  const timetableWithLessons = omit(
    hydrateSemTimetableWithLessons(timetable, modules, semester),
    hidden,
  );

  return { colors, timetableWithLessons };
}

export const mapStateToProps = (state: StoreState, ownProps: OwnProps) => {
  // Semester/week selection must match the Singapore-based day grouping in the
  // component (see groupLessons), so an overseas viewer whose local date trails
  // Singapore's doesn't load the previous semester's timetable while the day
  // list already shows the new semester's lessons.
  const currentTime = toSingaporeTime(ownProps.currentTime);
  const lastDay = addDays(currentTime, DAYS); // current date plus 7 days
  const todayWeekInfo = NUSModerator.academicCalendar.getAcadWeekInfo(currentTime);
  const nextWeekInfo = NUSModerator.academicCalendar.getAcadWeekInfo(lastDay);

  const todaySemester = semesterNameMap[todayWeekInfo.sem];
  const nextWeekSemester = semesterNameMap[nextWeekInfo.sem];

  // On week -1 of semester 2, the semester should be 2, not 1
  const weekBeforeSem2 = todaySemester === 1 && nextWeekSemester === 2;
  // If it's the week before semester 2, use sem2's week info, otherwise use current date's week info
  const weekInfo = weekBeforeSem2 ? nextWeekInfo : todayWeekInfo;

  const semester = semesterNameMap[weekInfo.sem];
  const isCrossingSemesters = nextWeekSemester && nextWeekSemester !== semester;

  return {
    ...getSemesterTimetable(state, semester),
    nextSemesterTimetable: isCrossingSemesters
      ? { ...getSemesterTimetable(state, nextWeekSemester), semester: nextWeekSemester }
      : undefined,
  };
};

const ConnectedTimetableContainer = connect(mapStateToProps)(TodayContainerComponent);

const TodayContainerWithTimer = withTimer(ConnectedTimetableContainer);
const ResponsiveTodayContainer = makeResponsive(TodayContainerWithTimer, breakpointUp('lg'));

export default ResponsiveTodayContainer;

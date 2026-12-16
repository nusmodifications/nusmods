import { cycleTheme, selectTheme, toggleTimetableOrientation } from 'actions/theme';

describe('theme', () => {
  test('should dispatch a select of theme', () => {
    const theme = 'test';
    expect(selectTheme(theme)).toMatchSnapshot();
  });

  test('should dispatch a cycle of theme', () => {
    expect(cycleTheme(1)).toMatchSnapshot();
    expect(cycleTheme(-1)).toMatchSnapshot();
  });

  test('should dispatch a toggle of timetable orientation', () => {
    expect(toggleTimetableOrientation()).toMatchSnapshot();
  });
});

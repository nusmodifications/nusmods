import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ReactModal from 'react-modal';
import { Provider } from 'react-redux';
import { combineReducers, createStore } from 'redux';

import { addPlannerModule, movePlannerModule, setPlaceholderModule } from 'actions/planner';
import planner, { defaultPlannerState } from 'reducers/planner';
import { subtractAcadYear } from 'utils/modules';
import {
  EXEMPTION_SEMESTER,
  EXEMPTION_YEAR,
  IBLOCS_SEMESTER,
  PLAN_TO_TAKE_SEMESTER,
  PLAN_TO_TAKE_YEAR,
} from 'utils/planner';
import SaveModuleButton from './SaveModuleButton';

const moduleCode = 'CS2100';

function setup() {
  const store = createStore(combineReducers({ planner }));
  const { container } = render(
    <Provider store={store}>
      <SaveModuleButton module={{ moduleCode }} />
    </Provider>,
  );
  ReactModal.setAppElement(container);
  return store;
}

const clickButton = (name: string) => userEvent.click(screen.getByRole('button', { name }));

it('adds and removes a Plan to Take course immediately', async () => {
  const store = setup();
  await clickButton('Add to Planner');
  expect(store.getState().planner.modules[0]).toMatchObject({
    moduleCode,
    year: PLAN_TO_TAKE_YEAR,
    semester: PLAN_TO_TAKE_SEMESTER,
  });
  await clickButton('Remove from Planner');
  expect(store.getState().planner.modules).toEqual({});
  expect(screen.queryByRole('dialog')).toBeNull();
});

it.each([
  ['2026/2027', 1, 'AY2026/2027 Semester 1'],
  [defaultPlannerState.minYear, 3, `AY${defaultPlannerState.minYear} Special Term I`],
  [EXEMPTION_YEAR, EXEMPTION_SEMESTER, 'Exemptions'],
  [subtractAcadYear(defaultPlannerState.minYear), IBLOCS_SEMESTER, 'iBLOCs'],
] as const)(
  'requires confirmation after moving to %s semester %s',
  async (year, semester, location) => {
    const store = setup();
    await clickButton('Add to Planner');
    act(() => {
      store.dispatch(movePlannerModule('0', year, semester, 0));
    });
    await clickButton('Remove from Planner');
    const dialog = screen.getByRole('dialog', { name: 'Remove CS2100 from Planner?' });
    expect(dialog).toHaveTextContent(location);
    await clickButton('Cancel');
    expect(store.getState().planner.modules[0]).toMatchObject({ moduleCode, year, semester });
    await clickButton('Remove from Planner');
    await userEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove from Planner' }),
    );
    expect(store.getState().planner.modules).toEqual({});
    expect(screen.getByRole('button', { name: 'Add to Planner' })).toBeInTheDocument();
  },
);

it('keeps the placeholder when removing its assigned course', async () => {
  const store = setup();
  act(() => {
    store.dispatch(
      addPlannerModule('2026/2027', 1, { type: 'placeholder', placeholderId: 'elective' }),
    );
    store.dispatch(setPlaceholderModule('0', moduleCode));
  });
  await clickButton('Remove from Planner');
  await userEvent.click(
    within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove from Planner' }),
  );
  const entry = store.getState().planner.modules[0];
  expect(entry.placeholderId).toBe('elective');
  expect(entry.moduleCode).toBeUndefined();
});

it('dismisses a stale confirmation if the course moves while the dialog is open', async () => {
  const store = setup();
  await clickButton('Add to Planner');
  act(() => {
    store.dispatch(movePlannerModule('0', '2026/2027', 1, 0));
  });
  await clickButton('Remove from Planner');
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  act(() => {
    store.dispatch(movePlannerModule('0', '2026/2027', 2, 0));
  });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(store.getState().planner.modules[0].semester).toBe(2);
});

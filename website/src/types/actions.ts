import { REHYDRATE } from 'redux-persist/es/constants';

import { ExtractActionShape } from './redux';

// Inline `typeof import(...)` replaces the namespace imports: it yields the same
// module-namespace type without an `import * as` binding. Value exports (Internal)
// go through `typeof import(...).X`; type exports go through `import(...).X`.
type AppAction = ExtractActionShape<typeof import('actions/app')>;
type ExportActionsAction = ExtractActionShape<typeof import('actions/export')>;
type ModuleBankAction =
  | ExtractActionShape<typeof import('actions/moduleBank').Internal>
  | import('actions/moduleBank').ModuleBankRequestActions;
type PlannerAction = ExtractActionShape<typeof import('actions/planner')>;
type SettingsAction = ExtractActionShape<typeof import('actions/settings')>;
type ThemeAction = ExtractActionShape<typeof import('actions/theme')>;
type TimetablesAction =
  | ExtractActionShape<typeof import('actions/timetables')>
  | ExtractActionShape<typeof import('actions/timetables').Internal>;
type UndoHistoryAction = ExtractActionShape<typeof import('actions/undoHistory')>;
type VenueBankAction = import('actions/venueBank').VenueActions;

type InitActions = {
  type: 'INIT';
  payload: null;
};

type ReduxPersistActions = {
  type: typeof REHYDRATE;
  payload: null;
};

export type Actions =
  | AppAction
  | ExportActionsAction
  | ModuleBankAction
  | PlannerAction
  | SettingsAction
  | ThemeAction
  | TimetablesAction
  | UndoHistoryAction
  | VenueBankAction
  | ReduxPersistActions
  | InitActions;

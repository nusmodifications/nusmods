import { fireEvent, render, screen, within } from '@testing-library/react';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router-dom';

import configureStore from 'bootstrapping/configure-store';
import reducers from 'reducers';
import { mockDom, mockDomReset } from 'test-utils/mockDom';
import { initAction } from 'test-utils/redux';

import KeyboardShortcuts from './KeyboardShortcuts';

describe(KeyboardShortcuts, () => {
  beforeEach(() => {
    mockDom();
  });

  afterEach(() => {
    mockDomReset();
  });

  test('should list shortcut keys as they are bound when ? is pressed', () => {
    const { store } = configureStore(reducers(undefined, initAction()));
    render(
      <MemoryRouter>
        <Provider store={store}>
          <KeyboardShortcuts />
        </Provider>
      </MemoryRouter>,
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // Mousetrap reads `which`, which userEvent does not set
    fireEvent.keyPress(document.body, { key: '?', which: '?'.charCodeAt(0) });

    const dialog = within(screen.getByRole('dialog'));
    const timetableRow = within(dialog.getByRole('row', { name: /Go to timetable/ }));
    expect(timetableRow.getByText('t')).toBeInTheDocument();
    expect(timetableRow.queryByText('T')).not.toBeInTheDocument();
  });
});

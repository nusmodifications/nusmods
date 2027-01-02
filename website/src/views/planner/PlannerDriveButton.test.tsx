import { fireEvent, render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { produce } from 'immer';

import type { State } from 'types/state';
import configureStore from 'bootstrapping/configure-store';
import reducers from 'reducers';
import { initAction } from 'test-utils/redux';
import { isDriveConfigured } from 'apis/googleDrive';

import PlannerDriveButton from './PlannerDriveButton';

const jest = vi;

vi.mock('apis/googleDrive', async (importOriginal) => {
  const actual = await importOriginal<typeof import('apis/googleDrive')>();
  return {
    ...actual,
    isDriveConfigured: vi.fn(() => true),
  };
});

function setup() {
  const { store } = configureStore(produce(reducers(undefined, initAction()), () => {}) as State);
  const onLoaded = jest.fn();
  const utils = render(
    <Provider store={store}>
      <PlannerDriveButton onLoaded={onLoaded} />
    </Provider>,
  );
  return { store, onLoaded, ...utils };
}

describe('PlannerDriveButton', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(isDriveConfigured).mockReturnValue(true);
  });

  test('is hidden when Drive is not configured', () => {
    jest.mocked(isDriveConfigured).mockReturnValue(false);
    const { container } = setup();
    expect(container).toBeEmptyDOMElement();
  });

  test('opens the Drive sync modal when clicked', async () => {
    setup();
    expect(screen.queryByText('Google Drive')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Drive/ }));
    expect(await screen.findByText('Google Drive')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Save to Drive/ })).toBeInTheDocument();
  });
});

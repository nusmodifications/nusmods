import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { produce } from 'immer';

import type { State } from 'types/state';
import type { TimetableSave } from 'types/schemas/cloudSave';
import { CLOUD_SAVE_VERSION } from 'types/schemas/cloudSave';
import configureStore from 'bootstrapping/configure-store';
import reducers from 'reducers';
import { defaultTimetableState } from 'reducers/timetables';
import { initAction } from 'test-utils/redux';
import {
  DriveError,
  deleteSave,
  isDriveConfigured,
  preloadGisScript,
  readSave,
  requestAccessToken,
  writeSave,
} from 'apis/googleDrive';

import DriveSync from './DriveSync';

const jest = vi;

vi.mock('apis/googleDrive', async (importOriginal) => {
  const actual = await importOriginal<typeof import('apis/googleDrive')>();
  return {
    ...actual,
    isDriveConfigured: vi.fn(() => true),
    preloadGisScript: vi.fn(),
    requestAccessToken: vi.fn(),
    readSave: vi.fn(),
    writeSave: vi.fn(),
    deleteSave: vi.fn(),
  };
});

const savedAt = '2026-10-28T08:00:00.000Z';

const timetableSave: TimetableSave = {
  version: CLOUD_SAVE_VERSION,
  savedAt,
  academicYear: defaultTimetableState.academicYear,
  timetables: {
    lessons: { 1: { CS1010S: { Lecture: ['1|WED|1000|1200|LT26|1_2_3'] } } },
    colors: { 1: { CS1010S: 2 } },
    hidden: { 1: ['CS1010S'] },
    ta: { 1: [] },
  },
};

function setup(recipe: (draft: State) => void = () => {}) {
  const { store } = configureStore(produce(reducers(undefined, initAction()), recipe) as State);
  const onLoaded = jest.fn();
  render(
    <Provider store={store}>
      <DriveSync kind="timetables" onLoaded={onLoaded} />
    </Provider>,
  );
  return { store, onLoaded };
}

function notifications(store: ReturnType<typeof configureStore>['store']) {
  return store
    .getState()
    .app.notifications.map((notification: { message: string }) => notification.message);
}

describe('DriveSync', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(isDriveConfigured).mockReturnValue(true);
    jest.mocked(requestAccessToken).mockResolvedValue('token');
    jest.mocked(readSave).mockResolvedValue(null);
  });

  test('is hidden when Drive is not configured', () => {
    jest.mocked(isDriveConfigured).mockReturnValue(false);
    setup();
    expect(screen.queryByText('Google Drive')).not.toBeInTheDocument();
  });

  test('preloads the Google Identity script when the UI mounts', () => {
    setup();
    expect(preloadGisScript).toHaveBeenCalled();
  });

  test('explains where the copy is stored in Google Drive', () => {
    setup();
    expect(screen.getByText(/stored in your own Google Drive/)).toBeInTheDocument();
  });

  describe('saving', () => {
    test('saves straight away when nothing has been saved before', async () => {
      const { store } = setup();
      fireEvent.click(screen.getByRole('button', { name: /Save to Drive/ }));

      const { lessons, colors, hidden, ta } = store.getState().timetables;
      await waitFor(() =>
        expect(writeSave).toHaveBeenCalledWith('token', 'timetables', {
          version: CLOUD_SAVE_VERSION,
          savedAt: expect.any(String),
          academicYear: defaultTimetableState.academicYear,
          timetables: { lessons, colors, hidden, ta },
        }),
      );
      await waitFor(() => expect(notifications(store)).toContain('Saved to Google Drive'));
    });

    test('asks before replacing an existing copy, then saves on confirmation', async () => {
      jest.mocked(readSave).mockResolvedValue(timetableSave);
      const { store } = setup();
      fireEvent.click(screen.getByRole('button', { name: /Save to Drive/ }));

      expect(await screen.findByRole('alert')).toHaveTextContent('This replaces the copy saved on');
      expect(writeSave).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('button', { name: 'Replace saved copy' }));
      await waitFor(() => expect(writeSave).toHaveBeenCalled());
      await waitFor(() => expect(notifications(store)).toContain('Saved to Google Drive'));
    });

    test('does not save when the confirmation is cancelled', async () => {
      jest.mocked(readSave).mockResolvedValue(timetableSave);
      setup();
      fireEvent.click(screen.getByRole('button', { name: /Save to Drive/ }));
      await screen.findByRole('alert');

      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(writeSave).not.toHaveBeenCalled();
      expect(await screen.findByRole('button', { name: /Save to Drive/ })).toBeEnabled();
    });
  });

  describe('loading', () => {
    test('asks before replacing local data, then loads on confirmation', async () => {
      jest.mocked(readSave).mockResolvedValue(timetableSave);
      const { store, onLoaded } = setup();
      fireEvent.click(screen.getByRole('button', { name: /Load from Drive/ }));

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'This replaces the timetables on this device',
      );
      expect(store.getState().timetables.lessons).toEqual({});

      fireEvent.click(screen.getByRole('button', { name: 'Replace this device' }));
      await waitFor(() =>
        expect(store.getState().timetables.lessons).toEqual(timetableSave.timetables.lessons),
      );
      expect(onLoaded).toHaveBeenCalledWith(timetableSave);
      await waitFor(() => expect(notifications(store)).toContain('Loaded from Google Drive'));
    });

    test('refuses to load a save from another academic year', async () => {
      jest.mocked(readSave).mockResolvedValue({ ...timetableSave, academicYear: '2000/2001' });
      const { store } = setup();
      fireEvent.click(screen.getByRole('button', { name: /Load from Drive/ }));

      await waitFor(() =>
        expect(notifications(store)).toContain(
          "That save is from AY2000/2001 and can't be loaded into this year",
        ),
      );
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(store.getState().timetables.lessons).toEqual({});
    });

    test('says so when nothing has been saved yet', async () => {
      const { store } = setup();
      fireEvent.click(screen.getByRole('button', { name: /Load from Drive/ }));

      await waitFor(() =>
        expect(notifications(store)).toContain('Nothing has been saved to Google Drive yet'),
      );
    });
  });

  describe('deleting', () => {
    test('asks before deleting the cloud copy, then deletes on confirmation', async () => {
      jest.mocked(readSave).mockResolvedValue(timetableSave);
      const { store } = setup();
      fireEvent.click(screen.getByRole('button', { name: /^Delete cloud copy$/ }));

      expect(await screen.findByRole('alert')).toHaveTextContent('This cannot be undone');
      expect(deleteSave).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('button', { name: 'Delete cloud copy' }));
      await waitFor(() => expect(deleteSave).toHaveBeenCalledWith('token', 'timetables'));
      await waitFor(() =>
        expect(notifications(store)).toContain('Deleted the timetables from Google Drive'),
      );
    });

    test('says so when there is no cloud copy to delete', async () => {
      const { store } = setup();
      fireEvent.click(screen.getByRole('button', { name: /^Delete cloud copy$/ }));

      await waitFor(() =>
        expect(notifications(store)).toContain('Nothing has been saved to Google Drive yet'),
      );
      expect(deleteSave).not.toHaveBeenCalled();
    });
  });

  describe('failures', () => {
    test('surfaces a blocked sign-in popup as an error notification', async () => {
      jest
        .mocked(requestAccessToken)
        .mockRejectedValue(
          new DriveError(
            'The Google sign-in popup was blocked. Allow popups for this site and try again.',
            'popup-blocked',
          ),
        );
      const { store } = setup();
      fireEvent.click(screen.getByRole('button', { name: /Save to Drive/ }));

      await waitFor(() =>
        expect(notifications(store)).toContain(
          'The Google sign-in popup was blocked. Allow popups for this site and try again.',
        ),
      );
    });

    test('stays silent when the user cancels the sign-in popup', async () => {
      jest
        .mocked(requestAccessToken)
        .mockRejectedValue(new DriveError('Sign-in was cancelled', 'cancelled'));
      const { store } = setup();
      fireEvent.click(screen.getByRole('button', { name: /Save to Drive/ }));

      // Let the rejected sign-in settle before checking that nothing was reported
      await act(async () => {});
      expect(notifications(store)).toEqual([]);
      expect(writeSave).not.toHaveBeenCalled();
    });

    test('suggests a retry when Drive cannot be reached', async () => {
      jest
        .mocked(writeSave)
        .mockRejectedValue(new DriveError('Could not reach Google Drive', 'network'));
      const { store } = setup();
      fireEvent.click(screen.getByRole('button', { name: /Save to Drive/ }));

      await waitFor(() =>
        expect(notifications(store)).toContain('Could not reach Google Drive. Please try again.'),
      );
    });
  });
});

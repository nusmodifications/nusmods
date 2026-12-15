import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import config from 'config';
import ImproveVenueForm from './ImproveVenueForm';

const CENTRAL_LIBRARY: [number, number] = [1.2966113099432135, 103.77322643995288];

function getForm(container: HTMLElement): HTMLFormElement {
  const form = container.querySelector('form');
  if (!form) throw new Error('Form not rendered');
  return form;
}

function getMarker(container: HTMLElement): Element | null {
  return container.querySelector('.leaflet-marker-icon');
}

function getInstructions(container: HTMLElement): Element {
  const el = container.querySelector('small.instructions');
  if (!el) throw new Error('Instructions not rendered');
  return el;
}

describe('ImproveVenueForm', () => {
  beforeEach(() => {
    vi.spyOn(axios, 'post').mockResolvedValue({} as never);
    vi.spyOn(axios, 'get').mockResolvedValue({ data: { proposals: [] } } as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('lists existing proposals for the venue', async () => {
    vi.spyOn(axios, 'get').mockResolvedValue({
      data: {
        proposals: [
          { author: 'alice', patch: { floor: 3 }, url: 'https://github.com/x#issuecomment-1' },
        ],
      },
    } as never);

    render(<ImproveVenueForm venue="COM1-B108" />);

    await waitFor(() => expect(screen.getByText(/@alice/)).toBeInTheDocument());
    expect(screen.getByRole('link', { name: /@alice/ })).toHaveAttribute(
      'href',
      'https://github.com/x#issuecomment-1',
    );
  });

  it('renders no proposal list when the fetch fails', async () => {
    vi.spyOn(axios, 'get').mockRejectedValue(new Error('boom'));

    const { container } = render(<ImproveVenueForm venue="COM1-B108" />);

    await waitFor(() => expect(screen.queryByText(/Existing proposals/)).not.toBeInTheDocument());
    expect(getForm(container)).toBeInTheDocument();
  });

  it('starts without a pin and asks the user to place one', () => {
    const { container } = render(<ImproveVenueForm venue="COM1-B108" />);

    expect(
      screen.getByText('Click or tap the map to place the pin for COM1-B108'),
    ).toBeInTheDocument();
    expect(getInstructions(container)).not.toHaveClass('moved');
    expect(screen.getByRole('status')).not.toHaveTextContent('Pin placed');
    // No default pin: the map must not open with a marker (see #4551).
    expect(getMarker(container)).toBeNull();
  });

  it('blocks submission until a pin is placed, then submits it', async () => {
    const { container } = render(<ImproveVenueForm venue="COM1-B108" />);

    fireEvent.change(screen.getByLabelText(/room name/i), {
      target: { value: 'Seminar Room 1' },
    });

    // Submitting without a pin does nothing.
    fireEvent.submit(getForm(container));
    expect(axios.post).not.toHaveBeenCalled();
    expect(screen.getByText(/Click or tap the map to place the pin/)).toBeInTheDocument();

    // The "jump to" select places the pin (any updateLocation path works).
    // Note: Leaflet pan gestures can't be simulated in jsdom, so "panning no
    // longer places a pin" is covered by code review rather than a test.
    const jumpSelect = container.querySelector('select');
    if (!jumpSelect) throw new Error('Jump select not rendered');
    fireEvent.change(jumpSelect, { target: { value: 'Central Library' } });
    expect(getMarker(container)).not.toBeNull();

    // The instructions fade once a pin exists, and screen readers hear a
    // status announcement (SCSS resolves to an identity proxy under Vitest,
    // so the class is inspectable).
    expect(getInstructions(container)).toHaveClass('moved');
    expect(screen.getByRole('status')).toHaveTextContent('Pin placed');

    fireEvent.submit(getForm(container));

    await waitFor(() =>
      expect(screen.getByText(/thank you for helping us improve nusmods/i)).toBeInTheDocument(),
    );

    expect(axios.post).toHaveBeenCalledTimes(1);
    // Only the fields the user actually changed are proposed: room typed,
    // pin placed via the jump select; floor untouched (stays unproposed).
    expect(axios.post).toHaveBeenCalledWith(config.venueFeedbackApi, {
      venue: 'COM1-B108',
      room: 'Seminar Room 1',
      latlng: CENTRAL_LIBRARY,
    });
  });

  it('copies the existing room name and floor but still starts without a pin', () => {
    const { container } = render(
      <ImproveVenueForm
        venue="COM1-B108"
        existingLocation={{ roomName: 'Old Room', floor: 3, location: { x: 103.774, y: 1.294 } }}
      />,
    );

    expect((screen.getByLabelText(/room name/i) as HTMLInputElement).value).toBe('Old Room');
    expect((screen.getByLabelText(/what floor/i) as HTMLInputElement).value).toBe('3');
    expect(getMarker(container)).toBeNull();
  });

  it('submits a partial correction (field change, no pin) for a known venue', async () => {
    const { container } = render(
      <ImproveVenueForm
        venue="COM1-B108"
        existingLocation={{ roomName: 'Old Room', floor: 3, location: { x: 103.774, y: 1.294 } }}
      />,
    );

    // A field change alone counts as a correction — no pin required.
    fireEvent.change(screen.getByLabelText(/room name/i), {
      target: { value: 'New Room' },
    });

    fireEvent.submit(getForm(container));

    await waitFor(() =>
      expect(screen.getByText(/thank you for helping us improve nusmods/i)).toBeInTheDocument(),
    );

    expect(axios.post).toHaveBeenCalledTimes(1);
    // The untouched floor (3) is NOT re-proposed — only the changed room.
    expect(axios.post).toHaveBeenCalledWith(config.venueFeedbackApi, {
      venue: 'COM1-B108',
      room: 'New Room',
    });
  });

  it('submits exponent-notation floors as their integer value', async () => {
    const { container } = render(
      <ImproveVenueForm
        venue="COM1-B108"
        existingLocation={{ roomName: 'Old Room', floor: 3, location: { x: 103.774, y: 1.294 } }}
      />,
    );

    // The numeric input accepts exponent notation; parseInt would submit 1.
    fireEvent.change(screen.getByLabelText(/what floor/i), { target: { value: '1e1' } });
    fireEvent.submit(getForm(container));

    await waitFor(() =>
      expect(screen.getByText(/thank you for helping us improve nusmods/i)).toBeInTheDocument(),
    );

    expect(axios.post).toHaveBeenCalledWith(config.venueFeedbackApi, {
      venue: 'COM1-B108',
      floor: 10,
    });
  });

  it('blocks submission when a known venue has no changes yet', () => {
    const { container } = render(
      <ImproveVenueForm
        venue="COM1-B108"
        existingLocation={{ roomName: 'Old Room', floor: 3, location: { x: 103.774, y: 1.294 } }}
      />,
    );

    fireEvent.submit(getForm(container));
    expect(axios.post).not.toHaveBeenCalled();
  });
});

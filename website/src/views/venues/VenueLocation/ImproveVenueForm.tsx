import React from 'react';
import type { LatLng } from 'leaflet';
import { MapContainer, Marker, TileLayer, useMapEvents } from 'react-leaflet';
import classnames from 'classnames';
import axios from 'axios';
import { produce } from 'immer';

import { MapPin, ThumbsUp } from 'react-feather';
import type { LatLngTuple, Venue, VenueLocation } from 'types/venues';
import config from 'config';
import LoadingSpinner from 'views/components/LoadingSpinner';
import { markerIcon } from 'views/components/map/icons';
import ExpandMap from 'views/components/map/ExpandMap';
import MapViewportChanger from 'views/components/map/MapViewportChanger';
import { isIOS } from 'bootstrapping/browser';

import mapStyles from 'views/components/map/LocationMap.scss';
import { captureException } from 'utils/error';
import styles from './ImproveVenueForm.scss';

/**
 * Calls `onLocationSelected` when the map is clicked on. Pan gestures do not
 * place a pin.
 *
 * This component exists as passing `eventHandlers` to `MapContainer` has no
 * effect. See: https://github.com/PaulLeCam/react-leaflet/issues/779
 */
const MapLocationSelector: React.FC<{
  onLocationSelected: (latlng: LatLng) => void;
}> = ({ onLocationSelected }) => {
  useMapEvents({
    click: ({ latlng }) => onLocationSelected(latlng),
  });
  return null;
};

type Props = {
  venue: Venue;
  existingLocation?: VenueLocation | null;
  onBack?: () => void;
};

type ProposalLink = {
  author: string | null;
  patch: Record<string, unknown>;
  // The wire contract allows null (source.url ?? null); render a plain line
  // instead of a self-link keyed "null" when it happens.
  url: string | null;
};

type State = {
  // Form data
  roomName: string;
  // The floor input as a string: '' means "no floor given", which also lets
  // the form leave a recorded label floor (eg. "Ground") untouched instead
  // of proposing a wrong numeric default.
  floor: string;
  // The pin the user placed; null until they place one explicitly.
  location: LatLngTuple | null;

  // Open proposals for this venue; null until loaded or on failure.
  proposals: ProposalLink[] | null;

  // Form state
  submitting: boolean;
  submitted: boolean;
  isMapExpanded: boolean;
  promptUpdateMap: boolean;

  /**
   * Viewport center.
   *
   * `center` is stored as a separate state because it may be animated
   * separately from `location`. `center` may not be updated; use
   * `map.getCenter` if possible.
   */
  center: LatLng | LatLngTuple;

  error?: Error;
};

const wellKnownLocations: Record<string, LatLngTuple> = {
  'Central Library': [1.2966113099432135, 103.77322643995288],
  UTown: [1.304448761575499, 103.77278119325639],
  Science: [1.2964893900409042, 103.78065884113312],
  Engineering: [1.3002873614041492, 103.77067700028421],
  Computing: [1.2935772164129489, 103.7741592837536],
  "Prince George's Park": [1.2909124430918655, 103.78115504980089],
  'Bukit Timah Campus': [1.3189664358274156, 103.81760090589525],
};

export default class ImproveVenueForm extends React.PureComponent<Props, State> {
  constructor(props: Props) {
    super(props);

    const { existingLocation } = props;

    // A recorded floor we can show in the numeric input; label floors (eg.
    // "Ground") or a missing floor start empty, and an untouched empty floor
    // is never proposed as a change.
    const initialFloor =
      typeof existingLocation?.floor === 'number' ? String(existingLocation.floor) : '';

    this.state = {
      center: existingLocation?.location
        ? [existingLocation.location.y, existingLocation.location.x]
        : wellKnownLocations['Central Library'],
      roomName: (existingLocation?.roomName ?? '').trim(),
      floor: initialFloor,
      location: null,
      proposals: null,
      submitting: false,
      submitted: false,
      isMapExpanded: false,
      promptUpdateMap: false,
    };
  }

  /** The recorded values this form started from — fields matching these are not proposed. */
  private baseline(): { roomName: string; floor: string } {
    const { existingLocation } = this.props;
    return {
      roomName: (existingLocation?.roomName ?? '').trim(),
      floor: typeof existingLocation?.floor === 'number' ? String(existingLocation.floor) : '',
    };
  }

  override componentDidMount() {
    axios
      .get(`${config.venueFeedbackApi}?venue=${encodeURIComponent(this.props.venue)}`)
      .then((res) => this.setState({ proposals: res.data?.proposals ?? null }))
      .catch(() => this.setState({ proposals: null }));
  }

  /**
   * A correction exists when a pin is placed, or (for venues that already
   * have data) when a field differs from the recorded values — partial
   * corrections need not re-place the pin. For an unknown venue the pin is
   * the correction (a room name completes it; the batch flow flags
   * room-name-less proposals as incomplete).
   */
  hasCorrections = (): boolean => {
    const { location, roomName, floor } = this.state;
    const { existingLocation } = this.props;

    if (!existingLocation) {
      return location !== null;
    }

    const { roomName: initialRoom, floor: initialFloor } = this.baseline();
    // Trim both sides: a trailing-space edit is not a correction (the
    // endpoint trims too), and recorded names may carry whitespace. An empty
    // floor input means "no floor given", not "clear the floor" — the flow
    // cannot express clearing, and the help text says blank preserves the
    // recorded floor.
    return (
      location !== null ||
      roomName.trim() !== initialRoom ||
      (floor !== '' && floor !== initialFloor)
    );
  };

  onSubmit = (evt: React.SyntheticEvent<HTMLFormElement>) => {
    evt.preventDefault();

    if (!this.hasCorrections()) {
      // Shake the prompt a little to prompt the user to place the pin
      this.setState({ promptUpdateMap: true });
      setTimeout(() => this.setState({ promptUpdateMap: false }), 500);
      return;
    }

    this.setState({ submitting: true });

    const { roomName, floor, location } = this.state;
    const { venue } = this.props;
    const { roomName: initialRoom, floor: initialFloor } = this.baseline();

    // Propose only what actually changed: an untouched room/floor must never
    // ride along in the payload (a recorded label floor or a missing room
    // name would otherwise be overwritten with defaults).
    const payload: { venue: string; room?: string; floor?: number; latlng?: LatLngTuple } = {
      venue,
    };
    if (roomName.trim() !== initialRoom) {
      payload.room = roomName.trim();
    }
    if (floor !== initialFloor && floor !== '') {
      // Number(), not parseInt: the numeric input accepts exponent notation
      // ("1e1"), and parseInt would silently submit 1 instead of 10.
      const parsed = Number(floor);
      if (Number.isFinite(parsed) && Number.isInteger(parsed)) {
        payload.floor = parsed;
      }
    }
    if (location) {
      payload.latlng = location;
    }

    axios
      .post(config.venueFeedbackApi, payload)
      .then(() => this.setState({ submitted: true }))
      .catch((originalError) => {
        const error = new Error(
          `Error while submitting improve venue form - ${originalError.message}`,
        );
        captureException(error, { originalError });
        this.setState({ error });
      })
      .then(() => this.setState({ submitting: false }));
  };

  onMapJump = (evt: React.SyntheticEvent<HTMLSelectElement>) => {
    if (!(evt.target instanceof HTMLSelectElement)) return;

    const location = wellKnownLocations[evt.target.value];
    if (location) this.updateLocation(location);
  };

  geolocate = () => {
    navigator.geolocation.getCurrentPosition((position) =>
      this.updateLocation([position.coords.latitude, position.coords.longitude]),
    );
  };

  updateLocation = (latlng: LatLng | LatLngTuple, updateViewport = true) => {
    this.setState((state) =>
      produce(state, (draft) => {
        const latlngTuple: [number, number] = Array.isArray(latlng)
          ? latlng
          : [latlng.lat, latlng.lng];
        draft.location = latlngTuple;

        if (updateViewport) {
          draft.center = latlngTuple;
        }
      }),
    );
  };

  override render() {
    const { location, floor, roomName, isMapExpanded } = this.state;

    if (this.state.submitted) {
      return (
        <div className={styles.submitted}>
          <ThumbsUp />
          <p>
            Thank you for helping us improve NUSMods! A maintainer will review your correction and
            merge it once it is verified.
          </p>
        </div>
      );
    }

    if (this.state.submitting) {
      return <LoadingSpinner />;
    }

    // HACK: There's an iOS bug that clips the expanded map around the modal,
    // making it impossible to exit the expanded state. While we find a better
    // solution for now we'll just hide the button
    const showExpandMapBtn = !isIOS;

    return (
      <form className="form-row" onSubmit={this.onSubmit}>
        {this.state.error && (
          <div className="col-sm-12">
            <div className="alert alert-warning">
              There was a problem submitting your feedback. Please try again later.
            </div>
          </div>
        )}

        <div className="form-group col-sm-7">
          <label htmlFor="improve-venue-room">Room Name</label>
          {/* Required: a venue missing from venues.json needs a room name to
              form a valid entry (venue search reads it unguarded); the batch
              flow flags room-name-less proposals as incomplete. Known venues
              start with the recorded name pre-filled. */}
          <input
            className="form-control"
            id="improve-venue-room"
            type="text"
            placeholder="eg. Seminar Room 2, Physics Lab 5"
            value={roomName}
            onChange={(evt) => this.setState({ roomName: evt.target.value })}
            required
          />
        </div>

        <div className="form-group col-sm-5">
          <label htmlFor="improve-venue-floor">What floor is this room on?</label>
          <input
            className="form-control"
            id="improve-venue-floor"
            aria-describedby="improve-venue-floor-help"
            type="number"
            step="1"
            placeholder="eg. 1"
            value={floor}
            onChange={(evt) => this.setState({ floor: evt.target.value })}
          />
          <small className="form-text text-muted" id="improve-venue-floor-help">
            Use negative numbers for basement floors. Leave empty to keep the recorded floor.
          </small>
        </div>

        <div
          className={classnames('col-sm-12', mapStyles.mapWrapper, {
            [mapStyles.expanded]: isMapExpanded,
          })}
        >
          <MapContainer className={mapStyles.map} center={this.state.center} zoom={18} maxZoom={18}>
            <MapViewportChanger center={this.state.center} />
            <MapLocationSelector onLocationSelected={this.updateLocation} />
            {location && (
              <Marker
                position={location}
                icon={markerIcon}
                eventHandlers={{
                  dragend: (evt) => this.updateLocation(evt.target.getLatLng()),
                }}
                draggable
                autoPan
              />
            )}
            <TileLayer
              attribution='&amp;copy <a href="http://osm.org/copyright">OpenStreetMap</a> contributors'
              url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
            />
            {showExpandMapBtn && (
              <ExpandMap
                isExpanded={isMapExpanded}
                onToggleExpand={() => this.setState({ isMapExpanded: !isMapExpanded })}
              />
            )}
          </MapContainer>

          <select
            className={classnames('form-control', styles.jumpSelect)}
            onChange={this.onMapJump}
          >
            <option>Jump to...</option>
            {Object.keys(wellKnownLocations).map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>

          <small
            className={classnames(styles.instructions, {
              [styles.moved]: location !== null,
              [styles.shake]: this.state.promptUpdateMap,
            })}
          >
            Click or tap the map to place the pin for {this.props.venue}
          </small>

          <p className="sr-only" role="status">
            {location !== null
              ? 'Pin placed on the map. Drag the pin to fine-tune, or submit the form.'
              : ''}
          </p>

          {'geolocation' in navigator && (
            <button
              className={classnames('btn btn-sm btn-secondary', styles.geolocate)}
              title="Center on my location"
              aria-label="Center on my location"
              type="button"
              onClick={this.geolocate}
            >
              <MapPin /> Use my location
            </button>
          )}
        </div>

        {showExpandMapBtn && (
          <p className={styles.fullscreenTip}>
            Tip: Open the map in fullscreen to easily edit the location
          </p>
        )}

        {this.state.proposals && this.state.proposals.length > 0 && (
          <div className={classnames(styles.proposals, 'col-sm-12')}>
            <p className={styles.proposalsTitle}>Existing proposals for this venue:</p>
            <ul className={styles.proposalsList}>
              {this.state.proposals.map((proposal, index) => (
                <li key={proposal.url ?? `proposal-${index}`}>
                  {proposal.url ? (
                    <a href={proposal.url} rel="noreferrer">
                      @{proposal.author ?? 'anonymous'}: {JSON.stringify(proposal.patch)}
                    </a>
                  ) : (
                    <span>
                      @{proposal.author ?? 'anonymous'}: {JSON.stringify(proposal.patch)}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className={classnames(styles.actions, 'col-sm-12')}>
          {this.props.onBack && (
            <button type="button" className="btn btn-lg btn-secondary" onClick={this.props.onBack}>
              Back
            </button>
          )}

          <button
            className={classnames('btn btn-lg btn-primary', {
              disabled: !this.hasCorrections(),
            })}
            type="submit"
          >
            Submit
          </button>
        </div>
      </form>
    );
  }
}

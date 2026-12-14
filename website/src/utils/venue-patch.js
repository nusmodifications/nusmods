/**
 * Shared venue-patch validation and merge logic.
 *
 * Single source of truth for what a venue correction may contain, used by
 * the venue-feedback endpoint and the batch-PR scripts (plain Node) — so
 * validation cannot drift between them. Plain JS + JSDoc because the Node
 * consumers run without a build step (tsconfig has allowJs).
 *
 * A venue patch is a field-level update over an existing venues.json entry:
 * omitted fields AND unknown fields on the existing entry (nusRoomCode,
 * location.z) are preserved, so a pin-only correction never wipes roomName or
 * floor.
 */

const VENUE_CODE_RE = /^[A-Za-z0-9._/-]{1,40}$/;

// Loose bounds covering the whole of Singapore.
const SINGAPORE_BOUNDS = { minLat: 1.1, maxLat: 1.5, minLng: 103.5, maxLng: 104.1 };

const PATCH_KEYS = new Set(['roomName', 'floor', 'location']);

// eslint-disable-next-line no-control-regex -- matches C0 controls + DEL; that is the point
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * @typedef {object} VenuePatch
 * @property {string} [roomName]
 * @property {number|string|null} [floor]
 * @property {{ x: number, y: number }} [location]
 */

/**
 * Returns the venue code as it appears in venues.json when known (case
 * insensitive match), otherwise the upper-cased code. Grouping proposals by
 * canonical code keeps case-variant submissions (eg. "com1-b108") from
 * splitting into separate venues.
 * @param {string} venue
 * @param {string[]|undefined} [knownVenueCodes]
 * @returns {string}
 */
function canonicalVenueCode(venue, knownVenueCodes) {
  if (Array.isArray(knownVenueCodes)) {
    // Exact match wins: legacy case-variant duplicates (eg. i3-0344 /
    // I3-0344) must not redirect a correction aimed at one key onto the
    // other. Case-insensitive matching is only the fallback.
    if (knownVenueCodes.includes(venue)) {
      return venue;
    }
    const lower = venue.toLowerCase();
    const match = knownVenueCodes.find((code) => code.toLowerCase() === lower);
    if (match) return match;
  }
  return venue.toUpperCase();
}

/**
 * Shared floor rule, mirroring the venues.json data model (number | string |
 * null): an integer in [-10, 50], or a short label (eg. "Ground") with no
 * control characters. Used by both patch validation and form intake so the
 * two cannot drift.
 * @param {unknown} value
 * @param {boolean} allowNull patches may set floor to null to clear it; form
 *   intake treats an absent floor as "unchanged" instead
 * @returns {string|null} error message, or null when valid
 */
function floorError(value, allowNull) {
  if (value === null) {
    return allowNull ? null : 'floor must not be null';
  }
  if (typeof value === 'number') {
    if (Number.isInteger(value) && value >= -10 && value <= 50) {
      return null;
    }
    return 'floor must be an integer between -10 and 50';
  }
  if (
    typeof value === 'string' &&
    value.trim() !== '' &&
    value.length <= 20 &&
    !CONTROL_CHARS_RE.test(value)
  ) {
    return null;
  }
  return 'floor must be an integer between -10 and 50 or a short label';
}

/**
 * @param {unknown} venue
 * @returns {string|null} error message, or null when valid
 */
function validateVenueCode(venue) {
  if (typeof venue !== 'string' || !VENUE_CODE_RE.test(venue)) {
    return 'venue code must match [A-Za-z0-9._/-]{1,40}';
  }
  // Catches __proto__, constructor, toString, hasOwnProperty and every other
  // Object.prototype member, not just the three historically problematic keys.
  if (venue in Object.prototype) {
    return 'venue code collides with an Object.prototype member';
  }
  return null;
}

/**
 * Validates one venue's patch (the value side of a proposal). Unknown patch
 * fields are rejected rather than merged, so junk cannot reach venues.json.
 * @param {unknown} patch
 * @returns {string|null} error message, or null when valid
 */
function validatePatch(patch) {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
    return 'patch must be an object';
  }
  if (Object.keys(patch).length === 0) {
    return 'patch must change at least one field';
  }
  for (const key of Object.keys(patch)) {
    if (!PATCH_KEYS.has(key)) {
      return `unknown patch field "${key}"`;
    }
    if (key === 'roomName') {
      const room = patch.roomName;
      if (typeof room !== 'string' || room.trim() === '' || room.length > 120) {
        return 'roomName must be a 1-120 character string';
      }
      if (CONTROL_CHARS_RE.test(room)) {
        return 'roomName must not contain control characters';
      }
    } else if (key === 'floor') {
      const error = floorError(patch.floor, true);
      if (error) {
        return error;
      }
    } else if (key === 'location') {
      const location = patch.location;
      if (location === null || typeof location !== 'object' || Array.isArray(location)) {
        return 'location must be an object with numeric x and y';
      }
      const { x, y } = location;
      const finite = (value) => typeof value === 'number' && Number.isFinite(value);
      if (!finite(x) || !finite(y)) {
        return 'location x and y must be finite numbers';
      }
      if (
        y < SINGAPORE_BOUNDS.minLat ||
        y > SINGAPORE_BOUNDS.maxLat ||
        x < SINGAPORE_BOUNDS.minLng ||
        x > SINGAPORE_BOUNDS.maxLng
      ) {
        return 'location is outside Singapore';
      }
      const extra = Object.keys(location).filter((field) => field !== 'x' && field !== 'y');
      if (extra.length) {
        return `unknown location fields: ${extra.join(', ')}`;
      }
    }
  }
  return null;
}

/**
 * Validates a whole proposal — the single-venue map a correction carries,
 * eg. `{ "COM1-B108": { "location": { "x": 103.77, "y": 1.29 } } }`.
 * @param {unknown} proposal
 * @returns {{ ok: true, venue: string, patch: VenuePatch } | { ok: false, error: string }}
 */
function validateProposal(proposal) {
  if (proposal === null || typeof proposal !== 'object' || Array.isArray(proposal)) {
    return { ok: false, error: 'proposal must be an object' };
  }
  const venues = Object.keys(proposal);
  if (venues.length !== 1) {
    return { ok: false, error: 'proposal must contain exactly one venue' };
  }
  const venue = venues[0];
  const codeError = validateVenueCode(venue);
  if (codeError) return { ok: false, error: codeError };
  const patchError = validatePatch(proposal[venue]);
  if (patchError) return { ok: false, error: `venue ${venue}: ${patchError}` };
  return { ok: true, venue, patch: proposal[venue] };
}

/**
 * Field-level merge over an existing entry: fields the patch omits and
 * unknown fields on the existing entry survive.
 * @param {object|undefined} existing
 * @param {VenuePatch} patch validated by validatePatch
 * @returns {VenuePatch & Record<string, unknown>}
 */
function patchVenueEntry(existing, patch) {
  const merged = { ...existing, ...patch };
  // Merge location field-wise so pin corrections preserve existing z (22
  // entries carry location.z); a wholesale replace would drop it.
  if (patch.location && existing?.location) {
    merged.location = { ...existing.location, ...patch.location };
  }
  return merged;
}

/**
 * Validates the JSON body posted by the venue correction form:
 * { venue, room, floor, latlng: [lat, lng], reporterEmail?, debug? }.
 * Shared by the intake endpoint and the batch scripts so validation cannot
 * drift between them.
 * @param {unknown} body
 * @returns {{ valid: true, submission: { venue: string, roomName: string|undefined, floor: number|string|undefined, latitude: number|undefined, longitude: number|undefined, reporterEmail?: string, debug?: boolean } } | { valid: false, error: string }}
 */
function validateSubmission(body) {
  if (typeof body !== 'object' || body === null) {
    return { valid: false, error: 'Request body must be a JSON object' };
  }
  const { venue, room, floor, latlng, reporterEmail, debug } = body;

  const codeError = validateVenueCode(venue);
  if (codeError) {
    return { valid: false, error: codeError };
  }

  // Partial corrections: room, floor and latlng are each optional, but at
  // least one must be present.
  let roomName;
  if (room !== undefined && room !== null) {
    if (typeof room !== 'string') {
      return { valid: false, error: 'room must be a string' };
    }
    if (CONTROL_CHARS_RE.test(room)) {
      return { valid: false, error: 'room must not contain control characters' };
    }
    if (room.trim() === '' || room.trim().length > 120) {
      return { valid: false, error: 'room must be between 1 and 120 characters' };
    }
    roomName = room.trim();
  }

  let floorValue;
  if (floor !== undefined && floor !== null) {
    // Same rule as patches (integer or short label), minus the null-clear:
    // an absent floor at intake means "unchanged".
    const error = floorError(floor, false);
    if (error) {
      return { valid: false, error };
    }
    floorValue = floor;
  }

  let latitude;
  let longitude;
  if (latlng !== undefined && latlng !== null) {
    if (
      !Array.isArray(latlng) ||
      latlng.length !== 2 ||
      !Number.isFinite(latlng[0]) ||
      !Number.isFinite(latlng[1])
    ) {
      return { valid: false, error: 'latlng must be a [latitude, longitude] pair' };
    }
    latitude = latlng[0];
    longitude = latlng[1];
    if (
      latitude < SINGAPORE_BOUNDS.minLat ||
      latitude > SINGAPORE_BOUNDS.maxLat ||
      longitude < SINGAPORE_BOUNDS.minLng ||
      longitude > SINGAPORE_BOUNDS.maxLng
    ) {
      return { valid: false, error: 'latlng is outside Singapore' };
    }
  }

  if (roomName === undefined && floorValue === undefined && latitude === undefined) {
    return { valid: false, error: 'provide at least one of room, floor or latlng' };
  }

  let email;
  if (reporterEmail !== undefined && reporterEmail !== null && reporterEmail !== '') {
    if (
      typeof reporterEmail !== 'string' ||
      reporterEmail.length > 254 ||
      !EMAIL_RE.test(reporterEmail)
    ) {
      return { valid: false, error: 'reporterEmail must be a valid email address' };
    }
    email = reporterEmail;
  }

  if (debug !== undefined && typeof debug !== 'boolean') {
    return { valid: false, error: 'debug must be a boolean' };
  }

  return {
    valid: true,
    submission: {
      venue,
      roomName,
      floor: floorValue,
      latitude,
      longitude,
      reporterEmail: email,
      debug,
    },
  };
}

/**
 * Existing venues.json keys that differ only by case (legacy duplicates),
 * reported so the maintainer can see them in the batch review index.
 * @param {object} venues
 * @returns {string[][]}
 */
function caseVariantDuplicateGroups(venues) {
  const byLower = new Map();
  for (const key of Object.keys(venues)) {
    const lower = key.toLowerCase();
    const group = byLower.get(lower);
    if (group) group.push(key);
    else byLower.set(lower, [key]);
  }
  return [...byLower.values()].filter((group) => group.length > 1);
}

module.exports = {
  VENUE_CODE_RE,
  SINGAPORE_BOUNDS,
  canonicalVenueCode,
  validateVenueCode,
  validatePatch,
  validateProposal,
  patchVenueEntry,
  validateSubmission,
  caseVariantDuplicateGroups,
  floorError,
};

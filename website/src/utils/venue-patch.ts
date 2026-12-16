/**
 * Shared venue-patch validation and merge logic.
 *
 * Single source of truth for what a venue correction may contain, used by
 * the venue-feedback endpoint and the batch-PR scripts — so validation
 * cannot drift between them. The maintainer CLI runs this module directly
 * via tsx (scripts/venue-batch.ts); no build step.
 *
 * A venue patch is a field-level update over an existing venues.json entry:
 * omitted fields AND unknown fields on the existing entry (nusRoomCode,
 * location.z) are preserved, so a pin-only correction never wipes roomName or
 * floor.
 */

export type VenueLocation = { x: number; y: number; z?: number };

/** Field-level update over an entry; every field optional, ≥1 required. */
export type VenuePatch = {
  roomName?: string;
  floor?: number | string | null;
  location?: { x: number; y: number };
};

/** One venues.json entry: known fields plus whatever legacy keys exist. */
export type VenueEntry = {
  roomName?: string;
  floor?: number | string | null;
  location?: VenueLocation;
  [key: string]: unknown;
};

const VENUE_CODE_RE = /^[A-Za-z0-9._/-]{1,40}$/;

// Loose bounds covering the whole of Singapore.
const SINGAPORE_BOUNDS = { minLat: 1.1, maxLat: 1.5, minLng: 103.5, maxLng: 104.1 };

const PATCH_KEYS = new Set(['roomName', 'floor', 'location']);

/**
 * True when `value` carries C0 controls (U+0000–U+001F), DEL (U+007F), or
 * the Unicode format characters that reorder or hide text: bidi marks
 * (U+200E, U+200F), line & paragraph separators and bidi embeds
 * (U+2028–U+202E), and bidi isolates (U+2066–U+2069). Matching them is the
 * point — proposal text must not smuggle invisible or reordering characters
 * into venue data. An explicit code-point scan rather than a regex literal,
 * so the intentional control-character matching needs no lint suppression.
 */
function hasControlOrBidiChars(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0);
    if (code === undefined) {
      continue;
    }
    if (
      code <= 0x1f ||
      code === 0x7f ||
      code === 0x200e ||
      code === 0x200f ||
      (code >= 0x2028 && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Returns the venue code as it appears in venues.json when known (case
 * insensitive match), otherwise the upper-cased code. Grouping proposals by
 * canonical code keeps case-variant submissions (eg. "com1-b108") from
 * splitting into separate venues.
 */
export function canonicalVenueCode(venue: string, knownVenueCodes?: string[]): string {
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
 * two cannot drift. Patches may set floor to null to clear it; form intake
 * treats an absent floor as "unchanged" instead.
 * @returns error message, or null when valid
 */
export function floorError(value: unknown, allowNull: boolean): string | null {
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
    !hasControlOrBidiChars(value)
  ) {
    return null;
  }
  return 'floor must be an integer between -10 and 50 or a short label';
}

/** @returns error message, or null when valid */
export function validateVenueCode(venue: unknown): string | null {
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
 * @returns error message, or null when valid
 */
export function validatePatch(patch: unknown): string | null {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
    return 'patch must be an object';
  }
  const record = patch as Record<string, unknown>;
  if (Object.keys(record).length === 0) {
    return 'patch must change at least one field';
  }
  for (const key of Object.keys(record)) {
    if (!PATCH_KEYS.has(key)) {
      return `unknown patch field "${key}"`;
    }
    if (key === 'roomName') {
      const room = record.roomName;
      if (typeof room !== 'string' || room.trim() === '' || room.length > 120) {
        return 'roomName must be a 1-120 character string';
      }
      if (hasControlOrBidiChars(room)) {
        return 'roomName must not contain control characters';
      }
    } else if (key === 'floor') {
      const error = floorError(record.floor, true);
      if (error) {
        return error;
      }
    } else if (key === 'location') {
      const location = record.location;
      if (location === null || typeof location !== 'object' || Array.isArray(location)) {
        return 'location must be an object with numeric x and y';
      }
      const { x, y } = location as Record<string, unknown>;
      const finite = (value: unknown) => typeof value === 'number' && Number.isFinite(value);
      if (!finite(x) || !finite(y)) {
        return 'location x and y must be finite numbers';
      }
      const coords = location as { x: number; y: number };
      if (
        coords.y < SINGAPORE_BOUNDS.minLat ||
        coords.y > SINGAPORE_BOUNDS.maxLat ||
        coords.x < SINGAPORE_BOUNDS.minLng ||
        coords.x > SINGAPORE_BOUNDS.maxLng
      ) {
        return 'location is outside Singapore';
      }
      const extra = Object.keys(location as object).filter(
        (field) => field !== 'x' && field !== 'y',
      );
      if (extra.length) {
        return `unknown location fields: ${extra.join(', ')}`;
      }
    }
  }
  return null;
}

export type ProposalResult =
  | { ok: true; venue: string; patch: VenuePatch }
  | { ok: false; error: string };

/**
 * Validates a whole proposal — the single-venue map a correction carries,
 * eg. `{ "COM1-B108": { "location": { "x": 103.77, "y": 1.29 } } }`.
 */
export function validateProposal(proposal: unknown): ProposalResult {
  if (proposal === null || typeof proposal !== 'object' || Array.isArray(proposal)) {
    return { ok: false, error: 'proposal must be an object' };
  }
  const record = proposal as Record<string, unknown>;
  const venues = Object.keys(record);
  if (venues.length !== 1) {
    return { ok: false, error: 'proposal must contain exactly one venue' };
  }
  const venue = venues[0];
  const codeError = validateVenueCode(venue);
  if (codeError) return { ok: false, error: codeError };
  const patchError = validatePatch(record[venue]);
  if (patchError) return { ok: false, error: `venue ${venue}: ${patchError}` };
  return { ok: true, venue, patch: record[venue] as VenuePatch };
}

/**
 * Field-level merge over an existing entry: fields the patch omits and
 * unknown fields on the existing entry survive.
 */
export function patchVenueEntry(existing: VenueEntry | undefined, patch: VenuePatch): VenueEntry {
  const merged: VenueEntry = { ...existing, ...patch };
  // Merge location field-wise so pin corrections preserve existing z (22
  // entries carry location.z); a wholesale replace would drop it.
  if (patch.location && existing?.location) {
    merged.location = { ...existing.location, ...patch.location };
  }
  return merged;
}

export type Submission = {
  venue: string;
  roomName?: string;
  floor?: number | string;
  latitude?: number;
  longitude?: number;
};

export type SubmissionResult =
  | { valid: true; submission: Submission }
  | { valid: false; error: string };

/**
 * Validates the JSON body posted by the venue correction form:
 * { venue, room, floor, latlng: [lat, lng] }. Field rules are delegated to
 * validatePatch — the single validation path shared with proposal parsing —
 * so intake and batch can never drift.
 */
export function validateSubmission(body: unknown): SubmissionResult {
  if (typeof body !== 'object' || body === null) {
    return { valid: false, error: 'Request body must be a JSON object' };
  }
  const { venue, room, floor, latlng } = body as Record<string, unknown>;

  const codeError = validateVenueCode(venue);
  if (codeError) {
    return { valid: false, error: codeError };
  }

  // Partial corrections: room, floor and latlng are each optional, but at
  // least one must be present. latlng is [latitude, longitude]; patches and
  // venues.json use location { x: lng, y: lat }.
  const patch: Record<string, unknown> = {};
  if (room !== undefined && room !== null) {
    if (typeof room !== 'string') {
      return { valid: false, error: 'room must be a string' };
    }
    patch.roomName = room.trim();
  }
  if (floor !== undefined && floor !== null) {
    // An absent floor at intake means "unchanged"; patches use null to clear.
    patch.floor = floor;
  }
  if (latlng !== undefined && latlng !== null) {
    if (
      !Array.isArray(latlng) ||
      latlng.length !== 2 ||
      !Number.isFinite(latlng[0]) ||
      !Number.isFinite(latlng[1])
    ) {
      return { valid: false, error: 'latlng must be a [latitude, longitude] pair' };
    }
    patch.location = { x: latlng[1], y: latlng[0] };
  }

  if (Object.keys(patch).length === 0) {
    return { valid: false, error: 'provide at least one of room, floor or latlng' };
  }

  const patchError = validatePatch(patch);
  if (patchError) {
    return { valid: false, error: patchError };
  }

  // Shapes are guaranteed by the validators above.
  const location = patch.location as { x: number; y: number } | undefined;
  return {
    valid: true,
    submission: {
      venue: venue as string,
      roomName: patch.roomName as string | undefined,
      floor: patch.floor as number | string | undefined,
      latitude: location?.y,
      longitude: location?.x,
    },
  };
}

/**
 * Existing venues.json keys that differ only by case (legacy duplicates),
 * reported so the maintainer can see them in the batch review index.
 */
export function caseVariantDuplicateGroups(venues: Record<string, unknown>): string[][] {
  const byLower = new Map<string, string[]>();
  for (const key of Object.keys(venues)) {
    const lower = key.toLowerCase();
    const group = byLower.get(lower);
    if (group) group.push(key);
    else byLower.set(lower, [key]);
  }
  return [...byLower.values()].filter((group) => group.length > 1);
}

export { VENUE_CODE_RE, SINGAPORE_BOUNDS };

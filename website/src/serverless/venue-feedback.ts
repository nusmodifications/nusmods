// Vercel compiles API functions as CommonJS (see api/tsconfig.json), so their
// runtime dependencies must be loadable with require().

import type { VenueLocation, VenueLocationMap } from '../types/venues';
import venues from '../data/venues.json';
import { getBuildingLocation, getBuildingPrefix } from '../utils/venueCode';
import { haversineMeters } from '../utils/geo';
import type { Handler } from './handler';

const GITHUB_REPO = 'nusmodifications/nusmods';
const ISSUE_LABEL = 'venue data';

// Open issue lists are paginated 100 at a time; cap the number of pages so a
// pathological backlog can't make submissions hang.
const MAX_ISSUE_PAGES = 5;

// Loose bounds covering the whole of Singapore, used to reject obviously
// invalid pins.
const SINGAPORE_BOUNDS = { minLat: 1.1, maxLat: 1.5, minLng: 103.5, maxLng: 104.1 };

// A pin further than this from the building centroid is suspicious enough to
// flag for maintainers; a pin within this distance is confirmed as plausible.
// The warn distance sits just above the generator's 200 m outlier-trim
// radius, so legitimate room pins (inside that radius by construction) are
// not flagged — while pins anchored at Central Library for buildings 250-400 m
// away (E3, AS3, E1, …) are.
const QC_WARN_DISTANCE_M = 250;
const QC_CONFIRM_DISTANCE_M = 150;

// Venue codes contain letters, digits and a few separators (eg. "E-Hybrid_B",
// "CQT/S15"). Anything else risks breaking the issue body or the JSON block
// that website/scripts/apply-venue-updates.js parses.
const VENUE_CODE_RE = /^[A-Za-z0-9._/-]{1,40}$/;

// Keys that would interact with JavaScript prototypes if such an issue were
// ever applied to venues.json.
const FORBIDDEN_VENUE_CODES = new Set(['__proto__', 'constructor', 'prototype']);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export type VenueFeedbackSubmission = {
  venue: string;
  roomName: string;
  floor: number;
  latitude: number;
  longitude: number;
  reporterEmail?: string;
  debug?: boolean;
};

export type SubmissionValidation =
  | { valid: true; submission: VenueFeedbackSubmission }
  | { valid: false; error: string };

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Validates the JSON body posted by the venue correction form. The shape of
 * the payload matches what the Cloudflare Worker it replaces accepted:
 * { venue, room, floor, latlng: [lat, lng], reporterEmail?, debug? }.
 */
export function validateSubmission(body: unknown): SubmissionValidation {
  if (typeof body !== 'object' || body === null) {
    return { valid: false, error: 'Request body must be a JSON object' };
  }
  const { venue, room, floor, latlng, reporterEmail, debug } = body as Record<string, unknown>;

  if (typeof venue !== 'string' || !VENUE_CODE_RE.test(venue)) {
    return { valid: false, error: 'venue must be a venue code of up to 40 characters' };
  }
  if (FORBIDDEN_VENUE_CODES.has(venue)) {
    return { valid: false, error: 'venue is not a valid venue code' };
  }

  if (typeof room !== 'string') {
    return { valid: false, error: 'room must be a string' };
  }
  if (hasControlChars(room)) {
    return { valid: false, error: 'room must not contain control characters' };
  }
  if (room.trim() === '' || room.trim().length > 120) {
    return { valid: false, error: 'room must be between 1 and 120 characters' };
  }

  if (!isFiniteNumber(floor) || !Number.isInteger(floor) || floor < -10 || floor > 50) {
    return { valid: false, error: 'floor must be an integer between -10 and 50' };
  }

  if (
    !Array.isArray(latlng) ||
    latlng.length !== 2 ||
    !isFiniteNumber(latlng[0]) ||
    !isFiniteNumber(latlng[1])
  ) {
    return { valid: false, error: 'latlng must be a [latitude, longitude] pair' };
  }
  const [latitude, longitude] = latlng;
  if (
    latitude < SINGAPORE_BOUNDS.minLat ||
    latitude > SINGAPORE_BOUNDS.maxLat ||
    longitude < SINGAPORE_BOUNDS.minLng ||
    longitude > SINGAPORE_BOUNDS.maxLng
  ) {
    return { valid: false, error: 'latlng is outside Singapore' };
  }

  let email: string | undefined;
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
      roomName: room.trim(),
      floor,
      latitude,
      longitude,
      reporterEmail: email,
      debug,
    },
  };
}

const osmLink = (latitude: number, longitude: number) =>
  `https://www.openstreetmap.org/?mlat=${latitude}&mlon=${longitude}#map=19/${latitude}/${longitude}`;

/**
 * Returns a quality-control note comparing the proposed pin against the
 * centroid of the venue's building (see #4551), or null when the building is
 * unknown or the pin is neither suspiciously far nor plausibly close.
 */
export function buildQcNote(venue: string, latitude: number, longitude: number): string | null {
  const building = getBuildingLocation(venue);
  const prefix = getBuildingPrefix(venue);
  if (!building || prefix === null) {
    return null;
  }

  const distance = haversineMeters({ latitude, longitude }, building);
  const rounded = Math.round(distance / 10) * 10;

  if (distance > QC_WARN_DISTANCE_M) {
    return [
      '**Quality check:** ',
      `⚠️ The proposed location is about ${rounded} m from the centroid of building ${prefix}, `,
      `which may indicate an incorrect pin. Expected location: ${osmLink(building.latitude, building.longitude)}`,
    ].join('');
  }

  if (distance <= QC_CONFIRM_DISTANCE_M) {
    return `**Quality check:** The proposed location is about ${rounded} m from the centroid of building ${prefix}.`;
  }

  return null;
}

const codeBlock = (text: string, lang = '') => '```' + lang + '\n' + text + '\n```';

/**
 * Builds the issue body, mirroring the format produced by the Cloudflare
 * Worker it replaces. The "Update proposed" code block must remain the last
 * code block, because website/scripts/apply-venue-updates.js parses it.
 */
export function buildIssueBody(
  submission: VenueFeedbackSubmission,
  currentVenue: VenueLocation | undefined,
  qcNote: string | null,
): string {
  const paragraphs: string[] = [];

  if (submission.reporterEmail) {
    paragraphs.push(`Reporter: ${submission.reporterEmail}`);
  }

  paragraphs.push(
    [
      `- Room Name: ${submission.roomName}`,
      `- Floor: ${submission.floor}`,
      `- Location: [${submission.latitude}, ${submission.longitude}](${osmLink(submission.latitude, submission.longitude)})`,
    ].join('\n'),
  );

  if (qcNote) {
    paragraphs.push(qcNote);
  }

  if (currentVenue) {
    paragraphs.push('**Current version:**');
    paragraphs.push(codeBlock(JSON.stringify(currentVenue, null, 2), 'json'));
  } else {
    paragraphs.push('**Venue does not exist in current version**');
  }

  const proposed = {
    roomName: submission.roomName,
    floor: submission.floor,
    location: { x: submission.longitude, y: submission.latitude },
  };
  paragraphs.push('**Update proposed:**');
  paragraphs.push(codeBlock(`"${submission.venue}": ${JSON.stringify(proposed, null, 2)}`, 'json'));

  return paragraphs.join('\n\n');
}

function hasOwn(object: object, key: string): boolean {
  // Object.hasOwn is ES2022; api/tsconfig.json targets ES2020.
  return Object.prototype.hasOwnProperty.call(object, key);
}

/**
 * Returns the venue code as it appears in venues.json, or the submitted code
 * when the venue is unknown. Prevents case-variant submissions (eg.
 * "y-pgrm2") from creating duplicate venue keys when the issue is applied.
 */
function canonicalVenueCode(venue: string): string {
  if (hasOwn(venues, venue)) {
    return venue;
  }
  const lower = venue.toLowerCase();
  for (const key of Object.keys(venues)) {
    if (key.toLowerCase() === lower) {
      return key;
    }
  }
  return venue;
}

function getCurrentVenue(venue: string): VenueLocation | undefined {
  // Only trust own properties: codes like "constructor" would otherwise
  // resolve to inherited Object members.
  return hasOwn(venues, venue) ? (venues as VenueLocationMap)[venue] : undefined;
}

const logError = (obj: Record<string, unknown>, message: string) => console.error(obj, message);

function githubHeaders(): Record<string, string> {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${process.env.GITHUB_API_TOKEN}`,
    'Content-Type': 'application/json',
    'User-Agent': 'nusmods-venue-feedback',
  };
}

async function githubFetch(url: string, init: RequestInit): Promise<Response> {
  if (!process.env.GITHUB_API_TOKEN) {
    throw new Error('GITHUB_API_TOKEN is not set');
  }
  return fetch(url, init);
}

async function githubErrorMessage(response: Response): Promise<string> {
  // GitHub's response body contains the actual reason (eg. insufficient
  // token scopes), which makes deployment misconfigurations visible in logs.
  const body = await response.text().catch(() => '');
  const detail = body ? `: ${body.slice(0, 200)}` : '';
  return `GitHub API responded with status ${response.status}${detail}`;
}

async function postToGitHub(path: string, payload: object): Promise<void> {
  const response = await githubFetch(`https://api.github.com/repos/${GITHUB_REPO}${path}`, {
    method: 'POST',
    headers: githubHeaders(),
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    throw new Error(await githubErrorMessage(response));
  }
}

const issueTitle = (venue: string) => `Venue data update for ${venue}`;

/**
 * Finds the number of an already-open venue data issue for this venue, so
 * that repeat submissions comment on it instead of opening a duplicate
 * issue. Returns null when there is no open issue for the venue.
 *
 * The issues list endpoint also returns pull requests, which is harmless
 * here: PRs never carry this exact title.
 */
export async function findOpenIssueForVenue(venue: string): Promise<number | null> {
  const title = issueTitle(venue).toLowerCase();

  for (let page = 1; page <= MAX_ISSUE_PAGES; page++) {
    const response = await githubFetch(
      `https://api.github.com/repos/${GITHUB_REPO}/issues` +
        `?labels=${encodeURIComponent(ISSUE_LABEL)}&state=open&per_page=100&page=${page}`,
      { headers: githubHeaders() },
    );

    if (!response.ok) {
      throw new Error(await githubErrorMessage(response));
    }

    const issues = (await response.json()) as Array<{ number: number; title: string }>;
    const match = issues.find((issue) => issue.title.toLowerCase() === title);
    if (match) {
      return match.number;
    }
    if (issues.length < 100) {
      return null;
    }
  }

  return null;
}

async function createIssue(venue: string, body: string): Promise<void> {
  await postToGitHub('/issues', { title: issueTitle(venue), body, labels: [ISSUE_LABEL] });
}

async function commentOnIssue(issueNumber: number, body: string): Promise<void> {
  await postToGitHub(`/issues/${issueNumber}/comments`, { body });
}

export const handleVenueFeedback: Handler = async (req, res) => {
  const validation = validateSubmission(req.body);
  if (!validation.valid) {
    res.status(400).json({ message: validation.error });
    return;
  }
  const { submission } = validation;

  // Use the canonical code so case variants don't create duplicate venue
  // keys when applied, or miss the existing issue for deduplication.
  const venue = canonicalVenueCode(submission.venue);
  const currentVenue = getCurrentVenue(venue);
  const body = buildIssueBody(
    { ...submission, venue },
    currentVenue,
    buildQcNote(venue, submission.latitude, submission.longitude),
  );

  if (submission.debug) {
    res.status(202).json({ message: 'Debug mode: issue was not created' });
    return;
  }

  try {
    let existingIssue: number | null = null;
    try {
      existingIssue = await findOpenIssueForVenue(venue);
    } catch (err) {
      // Deduplication is best-effort: when the lookup fails, still record
      // the submission rather than losing it.
      logError({ err }, 'Failed to look up existing venue issues');
    }

    if (existingIssue !== null) {
      await commentOnIssue(existingIssue, body);
      res.status(202).json({ message: 'Added your update to an existing request for this venue.' });
      return;
    }

    await createIssue(venue, body);
  } catch (err) {
    logError({ err }, 'Failed to record venue feedback');
    res.status(502).json({ message: 'Failed to record venue feedback' });
    return;
  }

  res.status(202).json({ message: 'Thank you for helping us improve NUSMods!' });
};

import type { VercelRequest, VercelResponse } from '@vercel/node';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  buildIssueBody,
  buildQcNote,
  handleVenueFeedback,
  validateSubmission,
  type VenueFeedbackSubmission,
} from './venue-feedback';

// A venue that exists in venues.json. COM1's centroid is 1.294826, 103.773973.
const VENUE = 'COM1-B108';
const COM1_CENTER: [number, number] = [1.294826, 103.773973];
// ~215 m from COM1: within the same area but outside the confirm radius.
const NEARBY: [number, number] = [1.296611, 103.773226];
// ~350 m north of COM1's centroid: between the confirm and warn thresholds.
const NEUTRAL_FAR: [number, number] = [1.294826 + 0.003148, 103.773973];
// ~450 m north of COM1's centroid: just past the warn threshold.
const WARN_BOUNDARY: [number, number] = [1.294826 + 0.004047, 103.773973];
// ~700 m from COM1, near the Science buildings: far enough to be suspicious.
const FAR: [number, number] = [1.296761, 103.780477];

function validBody(overrides: Record<string, unknown> = {}) {
  return {
    venue: VENUE,
    room: 'Seminar Room 1',
    floor: 2,
    latlng: COM1_CENTER,
    ...overrides,
  };
}

describe('validateSubmission', () => {
  it('accepts a valid submission', () => {
    const result = validateSubmission(validBody());
    expect(result.valid).toBe(true);
    if (!result.valid) return;
    expect(result.submission).toEqual({
      venue: VENUE,
      roomName: 'Seminar Room 1',
      floor: 2,
      latitude: COM1_CENTER[0],
      longitude: COM1_CENTER[1],
      reporterEmail: undefined,
      debug: undefined,
    });
  });

  it('rejects a non-object body', () => {
    expect(validateSubmission(null).valid).toBe(false);
    expect(validateSubmission('string').valid).toBe(false);
    expect(validateSubmission(undefined).valid).toBe(false);
  });

  it('rejects venue codes that collide with prototype keys', () => {
    for (const venue of ['__proto__', 'constructor', 'prototype']) {
      const result = validateSubmission(validBody({ venue }));
      expect(result.valid, `venue ${venue} should be rejected`).toBe(false);
    }
  });

  it('rejects invalid venue codes', () => {
    for (const venue of ['', 'COM 1', 'a'.repeat(41), '```', 'COM1"\n', 42, null]) {
      const result = validateSubmission(validBody({ venue }));
      expect(result.valid, `venue ${JSON.stringify(venue)} should be rejected`).toBe(false);
    }
    expect(validateSubmission(validBody({ venue: 'E-Hybrid_B' })).valid).toBe(true);
    expect(validateSubmission(validBody({ venue: 'CQT/S15' })).valid).toBe(true);
  });

  it('rejects invalid room names', () => {
    for (const room of ['', '   ', 'a'.repeat(121), 'Room\nName', 42, undefined]) {
      const result = validateSubmission(validBody({ room }));
      expect(result.valid, `room ${JSON.stringify(room)} should be rejected`).toBe(false);
    }
  });

  it('trims the room name', () => {
    const result = validateSubmission(validBody({ room: '  Seminar Room 1  ' }));
    expect(result.valid).toBe(true);
    if (result.valid) expect(result.submission.roomName).toBe('Seminar Room 1');
  });

  it('rejects invalid floors', () => {
    for (const floor of [null, '2', NaN, Infinity, 2.5, -11, 51]) {
      const result = validateSubmission(validBody({ floor }));
      expect(result.valid, `floor ${String(floor)} should be rejected`).toBe(false);
    }
    expect(validateSubmission(validBody({ floor: -1 })).valid).toBe(true);
    expect(validateSubmission(validBody({ floor: 0 })).valid).toBe(true);
  });

  it('rejects invalid latlng', () => {
    for (const latlng of [
      null,
      'string',
      [1.3],
      [1.3, 103.7, 1],
      ['1.3', 103.7],
      [null, 103.7],
      // Outside Singapore
      [0, 0],
      [1.0, 103.7],
      [1.6, 103.7],
      [1.3, 103.4],
      [1.3, 104.2],
    ]) {
      const result = validateSubmission(validBody({ latlng }));
      expect(result.valid, `latlng ${JSON.stringify(latlng)} should be rejected`).toBe(false);
    }
  });

  it('handles reporter email optionality and validation', () => {
    for (const reporterEmail of [undefined, null, '']) {
      const result = validateSubmission(validBody({ reporterEmail }));
      expect(result.valid).toBe(true);
      if (result.valid) expect(result.submission.reporterEmail).toBeUndefined();
    }

    expect(validateSubmission(validBody({ reporterEmail: 'student@nus.edu.sg' })).valid).toBe(true);

    for (const reporterEmail of [
      'not-an-email',
      '@nus.edu.sg',
      'a b@c.com',
      'a'.repeat(250) + '@x.com',
    ]) {
      const result = validateSubmission(validBody({ reporterEmail }));
      expect(result.valid, `email ${reporterEmail} should be rejected`).toBe(false);
    }
  });

  it('rejects a non-boolean debug flag', () => {
    expect(validateSubmission(validBody({ debug: 'true' })).valid).toBe(false);
    expect(validateSubmission(validBody({ debug: true })).valid).toBe(true);
  });
});

describe('buildQcNote', () => {
  it('returns null for unknown buildings', () => {
    expect(buildQcNote('ZZZZ-01-01', ...COM1_CENTER)).toBeNull();
    expect(buildQcNote('LT17', ...COM1_CENTER)).toBeNull();
  });

  it('confirms pins close to the building centroid', () => {
    const note = buildQcNote(VENUE, ...COM1_CENTER);
    expect(note).toContain('Quality check');
    expect(note).toContain('COM1');
    expect(note).not.toContain('⚠️');
  });

  it('flags pins far from the building centroid', () => {
    const note = buildQcNote(VENUE, ...FAR);
    expect(note).toContain('⚠️');
    expect(note).toContain('COM1');
    // Distance should be included and be over the warning threshold
    expect(note).toMatch(/[4-9]\d\d m|\d{4,} m/);
  });

  it('returns null for pins in the neutral zone', () => {
    expect(buildQcNote(VENUE, ...NEARBY)).toBeNull();
  });

  it('stays neutral between the confirm and warn thresholds', () => {
    // ~350 m: too far to confirm (≤150 m), too close to warn (>400 m).
    expect(buildQcNote(VENUE, ...NEUTRAL_FAR)).toBeNull();
  });

  it('warns just past the warn threshold', () => {
    // ~450 m from the centroid.
    const note = buildQcNote(VENUE, ...WARN_BOUNDARY);
    expect(note).toContain('⚠️');
  });
});

describe('buildIssueBody', () => {
  const submission: VenueFeedbackSubmission = {
    venue: VENUE,
    roomName: 'Seminar Room 1',
    floor: 2,
    latitude: COM1_CENTER[0],
    longitude: COM1_CENTER[1],
    reporterEmail: 'student@nus.edu.sg',
  };

  it('includes the reporter, the data list and the proposed update', () => {
    const body = buildIssueBody(submission, undefined, null);
    expect(body).toContain('Reporter: student@nus.edu.sg');
    expect(body).toContain('- Room Name: Seminar Room 1');
    expect(body).toContain('- Floor: 2');
    expect(body).toContain('openstreetmap.org');
    expect(body).toContain('**Venue does not exist in current version**');
    expect(body).toContain('**Update proposed:**');
  });

  it('includes the current version when the venue exists', () => {
    const current = { roomName: 'Old Room', floor: 1 };
    const body = buildIssueBody(submission, current, null);
    expect(body).toContain('**Current version:**');
    expect(body).toContain('"roomName": "Old Room"');
  });

  it('omits the reporter line when no email was given', () => {
    const body = buildIssueBody({ ...submission, reporterEmail: undefined }, undefined, null);
    expect(body).not.toContain('Reporter:');
  });

  it('places the quality check note before the proposed update', () => {
    const note = buildQcNote(VENUE, ...FAR)!;
    const body = buildIssueBody(submission, undefined, note);
    expect(body).toContain(note);
    expect(body.indexOf(note)).toBeLessThan(body.indexOf('**Update proposed:**'));
  });

  it('ends with a proposed code block that apply-venue-updates.js can parse', () => {
    // Pin the invariant for every combination of QC note and current version:
    // the proposed block must always be the last code block.
    const qcNotes: (string | null)[] = [
      null,
      '**Quality check:** ⚠️ The proposed location is about 760 m from the centroid of building COM1, which may indicate an incorrect pin.',
    ];
    const currentVersions: ({ roomName: string; floor: number } | undefined)[] = [
      undefined,
      { roomName: 'Old Room', floor: 1 },
    ];

    for (const qcNote of qcNotes) {
      for (const currentVenue of currentVersions) {
        const body = buildIssueBody(submission, currentVenue, qcNote);

        // Mirrors getCodeBlock + JSON.parse in website/scripts/apply-venue-updates.js
        const blocks: string[] = [];
        let current = '';
        let inBlock = false;
        for (const line of body.trim().split('\n')) {
          if (line.startsWith('```')) {
            if (inBlock) {
              blocks.push(current.trim());
              current = '';
            }
            inBlock = !inBlock;
            continue;
          }
          if (inBlock) current += `${line}\n`;
        }

        const parsed = JSON.parse(`{${blocks[blocks.length - 1]}}`);
        expect(parsed[VENUE]).toEqual({
          roomName: 'Seminar Room 1',
          floor: 2,
          location: { x: COM1_CENTER[1], y: COM1_CENTER[0] },
        });
      }
    }
  });
});

function createMockRes() {
  const res = {
    statusCode: 0,
    body: undefined as unknown,
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(body: unknown) {
      res.body = body;
      return res;
    },
  };
  return res;
}

async function callHandler(body: unknown) {
  const res = createMockRes();
  await handleVenueFeedback({ body } as unknown as VercelRequest, res as unknown as VercelResponse);
  return res;
}

// The handler reads `ok`, `status` and the error body from the response.
const githubResponse = (ok: boolean, status: number) =>
  ({ ok, status, text: async () => (ok ? '' : 'mock error body') }) as Response;

type GithubIssue = { number: number; title: string };

type FetchCall = { url: string; init?: RequestInit };

/**
 * A fetch mock that mimics the GitHub API: GETs list open venue-data issues
 * (one entry per page in `pages`); POSTs to /issues and
 * /issues/:number/comments are recorded as writes answering `writeStatus`.
 */
function createGithubFetchMock(
  options: {
    pages?: GithubIssue[][];
    listFails?: boolean;
    writeStatus?: number;
  } = {},
) {
  const calls: FetchCall[] = [];
  const mock = vi.fn(async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });

    if (!init.method || init.method === 'GET') {
      if (options.listFails) {
        return { ok: false, status: 500 } as Response;
      }
      const page = Number(new URL(url).searchParams.get('page') ?? '1');
      const issues = options.pages?.[page - 1] ?? [];
      return { ok: true, status: 200, json: async () => issues } as Response;
    }

    const status = options.writeStatus ?? 201;
    return githubResponse(status < 400, status);
  });
  return { mock, calls };
}

const writesTo = (calls: FetchCall[], pathSuffix: string) =>
  calls.filter(({ url, init }) => init?.method === 'POST' && url.endsWith(pathSuffix));

const issueFor = (venue: string, number: number): GithubIssue => ({
  number,
  title: `Venue data update for ${venue}`,
});

describe('handleVenueFeedback', () => {
  beforeEach(() => {
    process.env.GITHUB_API_TOKEN = 'test-token';
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete process.env.GITHUB_API_TOKEN;
  });

  it('creates a labelled issue when no open issue exists for the venue', async () => {
    const { mock, calls } = createGithubFetchMock({
      pages: [[issueFor('LT17', 1)]], // an open issue, but for a different venue
    });
    vi.stubGlobal('fetch', mock);

    const res = await callHandler(validBody());

    expect(res.statusCode).toBe(202);
    const created = writesTo(calls, '/nusmods/issues');
    expect(created).toHaveLength(1);

    const payload = JSON.parse(created[0].init?.body as string);
    expect(payload.title).toBe(`Venue data update for ${VENUE}`);
    expect(payload.labels).toEqual(['venue data']);
    expect(payload.body).toContain('**Update proposed:**');
    expect(payload.body).toContain('Seminar Room 1');
  });

  it('treats prototype-chain venue codes as unknown venues', async () => {
    const { mock, calls } = createGithubFetchMock({ pages: [[]] });
    vi.stubGlobal('fetch', mock);

    // "toString" resolves on Object.prototype but must be treated as unknown.
    const res = await callHandler(validBody({ venue: 'toString' }));

    expect(res.statusCode).toBe(202);
    const created = writesTo(calls, '/nusmods/issues');
    const payload = JSON.parse(created[0].init?.body as string);
    expect(payload.body).toContain('**Venue does not exist in current version**');
    expect(payload.body).not.toContain('**Current version:**');
  });

  it('canonicalizes case-variant venue codes', async () => {
    const { mock, calls } = createGithubFetchMock({ pages: [[]] });
    vi.stubGlobal('fetch', mock);

    const res = await callHandler(validBody({ venue: 'com1-b108' }));

    expect(res.statusCode).toBe(202);
    const created = writesTo(calls, '/nusmods/issues');
    const payload = JSON.parse(created[0].init?.body as string);
    expect(payload.title).toBe('Venue data update for COM1-B108');
    expect(payload.body).toContain('"COM1-B108"');
    expect(payload.body).toContain('**Current version:**');
  });

  it('comments on an existing open issue instead of creating one', async () => {
    const { mock, calls } = createGithubFetchMock({
      pages: [[issueFor(VENUE, 4615)]],
    });
    vi.stubGlobal('fetch', mock);

    const res = await callHandler(validBody());

    expect(res.statusCode).toBe(202);
    expect(writesTo(calls, '/issues')).toHaveLength(0);

    const commented = writesTo(calls, '/issues/4615/comments');
    expect(commented).toHaveLength(1);
    const payload = JSON.parse(commented[0].init?.body as string);
    expect(payload.body).toContain('**Update proposed:**');
  });

  it('matches existing issues case-insensitively', async () => {
    const { mock, calls } = createGithubFetchMock({
      pages: [[{ number: 4615, title: `venue data update for ${VENUE.toLowerCase()}` }]],
    });
    vi.stubGlobal('fetch', mock);

    await callHandler(validBody());

    expect(writesTo(calls, '/issues/4615/comments')).toHaveLength(1);
  });

  it('falls back to creating an issue when the lookup fails', async () => {
    const { mock, calls } = createGithubFetchMock({ listFails: true });
    vi.stubGlobal('fetch', mock);
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const res = await callHandler(validBody());

    expect(res.statusCode).toBe(202);
    expect(writesTo(calls, '/nusmods/issues')).toHaveLength(1);
  });

  it('paginates through open issues to find a match', async () => {
    const filler: GithubIssue[] = Array.from({ length: 100 }, (_, i) => ({
      number: i,
      title: `Venue data update for OTHER-${i}`,
    }));
    const { mock, calls } = createGithubFetchMock({ pages: [filler, [issueFor(VENUE, 7)]] });
    vi.stubGlobal('fetch', mock);

    await callHandler(validBody());

    const listCalls = calls.filter(({ init }) => !init?.method || init.method === 'GET');
    expect(listCalls).toHaveLength(2);
    expect(listCalls[1].url).toContain('page=2');
    expect(writesTo(calls, '/issues/7/comments')).toHaveLength(1);
  });

  it('stops paginating at the page cap and creates an issue', async () => {
    const filler: GithubIssue[] = Array.from({ length: 100 }, (_, i) => ({
      number: i,
      title: `Venue data update for OTHER-${i}`,
    }));
    const { mock, calls } = createGithubFetchMock({
      pages: [filler, filler, filler, filler, filler],
    });
    vi.stubGlobal('fetch', mock);

    const res = await callHandler(validBody());

    expect(res.statusCode).toBe(202);
    expect(calls).toHaveLength(6); // 5 list pages + 1 issue creation
    expect(writesTo(calls, '/nusmods/issues')).toHaveLength(1);
  });

  it('does not call GitHub when debug is set', async () => {
    const { mock, calls } = createGithubFetchMock();
    vi.stubGlobal('fetch', mock);

    const res = await callHandler(validBody({ debug: true }));

    expect(res.statusCode).toBe(202);
    expect(calls).toHaveLength(0);
  });

  it('responds with 400 for invalid submissions', async () => {
    const { mock, calls } = createGithubFetchMock();
    vi.stubGlobal('fetch', mock);

    const res = await callHandler(validBody({ latlng: [0, 0] }));

    expect(res.statusCode).toBe(400);
    expect((res.body as { message: string }).message).toBeTruthy();
    expect(calls).toHaveLength(0);
  });

  it('responds with 502 when GITHUB_API_TOKEN is not set', async () => {
    delete process.env.GITHUB_API_TOKEN;
    const { mock, calls } = createGithubFetchMock();
    vi.stubGlobal('fetch', mock);
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const res = await callHandler(validBody());

    expect(res.statusCode).toBe(502);
    expect(calls).toHaveLength(0);
  });

  it('responds with 502 when creating the issue fails', async () => {
    vi.stubGlobal('fetch', createGithubFetchMock({ writeStatus: 500 }).mock);
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const res = await callHandler(validBody());

    expect(res.statusCode).toBe(502);
  });

  it('responds with 502 when commenting on an existing issue fails', async () => {
    vi.stubGlobal(
      'fetch',
      createGithubFetchMock({ pages: [[issueFor(VENUE, 4615)]], writeStatus: 500 }).mock,
    );
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const res = await callHandler(validBody());

    expect(res.statusCode).toBe(502);
  });

  it('responds with 502 when the GitHub request throws', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const res = await callHandler(validBody());

    expect(res.statusCode).toBe(502);
  });
});

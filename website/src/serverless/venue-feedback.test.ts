import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  clearProposalCache,
  getVenueProposals,
  postVenueFeedback,
  proposalCommentBody,
} from './venue-feedback';
import {
  parseProposalComment,
  resolutionDigest,
  withResolvedLedgerEntry,
} from '../utils/venue-batch';

const PROPOSAL_MARKER = '<!-- venue-proposal v1 -->';

type Call = { url: string; method: string; body?: string };

function createFetchMock(
  options: {
    activePrs?: { number: number; pull_request: unknown; body?: unknown }[];
    /** Open legacy `venue data` issues, in body-or-comment proposal form. */
    legacyIssues?: {
      number: number;
      body?: unknown;
      comments?: { body: unknown; html_url?: string; user?: { login?: string } }[];
    }[];
    /** Batch PRs visible with state=all (GET scans closed/merged ones too). */
    allActivePrs?: { number: number; pull_request: unknown }[];
    queueIssues?: { number: number; body?: unknown }[];
    /** Queue issues visible with state=all (GET scans closed ones too). */
    allQueueIssues?: { number: number; body?: unknown }[];
    comments?: Record<
      number,
      {
        body: string;
        id?: number;
        user?: { login?: string };
        author_association?: string;
        html_url?: string;
      }[]
    >;
    createdIssueNumber?: number;
  } = {},
) {
  const calls: Call[] = [];
  const json = (data: unknown, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  });

  const mock = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ url: String(url), method, body: init?.body as string | undefined });

    if (method === 'GET') {
      if (url.includes('labels=venue-batch-active')) {
        // POST reads state=open; the GET scan reads state=all — a mock that
        // ignored the state would not catch a scope regression.
        if (url.includes('state=all')) {
          return json(options.allActivePrs ?? options.activePrs ?? []);
        }
        return json(options.activePrs ?? []);
      }
      if (url.includes('labels=venue-batch-queue')) {
        // GET proposal scans read ALL queue states — a closed queue must not
        // hide pending submissions — while the POST target lookup reads
        // state=open. A mock that ignored the state would not catch a scope
        // regression (same rule as the batch-PR lookup above).
        if (url.includes('state=all')) {
          return json(options.allQueueIssues ?? options.queueIssues ?? []);
        }
        return json(options.queueIssues ?? []);
      }
      if (url.includes('labels=venue%20data')) {
        return json(options.legacyIssues ?? []);
      }
      const match = url.match(/issues\/(\d+)\/comments/);
      if (match) {
        const legacy = options.legacyIssues?.find((issue) => issue.number === Number(match[1]));
        return json(options.comments?.[Number(match[1])] ?? legacy?.comments ?? []);
      }
      return json([]);
    }

    if (url.endsWith('/issues')) {
      return json({ number: options.createdIssueNumber ?? 77 }, 201);
    }
    return json({ id: 1 }, 201);
  });

  return { mock, calls };
}

const validBody = {
  venue: 'COM1-B108',
  room: 'Lab 2',
  floor: 3,
  latlng: [1.2948, 103.774],
};

function mockRes() {
  const res = {
    statusCode: 200,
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

describe('proposalCommentBody', () => {
  it('carries the marker and a self-contained object', () => {
    const body = proposalCommentBody({
      venue: 'COM1-B108',
      roomName: 'Lab 2',
      floor: 3,
      latitude: 1.2948,
      longitude: 103.774,
    });
    expect(body.startsWith(PROPOSAL_MARKER)).toBe(true);
    expect(body).toContain('"COM1-B108"');
    expect(body).toContain('"x": 103.774');
    expect(body).toContain('openstreetmap.org');
  });

  it('omits location for partial (pin-less) submissions', () => {
    const body = proposalCommentBody({ venue: 'COM1-B108', roomName: 'Lab 2', floor: 3 });
    expect(body).not.toContain('openstreetmap.org');
    expect(body).not.toContain('"location"');
    expect(body).toContain('"floor": 3');
  });

  it('round-trips a marker-shaped room name through the batch parser', () => {
    // An accepted submission whose room name contains the resolution marker
    // must still parse as a proposal: the marker is only resolution metadata
    // on a standalone line outside the fenced JSON.
    const roomName = 'Lab <!-- venue-proposal-resolved -->';
    const body = proposalCommentBody({ venue: 'COM1-B108', roomName, floor: 3 });
    const parsed = parseProposalComment({ body, user: { login: 'x' } });
    expect(parsed?.venue).toBe('COM1-B108');
    expect(parsed?.patch).toEqual({ roomName, floor: 3 });
  });
});

describe('postVenueFeedback', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    clearProposalCache();
  });

  it('records the proposal on the active batch PR', async () => {
    const { mock, calls } = createFetchMock({
      activePrs: [{ number: 55, pull_request: {} }],
    });
    vi.stubGlobal('fetch', mock);
    vi.stubEnv('GITHUB_API_TOKEN', 'test-token');

    const res = mockRes();
    await postVenueFeedback({ body: validBody } as never, res as never);

    expect(res.statusCode).toBe(202);
    const commentPost = calls.find(
      (call) => call.method === 'POST' && call.url.includes('/issues/55/comments'),
    );
    expect(commentPost).toBeDefined();
    expect(commentPost?.body).toContain(PROPOSAL_MARKER);
    expect(res.body).toMatchObject({ queued: false });
  });

  it('routes late submissions to the queue once the batch is published', async () => {
    const { mock, calls } = createFetchMock({
      activePrs: [
        { number: 55, pull_request: {}, body: '## Venue batch review index\n\nProposals...' },
      ],
      queueIssues: [{ number: 42 }],
    });
    vi.stubGlobal('fetch', mock);
    vi.stubEnv('GITHUB_API_TOKEN', 'test-token');

    const res = mockRes();
    await postVenueFeedback({ body: validBody } as never, res as never);

    expect(res.statusCode).toBe(202);
    expect(res.body).toMatchObject({ queued: true });
    expect((res.body as { message: string }).message).toContain('already published');
    expect(
      calls.find((call) => call.method === 'POST' && call.url.includes('/issues/42/comments')),
    ).toBeDefined();
    expect(
      calls.find((call) => call.method === 'POST' && call.url.includes('/issues/55/comments')),
    ).toBeUndefined();
  });

  it('records on the active PR while its batch is unbuilt', async () => {
    const { mock, calls } = createFetchMock({
      activePrs: [{ number: 55, pull_request: {}, body: 'venue batch under construction' }],
    });
    vi.stubGlobal('fetch', mock);
    vi.stubEnv('GITHUB_API_TOKEN', 'test-token');

    const res = mockRes();
    await postVenueFeedback({ body: validBody } as never, res as never);

    expect(res.statusCode).toBe(202);
    expect(res.body).toMatchObject({ queued: false });
    expect(
      calls.find((call) => call.method === 'POST' && call.url.includes('/issues/55/comments')),
    ).toBeDefined();
  });

  it('queues on the tracking issue when no batch PR is open', async () => {
    const { mock, calls } = createFetchMock({ createdIssueNumber: 77 });
    vi.stubGlobal('fetch', mock);
    vi.stubEnv('GITHUB_API_TOKEN', 'test-token');

    const res = mockRes();
    await postVenueFeedback({ body: validBody } as never, res as never);

    expect(res.statusCode).toBe(202);
    expect(res.body).toMatchObject({ queued: true });
    const created = calls.find((call) => call.method === 'POST' && call.url.endsWith('/issues'));
    expect(created).toBeDefined();
    const commentPost = calls.find(
      (call) => call.method === 'POST' && call.url.includes('/issues/77/comments'),
    );
    expect(commentPost).toBeDefined();
  });

  it('reuses an existing queue issue', async () => {
    const { mock, calls } = createFetchMock({
      queueIssues: [{ number: 42 }],
    });
    vi.stubGlobal('fetch', mock);
    vi.stubEnv('GITHUB_API_TOKEN', 'test-token');

    const res = mockRes();
    await postVenueFeedback({ body: validBody } as never, res as never);

    expect(res.statusCode).toBe(202);
    const created = calls.find((call) => call.method === 'POST' && call.url.endsWith('/issues'));
    expect(created).toBeUndefined();
    expect(calls.find((call) => call.url.includes('/issues/42/comments'))).toBeDefined();
  });

  it('posts to the oldest queue issue when a creation race left several', async () => {
    const { mock, calls } = createFetchMock({
      // GitHub lists newest-first; the mock hands them back unsorted.
      queueIssues: [{ number: 43 }, { number: 42 }, { number: 45 }],
    });
    vi.stubGlobal('fetch', mock);
    vi.stubEnv('GITHUB_API_TOKEN', 'test-token');

    const res = mockRes();
    await postVenueFeedback({ body: validBody } as never, res as never);

    expect(res.statusCode).toBe(202);
    expect(
      calls.find((call) => call.method === 'POST' && call.url.includes('/issues/42/comments')),
    ).toBeDefined();
    expect(
      calls.find((call) => call.method === 'POST' && call.url.includes('/issues/43/comments')),
    ).toBeUndefined();
  });

  it('rejects invalid payloads without touching GitHub', async () => {
    const { mock, calls } = createFetchMock();
    vi.stubGlobal('fetch', mock);
    vi.stubEnv('GITHUB_API_TOKEN', 'test-token');

    const res = mockRes();
    await postVenueFeedback({ body: { ...validBody, latlng: [0, 0] } } as never, res as never);

    expect(res.statusCode).toBe(400);
    expect(calls).toHaveLength(0);
  });
});

describe('getVenueProposals', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    clearProposalCache();
  });

  it('lists open proposals for the requested venue', async () => {
    const proposalBody = (patch: object) =>
      `${PROPOSAL_MARKER}\n\n\`\`\`json\n${JSON.stringify({ 'COM1-B108': patch })}\n\`\`\`\n`;
    const { mock, calls } = createFetchMock({
      activePrs: [{ number: 55, pull_request: {} }],
      comments: {
        55: [
          {
            body: proposalBody({ floor: 3 }),
            user: { login: 'alice' },
            author_association: 'MEMBER',
            html_url: 'https://github.com/nusmodifications/nusmods/pull/55#issuecomment-1',
          },
          // Already reflected in venues.json (COM1-B108 floor is -1): not a
          // pending proposal, must not be listed.
          { body: proposalBody({ floor: -1 }), user: { login: 'stale' } },
          { body: 'unrelated chat', user: { login: 'bob' } },
        ],
      },
    });
    vi.stubGlobal('fetch', mock);
    vi.stubEnv('GITHUB_API_TOKEN', 'test-token');

    const res = mockRes();
    await getVenueProposals({ query: { venue: 'COM1-B108' } } as never, res as never);

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      proposals: [
        {
          venue: 'COM1-B108',
          patch: { floor: 3 },
          author: 'alice',
          association: 'MEMBER',
          url: 'https://github.com/nusmodifications/nusmods/pull/55#issuecomment-1',
        },
      ],
    });
    // The scan reads batch PRs in ANY state (carry-forward scope), not just
    // the open ones.
    expect(
      calls.some(
        (call) => call.url.includes('labels=venue-batch-active') && call.url.includes('state=all'),
      ),
    ).toBe(true);
  });

  it('requires a venue parameter', async () => {
    const { mock } = createFetchMock();
    vi.stubGlobal('fetch', mock);
    vi.stubEnv('GITHUB_API_TOKEN', 'test-token');

    const res = mockRes();
    await getVenueProposals({ query: {} } as never, res as never);
    expect(res.statusCode).toBe(400);
  });

  it('serves every venue from one bounded corpus scan', async () => {
    const proposalBody = `${PROPOSAL_MARKER}\n\n\`\`\`json\n${JSON.stringify({
      'COM1-B108': { floor: 3 },
    })}\n\`\`\`\n`;
    const { mock, calls } = createFetchMock({
      activePrs: [{ number: 55, pull_request: {} }],
      comments: {
        55: [{ body: proposalBody, user: { login: 'alice' }, author_association: 'MEMBER' }],
      },
    });
    vi.stubGlobal('fetch', mock);
    vi.stubEnv('GITHUB_API_TOKEN', 'test-token');

    const first = mockRes();
    await getVenueProposals({ query: { venue: 'COM1-B108' } } as never, first as never);
    // A different venue entirely: the corpus cache serves it without a new
    // GitHub scan (one scan per TTL covers every venue).
    const second = mockRes();
    await getVenueProposals({ query: { venue: 'E5-01' } } as never, second as never);

    expect(second.statusCode).toBe(200);
    // Only the first request fanned out to GitHub's label endpoints
    // (batch PRs + queue issues in any state + legacy issues).
    const labelLookups = calls.filter((call) => call.url.includes('labels='));
    expect(labelLookups).toHaveLength(3);
  });

  it('hides ledgered proposals and shows open legacy corrections', async () => {
    const marker = '<!-- venue-proposal v1 -->';
    const ledgerBody = withResolvedLedgerEntry('Queue intro.', {
      id: 90,
      digest: resolutionDigest('COM1-B108', { floor: 3 }, []),
    });
    const { mock } = createFetchMock({
      activePrs: [{ number: 55, pull_request: {} }],
      queueIssues: [{ number: 42, body: ledgerBody }],
      comments: {
        55: [
          // Ledgered (resolved): hidden.
          {
            body: `${marker}\n\n\`\`\`json\n${JSON.stringify({ 'COM1-B108': { floor: 3 } })}\n\`\`\`\n`,
            user: { login: 'old' },
            id: 90,
          },
        ],
      },
      legacyIssues: [
        {
          number: 700,
          body: `**Update proposed:**\n\n\`\`\`json\n"COM1-B108": { "floor": 4 }\n\`\`\`\n`,
        },
      ],
    });
    vi.stubGlobal('fetch', mock);
    vi.stubEnv('GITHUB_API_TOKEN', 'test-token');

    const res = mockRes();
    await getVenueProposals({ query: { venue: 'COM1-B108' } } as never, res as never);

    expect(res.statusCode).toBe(200);
    const proposals = (res.body as { proposals: { association: string | null; patch: object }[] })
      .proposals;
    // Ledgered comment hidden; legacy correction visible.
    expect(proposals).toHaveLength(1);
    expect(proposals[0].association).toBe('legacy-issue');
    expect(proposals[0].patch).toEqual({ floor: 4 });
  });

  it('shows pending proposals from CLOSED queue issues (any-state scan)', async () => {
    // Invariant 5: closing a queue must not hide pending submissions. The
    // open-queue list is EMPTY here; only a state=all scan can find the
    // proposal on the closed queue.
    const proposalBody = `${PROPOSAL_MARKER}\n\n\`\`\`json\n${JSON.stringify({
      'COM1-B108': { floor: 3 },
    })}\n\`\`\`\n`;
    const { mock } = createFetchMock({
      activePrs: [{ number: 55, pull_request: {} }],
      queueIssues: [],
      allQueueIssues: [{ number: 41, body: 'Closed queue.' }],
      comments: {
        41: [{ body: proposalBody, user: { login: 'bob' }, id: 410 }],
      },
    });
    vi.stubGlobal('fetch', mock);
    vi.stubEnv('GITHUB_API_TOKEN', 'test-token');

    const res = mockRes();
    await getVenueProposals({ query: { venue: 'COM1-B108' } } as never, res as never);

    expect(res.statusCode).toBe(200);
    const proposals = (res.body as { proposals: { author: string | null }[] }).proposals;
    expect(proposals).toHaveLength(1);
    expect(proposals[0].author).toBe('bob');
  });
});

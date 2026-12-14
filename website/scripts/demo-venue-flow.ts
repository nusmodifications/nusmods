/**
 * LOCAL END-TO-END DEMO of the venue feedback flow (#4533).
 * Real code end to end; only the GitHub network edge is mocked.
 * Run: pnpm exec tsx scripts/demo-venue-flow.ts   (then delete this file)
 */
import { createServer } from 'http';
import route from '../api/venue-feedback';
import {
  PROPOSAL_MARKER,
  parseProposalComment,
  groupProposals,
  routeCaseAmbiguous,
  computePatchedVenues,
  buildBodyIndex,
} from '../src/utils/venue-batch';
import type { ParsedProposal } from '../src/utils/venue-batch';
import type { VenueEntry } from '../src/utils/venue-patch';
import venuesJson from '../src/data/venues.json';

// ---------------------------------------------------------------------------
// Mock GitHub — the network edge only. Everything above it is production code.
// ---------------------------------------------------------------------------
type Comment = {
  id: number;
  body: string;
  user: { login: string };
  author_association: string;
  html_url: string;
};
const commentsByIssue = new Map<number, Comment[]>();
let nextCommentId = 100;

const mockFetch = (async (url: string, init: RequestInit = {}) => {
  const method = init.method ?? 'GET';
  const json = (data: unknown, status = 200) => ({
    ok: status < 400,
    status,
    json: async () => data,
  });
  await new Promise((r) => setTimeout(r, 5));

  if (method === 'GET') {
    if (url.includes('labels=venue-batch-active')) {
      return json([{ number: 501, pull_request: {} }]); // the active batch PR
    }
    if (url.includes('labels=venue-batch-queue') || url.includes('labels=venue%20data')) {
      return json([]);
    }
    const m = url.match(/issues\/(\d+)\/comments/);
    if (m) return json(commentsByIssue.get(Number(m[1])) ?? []);
    return json([]);
  }
  if (method === 'POST') {
    const m = url.match(/issues\/(\d+)\/comments/);
    if (m) {
      const { body } = JSON.parse(String(init.body)) as { body: string };
      nextCommentId += 1;
      const comment: Comment = {
        id: nextCommentId,
        body,
        user: { login: 'demo-student' },
        author_association: 'NONE',
        html_url: `https://github.com/nusmodifications/nusmods/pull/501#issuecomment-${nextCommentId}`,
      };
      const list = commentsByIssue.get(Number(m[1])) ?? [];
      list.push(comment);
      commentsByIssue.set(Number(m[1]), list);
      return json(comment, 201);
    }
    return json({ number: 900 }, 201);
  }
  return json({}, 200);
}) as unknown as typeof fetch;

const divider = (title: string) =>
  console.log(`\n${'═'.repeat(72)}\n  ${title}\n${'═'.repeat(72)}`);

async function main() {
  process.env.GITHUB_API_TOKEN = 'demo-token-not-real';
  const realFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = mockFetch;

  // The real Vercel route, served over real HTTP on localhost.
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    let chunks = '';
    req.on('data', (c) => (chunks += c));
    req.on('end', () => {
      const body = chunks ? JSON.parse(chunks) : undefined;
      const vercelRes = {
        statusCode: 200,
        status(code: number) {
          this.statusCode = code;
          return this;
        },
        json(data: unknown) {
          res.writeHead(this.statusCode, { 'content-type': 'application/json' });
          res.end(JSON.stringify(data, null, 2));
        },
      };
      route(
        {
          method: req.method,
          query: Object.fromEntries(url.searchParams),
          body,
        } as never,
        vercelRes as never,
      ).catch((err: unknown) => {
        res.writeHead(500);
        res.end(String(err));
      });
    });
  });

  await new Promise<void>((resolve) => server.listen(4599, resolve));
  console.log(
    'venue-feedback endpoint listening on http://localhost:4599 (real route, mocked GitHub)',
  );

  // -------------------------------------------------------------------------
  // PHASE 1 — a student submits a correction through the real endpoint.
  // -------------------------------------------------------------------------
  divider('PHASE 1 · POST /api/venue-feedback — student reports COM1-B108 moved to floor 3');
  const postRes = await realFetch('http://localhost:4599/', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      venue: 'COM1-B108',
      room: 'Programming Lab 3',
      floor: 3,
      latlng: [1.2948802, 103.7739949],
    }),
  });
  console.log(`HTTP ${postRes.status}`);
  console.log(await postRes.text());

  const posted = [...commentsByIssue.values()].flat();
  divider('The marked proposal comment recorded on the active batch PR (#501)');
  console.log(posted.at(-1)?.body);

  // -------------------------------------------------------------------------
  // PHASE 2 — the form's "existing proposals" list (venue in lower case on
  // purpose: canonicalisation is case-insensitive).
  // -------------------------------------------------------------------------
  divider('PHASE 2 · GET /api/venue-feedback?venue=com1-b108 — what the form shows');
  const getRes = await realFetch('http://localhost:4599/?venue=com1-b108');
  console.log(`HTTP ${getRes.status}`);
  console.log(await getRes.text());

  // -------------------------------------------------------------------------
  // PHASE 3 — the batch pipeline consumes those comments exactly as the
  // maintainer CLI does, over the REAL venues.json baseline.
  // -------------------------------------------------------------------------
  divider('PHASE 3 · batch pipeline — same comments + three more students');

  const comment = (obj: object): string =>
    `${PROPOSAL_MARKER}\n\n\`\`\`json\n${JSON.stringify(obj, null, 2)}\n\`\`\`\n`;

  const venueB = Object.keys(venuesJson)[2];
  const extraBodies = [
    // The SAME correction as the student's, fields in a different order
    // (including x/y inside location) — must NOT contest (stableKey identity).
    comment({
      'COM1-B108': {
        location: { y: 1.2948802, x: 103.7739949 },
        floor: 3,
        roomName: 'Programming Lab 3',
      },
    }),
    // Two different floors for another venue — must end up CONTESTED.
    comment({ [venueB]: { floor: 2 } }),
    comment({ [venueB]: { floor: 4 } }),
    // Unknown venue, no room name — must end up INCOMPLETE (never applied).
    comment({ 'NEW-999': { floor: 1 } }),
  ];
  for (const body of extraBodies) {
    nextCommentId += 1;
    const list = commentsByIssue.get(501) ?? [];
    list.push({
      id: nextCommentId,
      body,
      user: { login: 'someone' },
      author_association: 'NONE',
      html_url: `https://github.com/nusmodifications/nusmods/pull/501#issuecomment-${nextCommentId}`,
    });
    commentsByIssue.set(501, list);
  }

  const venues = venuesJson as Record<string, VenueEntry>;
  const parsed = (commentsByIssue.get(501) ?? [])
    .map((c) => parseProposalComment(c))
    .filter((p): p is ParsedProposal => p !== null);
  console.log(`parsed ${parsed.length} valid proposals from the PR comments`);

  const grouped = routeCaseAmbiguous(groupProposals(parsed, Object.keys(venues)), venues);
  const { venues: patched, newKeys, incomplete } = computePatchedVenues(grouped.applied, venues);
  for (const entry of incomplete) grouped.applied.delete(entry.canonical);

  console.log(
    `applied: ${grouped.applied.size} · contested: ${grouped.contested.size} · ` +
      `new keys: ${newKeys.length} · incomplete: ${incomplete.length}`,
  );
  for (const [canonical, entry] of grouped.contested) {
    console.log(`contested (NOT applied): ${canonical} — ${entry.length} distinct proposals`);
  }

  divider('The review index the maintainer sees in the batch PR body');
  console.log(buildBodyIndex(grouped, patched, { incomplete }));

  divider('The venues.json diff the batch PR would carry (applied entries only)');
  for (const [canonical] of grouped.applied) {
    const key =
      patched[canonical] !== undefined
        ? canonical
        : Object.keys(patched).find((k) => k.toLowerCase() === canonical.toLowerCase());
    if (key === undefined) continue;
    console.log(`${key}:`);
    console.log(`  before: ${JSON.stringify(venues[key])}`);
    console.log(`  after:  ${JSON.stringify(patched[key])}`);
  }

  server.close();
  process.exit(0);
}

main();
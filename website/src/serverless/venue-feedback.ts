/**
 * Venue-feedback intake endpoint (#4533 phase B2).
 *
 * POST: validates the form payload, then records the correction as a marked
 *   proposal comment on the active batch PR; when no batch PR is open the
 *   proposal is queued on the tracking issue instead of being dropped, so
 *   submissions always land somewhere durable.
 * GET: lists the open proposals for one venue (from the active batch PR and
 *   the queue) so the form can show existing proposals before submitting.
 *
 * Nothing auto-accepts: proposals only become venue data when a human merges
 * the batch PR.
 */

import { canonicalVenueCode, validateSubmission } from '../utils/venue-patch';
import type { Submission, VenueEntry, VenuePatch } from '../utils/venue-patch';
import {
  GH_MAX_PAGES,
  MAX_BATCH_PRS_READ,
  PROPOSAL_MARKER,
  REVIEW_INDEX_HEADER,
  isResolutionLedgered,
  isSatisfiedByBaseline,
  parseLegacyIssueProposal,
  parseProposalComment,
  parseResolvedLedger,
  stableKey,
} from '../utils/venue-batch';
import type { ParsedProposal } from '../utils/venue-batch';
import type { Handler } from './handler';
import venuesJson from '../data/venues.json';

const venues = venuesJson as unknown as Record<string, VenueEntry>;

const REPO = 'nusmodifications/nusmods';
const API = `https://api.github.com/repos/${REPO}`;
const ACTIVE_LABEL = 'venue-batch-active';
const QUEUE_LABEL = 'venue-batch-queue';
const LEGACY_LABEL = 'venue data';
// Planning/meta issues that carry the legacy label but are not corrections.
const SKIP_LEGACY_ISSUES = new Set([4533, 4551]);
const QUEUE_ISSUE_TITLE = 'Venue batch queue';

type GhIssue = {
  number: number;
  pull_request?: unknown;
  html_url?: string;
  user?: { login?: string };
  body?: unknown;
};

// Every improve-form view would otherwise fan out to GitHub with the
// privileged token; a burst of views (or a scripted loop) could exhaust the
// shared rate limit and take POST intake down with it. A short per-instance
// TTL collapses view bursts; Vercel containers are ephemeral, so this is a
// best-effort brake, not a cache guarantee. A single-entry corpus cache (not
// per-venue) bounds memory regardless of how many distinct venues are
// queried, and one scan per TTL serves every venue.
const PROPOSAL_CACHE_TTL_MS = 30_000;
let proposalCorpus: { parsed: ParsedProposal[]; expiresAt: number } | null = null;

/** Test hook: drop the per-instance proposal cache. */
export function clearProposalCache() {
  proposalCorpus = null;
}

function headers(): Record<string, string> {
  if (!process.env.GITHUB_API_TOKEN) {
    throw new Error('GITHUB_API_TOKEN is required');
  }
  return {
    Authorization: `Bearer ${process.env.GITHUB_API_TOKEN}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'nusmods-venue-feedback',
  };
}

async function gh<T = unknown>(pathname: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API}${pathname}`, {
    ...options,
    headers: { ...headers(), ...options.headers },
  });
  if (!res.ok) {
    throw new Error(`GitHub API responded with ${res.status} for ${pathname}`);
  }
  return (await res.json()) as T;
}

async function ghPaginated(pathname: string): Promise<GhIssue[]> {
  const items: GhIssue[] = [];
  const separator = pathname.includes('?') ? '&' : '?';
  // GH_MAX_PAGES x 100 comments per source: the guard catches runaway
  // pagination rather than capping realistic batch PRs.
  for (let page = 1; page <= GH_MAX_PAGES; page++) {
    const batch = await gh<GhIssue[]>(`${pathname}${separator}per_page=100&page=${page}`);
    if (!Array.isArray(batch)) {
      throw new Error(`expected a JSON array from ${pathname}`);
    }
    items.push(...batch);
    if (batch.length < 100) {
      return items;
    }
  }
  throw new Error(`pagination truncated after ${GH_MAX_PAGES} pages for ${pathname}`);
}

async function findActiveBatchPr(): Promise<GhIssue | null> {
  const issues = await ghPaginated(`/issues?labels=${encodeURIComponent(ACTIVE_LABEL)}&state=open`);
  return issues.find((issue) => issue.pull_request) ?? null;
}

// The form's proposal list scans the same scope the batch flow carries
// forward over (the shared MAX_BATCH_PRS_READ of recent batch PRs in any
// state), so a proposal still pending on a closed predecessor is visible to
// reporters instead of being re-submitted. The 30s corpus cache amortises
// the extra reads.
async function findBatchPrs(): Promise<GhIssue[]> {
  const issues = await ghPaginated(`/issues?labels=${encodeURIComponent(ACTIVE_LABEL)}&state=all`);
  return issues
    .filter((issue) => issue.pull_request)
    .sort((a, b) => b.number - a.number)
    .slice(0, MAX_BATCH_PRS_READ);
}

async function findQueueIssue(): Promise<GhIssue | null> {
  const issues = await ghPaginated(`/issues?labels=${encodeURIComponent(QUEUE_LABEL)}&state=open`);
  // Oldest first: two concurrent submissions can race two queue issues into
  // existence; always posting to the oldest keeps proposals together.
  return (
    issues.filter((issue) => !issue.pull_request).sort((a, b) => a.number - b.number)[0] ?? null
  );
}

async function createQueueIssue(): Promise<GhIssue> {
  return gh<GhIssue>('/issues', {
    method: 'POST',
    body: JSON.stringify({
      title: QUEUE_ISSUE_TITLE,
      labels: [QUEUE_LABEL],
      body: 'Proposals posted here are picked up by the next venue batch PR.',
    }),
  });
}

/**
 * Creates the queue issue, then re-lists: a concurrent submission may have
 * raced one into existence first, and the oldest queue issue must win so
 * proposals stay together.
 */
async function createQueueIssueAndPickOldest(): Promise<GhIssue> {
  const created = await createQueueIssue();
  return (await findQueueIssue()) ?? created;
}

/** Builds the marked proposal comment body for a submission. */
export function proposalCommentBody(submission: Submission): string {
  const patch: VenuePatch = {};
  if (submission.roomName !== undefined) {
    patch.roomName = submission.roomName;
  }
  if (submission.floor !== undefined) {
    patch.floor = submission.floor;
  }
  if (submission.latitude !== undefined && submission.longitude !== undefined) {
    patch.location = { x: submission.longitude, y: submission.latitude };
  }

  const object = { [submission.venue]: patch };
  const lines = [PROPOSAL_MARKER, '', '```json', JSON.stringify(object, null, 2), '```'];
  if (patch.location) {
    const { x, y } = patch.location;
    lines.push('', `Map: https://www.openstreetmap.org/?mlat=${y}&mlon=${x}#map=19/${y}/${x}`);
  }
  return lines.join('\n');
}

export const postVenueFeedback: Handler = async (req, res) => {
  const validation = validateSubmission(req.body);
  if (!validation.valid) {
    res.status(400).json({ error: validation.error });
    return;
  }

  const active = await findActiveBatchPr();
  // Once the active batch PR's body carries the review index, that batch is
  // built and frozen: late submissions queue instead of landing on a PR whose
  // diff and review index no longer include them.
  // Accepted residual (documented): a submission landing between the batch's
  // scan and its published header still reaches the PR and misses the
  // snapshot; the as-of stamp plus the refresh-before-merge instruction are
  // the human-side mitigation — merging is human-only by invariant 2.
  const frozen =
    active !== null &&
    typeof (active as { body?: unknown }).body === 'string' &&
    (active as { body: string }).body.includes(REVIEW_INDEX_HEADER);
  const queued = !active || frozen;
  const target =
    active !== null && !frozen
      ? active
      : ((await findQueueIssue()) ?? (await createQueueIssueAndPickOldest()));

  await gh(`/issues/${target.number}/comments`, {
    method: 'POST',
    body: JSON.stringify({ body: proposalCommentBody(validation.submission) }),
  });

  res.status(202).json({
    message: frozen
      ? 'This venue batch is already published — queued for the next batch so it is reviewed alongside future proposals.'
      : queued
        ? 'Queued for the next venue batch — a maintainer will open it shortly.'
        : 'Recorded on the active venue batch for maintainer review.',
    queued,
  });

  // A fresh proposal must show up immediately, not after the cache TTL.
  clearProposalCache();
};

export const getVenueProposals: Handler = async (req, res) => {
  const venue = req.query.venue;
  if (typeof venue !== 'string' || venue.length === 0 || venue.length > 40) {
    res.status(400).json({ error: 'venue query parameter is required' });
    return;
  }

  const knownCodes = Object.keys(venues);
  const canonical = canonicalVenueCode(venue, knownCodes);

  if (!proposalCorpus || proposalCorpus.expiresAt <= Date.now()) {
    const sources: unknown[] = [];
    // Scan the same scope the batch flow carries forward over (recent batch
    // PRs in any state), so a proposal still pending on a closed predecessor
    // is visible to reporters instead of being re-submitted.
    for (const pr of await findBatchPrs()) {
      sources.push(...(await ghPaginated(`/issues/${pr.number}/comments`)));
    }
    const queue = await ghPaginated(`/issues?labels=${encodeURIComponent(QUEUE_LABEL)}&state=open`);
    // Scan every open queue issue, oldest first — the same scope the batch
    // script reads. The 30s corpus cache (not a scan cap) bounds the cost;
    // several open queues at once means the maintainer owes a batch PR.
    const queues = queue.filter((issue) => !issue.pull_request).sort((a, b) => a.number - b.number);
    for (const issue of queues) {
      sources.push(...(await ghPaginated(`/issues/${issue.number}/comments`)));
    }

    // Resolution ledger: union across ALL queue-labeled issues in any state —
    // closing or replacing the oldest queue must not drop resolution history
    // for comments still readable on batch PRs.
    const ledgerIssues = (
      await ghPaginated(`/issues?labels=${encodeURIComponent(QUEUE_LABEL)}&state=all`)
    ).filter((issue) => !issue.pull_request);
    const ledger = ledgerIssues.flatMap((issue) => parseResolvedLedger(issue.body));

    const batchParsed = sources
      .map(parseProposalComment)
      .filter((proposal) => proposal !== null)
      .filter(
        (proposal) =>
          !isResolutionLedgered(ledger, proposal.source as { id?: unknown }, proposal) &&
          // Already reflected in venues.json: not an "existing proposal" the
          // reporter needs to see (same rule the batch script applies).
          !isSatisfiedByBaseline(proposal, venues),
      );

    // Legacy `venue data` issues also count as pending corrections: the
    // batch flow includes them in contest detection, so the form must show
    // them too (invariant 6) — otherwise a venue with an open legacy
    // correction looks like it has none. Latest valid proposal per issue
    // wins, from the body or its comments.
    const legacyIssues = (
      await ghPaginated(`/issues?labels=${encodeURIComponent(LEGACY_LABEL)}&state=open`)
    )
      .filter((issue) => !issue.pull_request && !SKIP_LEGACY_ISSUES.has(issue.number))
      .sort((a, b) => a.number - b.number);
    const legacyParsed: ParsedProposal[] = [];
    for (const issue of legacyIssues) {
      const candidates: ParsedProposal[] = [];
      const fromBody = parseLegacyIssueProposal(issue.body);
      if (fromBody) {
        candidates.push({
          venue: fromBody.venue,
          patch: fromBody.patch,
          source: { login: issue.user?.login, association: 'legacy-issue', url: issue.html_url },
        });
      }
      const comments = (await ghPaginated(`/issues/${issue.number}/comments`)) as {
        body?: unknown;
        html_url?: string;
        user?: { login?: string };
      }[];
      for (const comment of comments) {
        const fromComment = parseLegacyIssueProposal(comment.body);
        if (fromComment) {
          candidates.push({
            venue: fromComment.venue,
            patch: fromComment.patch,
            source: {
              login: comment.user?.login,
              association: 'legacy-issue',
              url: comment.html_url ?? issue.html_url,
            },
          });
        }
      }
      const picked = candidates[candidates.length - 1];
      if (picked) legacyParsed.push(picked);
    }
    const batchKeys = new Set(
      batchParsed.map((p) => `${canonicalVenueCode(p.venue, knownCodes)}|${stableKey(p.patch)}`),
    );

    proposalCorpus = {
      parsed: [
        ...batchParsed,
        ...legacyParsed.filter(
          (p) =>
            !isSatisfiedByBaseline(p, venues) &&
            !batchKeys.has(`${canonicalVenueCode(p.venue, knownCodes)}|${stableKey(p.patch)}`),
        ),
      ],
      expiresAt: Date.now() + PROPOSAL_CACHE_TTL_MS,
    };
  }

  const proposals = proposalCorpus.parsed
    .filter((proposal) => canonicalVenueCode(proposal.venue, knownCodes) === canonical)
    .map((proposal) => ({
      venue: proposal.venue,
      patch: proposal.patch,
      author: proposal.source.login ?? null,
      association: proposal.source.association ?? null,
      url: proposal.source.url ?? null,
    }));

  res.json({ proposals });
};

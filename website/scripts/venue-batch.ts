#!/usr/bin/env node

/**
 * Venue batch PR machinery (#4533).
 *
 * refresh: recompute the batch diff (venues.json + optimiser copy) and the
 *   review index, from proposal comments on the ten most recent batch PRs
 *   (any state, so contested and late proposals carry forward across merges
 *   and rollovers), the tracking-issue queue, and open legacy `venue data`
 *   issues. Read-only against GitHub; writes only the two venues.json copies
 *   and the index.
 * open:    refresh, then update the active batch PR in place (branch, body
 *   and index) — or open one when none is active (the successor's data is
 *   complete before the current PR closes, so submissions never face a
 *   missing PR). Also records resolved proposals (already present in
 *   venues.json) in the resolution ledger on the queue issue so they can
 *   never resurface and revert a later correction.
 *
 * Invariants: contested venues are never applied automatically; nothing
 * auto-accepts — a human reviews the index and merges the batch PR. The
 * baseline for every diff is always origin/master, never the working copy,
 * so repeated runs are idempotent and a contest appearing between runs
 * cannot leave a stale patch behind.
 *
 * Prerequisites: GITHUB_TOKEN (GitHub API) with permission to write issues —
 * the ledger is recorded by PATCHing OUR queue issue's body and carries POST
 * comments there (authors' comments are never edited). A ledger or carry
 * failure aborts `open` fail-closed before anything is published; re-run to
 * retry. Git credentials must be able to push (gh honors GITHUB_TOKEN; git
 * push uses your git credential helper / remote auth). The venue-batch-active
 * and venue-batch-queue labels are created idempotently on `open`.
 *
 * Usage: pnpm exec tsx scripts/venue-batch.ts refresh|open   (any cwd)
 */

import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  parseLegacyIssueProposal,
  parseProposalComment,
  parsePrHeadInfo,
  resolutionDecision,
  resolutionDigest,
  groupProposals,
  routeCaseAmbiguous,
  computePatchedVenues,
  buildBodyIndex,
  unexpectedStagedFiles,
  foreignBatchSubjects,
  batchPrPushTarget,
  isSatisfiedByBaseline,
  stableKey,
  parseResolvedLedger,
  withResolvedLedgerEntry,
  isResolutionLedgered,
  sameLedgerEntry,
  MAX_BATCH_PRS_READ,
  GH_MAX_PAGES,
  BATCH_COMMIT_SUBJECTS,
  PROPOSAL_MARKER,
} from '../src/utils/venue-batch';
import type {
  GroupedProposals,
  IncompleteProposal,
  LegacyProposal,
  ParsedProposal,
  PrHeadInfo,
  ResolvedLedgerEntry,
} from '../src/utils/venue-batch';
import { canonicalVenueCode } from '../src/utils/venue-patch';
import type { VenueEntry, VenuePatch } from '../src/utils/venue-patch';

type GhIssue = {
  number: number;
  pull_request?: unknown;
  html_url?: string;
  user?: { login?: string };
  body?: unknown;
};

type GhComment = {
  id?: number;
  body?: string;
  user?: { login?: string };
  author_association?: string;
  html_url?: string;
};

const REPO = 'nusmodifications/nusmods';
const API = `https://api.github.com/repos/${REPO}`;
const ACTIVE_LABEL = 'venue-batch-active';
const QUEUE_LABEL = 'venue-batch-queue';
const LEGACY_LABEL = 'venue data';
// Planning/meta issues that carry the label but are not venue corrections.
const SKIP_LEGACY_ISSUES = new Set([4533, 4551]);
const BATCH_BRANCH = 'venue-batch/next';
const REPO_ROOT = path.join(__dirname, '../..');
const VENUES_REL_PATH = 'website/src/data/venues.json';
const OPTIMISER_REL_PATH = 'website/api/optimiser/_constants/venues.json';
const VENUES_PATH = path.join(REPO_ROOT, VENUES_REL_PATH);
const OPTIMISER_PATH = path.join(REPO_ROOT, OPTIMISER_REL_PATH);
const INDEX_PATH = path.join(os.tmpdir(), 'venue-batch-index.md');

function headers(): Record<string, string> {
  if (!process.env.GITHUB_TOKEN) {
    throw new Error('GITHUB_TOKEN is required');
  }
  return {
    Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'nusmods-venue-batch',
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

async function ghPaginated<T>(pathname: string): Promise<T[]> {
  const items: T[] = [];
  const separator = pathname.includes('?') ? '&' : '?';
  for (let page = 1; page <= GH_MAX_PAGES; page++) {
    const batch = await gh<T[]>(`${pathname}${separator}per_page=100&page=${page}`);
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

/**
 * venues.json straight from origin/master: the single trusted baseline for
 * every diff, so a stale or patched working copy can never leak into a batch.
 */
function loadBaselineVenues(): Record<string, VenueEntry> {
  const json = execFileSync('git', ['show', `origin/master:${VENUES_REL_PATH}`], {
    cwd: REPO_ROOT,
    encoding: 'utf-8',
    maxBuffer: 32 * 1024 * 1024,
  });
  return JSON.parse(json) as Record<string, VenueEntry>;
}

async function findActiveBatchPr(): Promise<GhIssue | null> {
  const issues = await ghPaginated<GhIssue>(
    `/issues?labels=${encodeURIComponent(ACTIVE_LABEL)}&state=open`,
  );
  const prs = issues.filter((issue) => issue.pull_request);
  if (prs.length > 1) {
    console.error(`⚠ ${prs.length} active batch PRs; using #${prs[0].number}`);
  }
  return prs[0] ?? null;
}

/**
 * The most recent labeled batch PRs in any state (newest first, capped by
 * the shared MAX_BATCH_PRS_READ the form also scans). Reading their comments
 * — not just the active PR's — carries contested or late proposals forward
 * across merges and rollovers instead of dropping them when a PR closes;
 * proposals already in venues.json are filtered as no-ops, and resolved ones
 * are filtered by the resolution ledger (see markResolved).
 */
async function findBatchPrs(): Promise<GhIssue[]> {
  const issues = await ghPaginated<GhIssue>(
    `/issues?labels=${encodeURIComponent(ACTIVE_LABEL)}&state=all`,
  );
  return issues
    .filter((issue) => issue.pull_request)
    .sort((a, b) => b.number - a.number)
    .slice(0, MAX_BATCH_PRS_READ);
}

function isPullRequestless(issue: GhIssue): boolean {
  return !issue.pull_request;
}

async function findQueueIssues(): Promise<GhIssue[]> {
  const issues = await ghPaginated<GhIssue>(
    `/issues?labels=${encodeURIComponent(QUEUE_LABEL)}&state=open`,
  );
  // Oldest first: concurrent intake can race two queue issues into existence;
  // always posting to the oldest keeps proposals in one place.
  return issues.filter(isPullRequestless).sort((a, b) => a.number - b.number);
}

/**
 * Queue-labeled issues in ANY state: resolution history must survive the
 * oldest queue issue being closed or replaced, so readers union their
 * ledgers rather than trusting one issue's lifecycle.
 */
async function findQueueIssuesAll(): Promise<GhIssue[]> {
  const issues = await ghPaginated<GhIssue>(
    `/issues?labels=${encodeURIComponent(QUEUE_LABEL)}&state=all`,
  );
  return issues.filter(isPullRequestless).sort((a, b) => a.number - b.number);
}

// isSatisfiedByBaseline lives in venue-batch, shared with the intake
// endpoint so both agree on what is already reflected in venues.json.

async function collectProposals(venues: Record<string, VenueEntry>): Promise<{
  relevant: ParsedProposal[];
  resolvedCandidates: { id: unknown; body: unknown }[];
}> {
  const batchPrs = await findBatchPrs();
  // Queue-labeled issues in ANY state, oldest first: the resolution ledger is
  // a union across all of them (ledgered comments are already reflected in
  // venues.json and stay hidden — same content + venue — so a superseded
  // correction can never resurface and revert it), AND their comments must be
  // scanned for proposals: closing or replacing a queue must not hide pending
  // submissions from the batch (submissions are durable, invariant 5).
  const queueIssues = await findQueueIssuesAll();
  const sources: GhComment[] = [];
  for (const pr of batchPrs) {
    sources.push(...(await ghPaginated<GhComment>(`/issues/${pr.number}/comments`)));
  }
  for (const issue of queueIssues) {
    sources.push(...(await ghPaginated<GhComment>(`/issues/${issue.number}/comments`)));
  }

  const ledger = queueIssues.flatMap((issue) => parseResolvedLedger(issue.body));
  const knownCodes = Object.keys(venues);

  const parsed = sources
    .map((comment) => ({ comment, proposal: parseProposalComment(comment) }))
    .filter(
      (entry): entry is { comment: GhComment; proposal: ParsedProposal } => entry.proposal !== null,
    )
    .filter((entry) => !isResolutionLedgered(ledger, entry.comment, entry.proposal, knownCodes));

  const relevant: ParsedProposal[] = [];
  const resolvedCandidates: { id: unknown; body: unknown }[] = [];
  for (const { comment, proposal } of parsed) {
    if (isSatisfiedByBaseline(proposal, venues)) {
      // Already in venues.json: never apply, and remember to record it
      // resolved in the ledger so it cannot resurface after a later
      // correction supersedes it (which would silently revert that
      // correction).
      resolvedCandidates.push({ id: comment.id, body: comment.body });
    } else {
      relevant.push(proposal);
    }
  }
  if (resolvedCandidates.length > 0) {
    console.log(
      `${resolvedCandidates.length} proposal(s) already present in venues.json ` +
        `(recorded in the resolution ledger on open)`,
    );
  }
  return { relevant, resolvedCandidates };
}

/**
 * Open corrections from the pre-batch `venue data` issue flow, for the
 * carry-over section of the review index. Never applied automatically.
 * The latest valid proposal wins: issue body first, then comments in
 * chronological order (the retired apply script read both; corrections
 * supplied only in a comment must not be missed).
 */
async function collectLegacyProposals(): Promise<LegacyProposal[]> {
  const issues = await ghPaginated<GhIssue>(
    `/issues?labels=${encodeURIComponent(LEGACY_LABEL)}&state=open`,
  );
  const legacy: LegacyProposal[] = [];
  for (const issue of issues) {
    if (issue.pull_request || SKIP_LEGACY_ISSUES.has(issue.number)) continue;
    const issueUrl = issue.html_url ?? '';
    let picked: { venue: string; patch: VenuePatch; url: string; author?: string } | null = null;
    const fromBody = parseLegacyIssueProposal(issue.body);
    if (fromBody) {
      picked = { ...fromBody, url: issueUrl, author: issue.user?.login };
    }
    const comments = await ghPaginated<GhComment>(`/issues/${issue.number}/comments`);
    for (const comment of comments) {
      const fromComment = parseLegacyIssueProposal(comment.body);
      if (fromComment) {
        picked = { ...fromComment, url: comment.html_url ?? issueUrl, author: comment.user?.login };
      }
    }
    if (!picked) continue;
    legacy.push({
      venue: picked.venue,
      patch: picked.patch,
      issueNumber: issue.number,
      issueUrl,
      author: picked.author,
      sourceUrl: picked.url,
    });
  }
  return legacy;
}

/**
 * Carries unresolved pending patches onto the queue issue so they cannot age
 * out of the ten-PR read window: a contested or incomplete proposal whose
 * batch PR rolled over would otherwise vanish from both readers. Covers
 * contested entries AND incomplete new-venue proposals (the latter would
 * otherwise stay pending forever yet disappear after ten newer PRs).
 * Legacy-sourced entries are never carried: their durable home is the open
 * legacy issue itself, and a queue copy would lose the legacy association —
 * letting a legacy patch later apply like any ordinary proposal, which the
 * manual-only invariant forbids.
 * Dedupes against every pending queue carry across all queue issues (any
 * state — a carry already on a closed queue is not re-carried); ledgered
 * (resolved) carries do not suppress re-carrying, so a patch contested again
 * later is carried afresh instead of staying invisible.
 * Returns posted/failures counts; failures make the caller abort BEFORE
 * publishing (fail-closed, same rule as the ledger) so a rolled-over batch
 * never leaves an unresolved proposal depending on a carry that silently
 * failed. Re-running open retries.
 */
async function carryUnresolvedPending(
  grouped: GroupedProposals,
  venues: Record<string, VenueEntry>,
  incomplete: IncompleteProposal[],
): Promise<{ posted: number; failures: number }> {
  const queues = await findQueueIssues();
  const queue =
    queues[0] ??
    (await gh<GhIssue>('/issues', {
      method: 'POST',
      body: JSON.stringify({
        title: 'Venue batch queue',
        labels: [QUEUE_LABEL],
        body: 'Proposals posted here are picked up by the next venue batch PR.',
      }),
    }));
  // Ledger and dedupe against queue-labeled issues in ANY state: a pending
  // carry on a closed queue must not be re-carried to a new one, and resolved
  // entries must be recognised even if the queue that recorded them closed.
  const allQueues = await findQueueIssuesAll();
  const ledger = allQueues.flatMap((issue) => parseResolvedLedger(issue.body));
  const knownCodes = Object.keys(venues);
  // Dedupe against PENDING carries across every queue issue.
  const known = new Set<string>();
  for (const issue of allQueues) {
    const rawComments = await ghPaginated<GhComment>(`/issues/${issue.number}/comments`);
    for (const comment of rawComments) {
      const parsed = parseProposalComment(comment);
      if (parsed !== null && !isResolutionLedgered(ledger, comment, parsed, knownCodes)) {
        known.add(`${canonicalVenueCode(parsed.venue, knownCodes)}|${stableKey(parsed.patch)}`);
      }
    }
  }

  const pending: { venue: string; patch: VenuePatch; source: { login?: string } }[] = [];
  for (const entries of grouped.contested.values()) {
    for (const entry of entries) {
      if (entry.source.association === 'legacy-issue') continue;
      pending.push({ venue: entry.venue, patch: entry.patch, source: entry.source });
    }
  }
  for (const entry of incomplete) {
    pending.push({ venue: entry.venue, patch: entry.patch, source: {} });
  }

  let posted = 0;
  let failures = 0;
  for (const entry of pending) {
    const canonical = canonicalVenueCode(entry.venue, knownCodes);
    const key = `${canonical}|${stableKey(entry.patch)}`;
    if (known.has(key)) continue;
    known.add(key);
    try {
      await gh(`/issues/${queue.number}/comments`, {
        method: 'POST',
        body: JSON.stringify({
          body: [
            PROPOSAL_MARKER,
            '',
            '```json',
            JSON.stringify({ [entry.venue]: entry.patch }, null, 2),
            '```',
            '',
            `Carried over from a batch PR so it stays pending until resolved (originally @${entry.source.login ?? 'unknown'}).`,
          ].join('\n'),
        }),
      });
      posted += 1;
    } catch (err) {
      failures += 1;
      console.error(`⚠ could not carry ${canonical} to the queue: ${err.message}`);
    }
  }
  return { posted, failures };
}

type RefreshResult = {
  venues: Record<string, VenueEntry>;
  grouped: GroupedProposals;
  patched: Record<string, VenueEntry>;
  newKeys: string[];
  incomplete: IncompleteProposal[];
  legacy: LegacyProposal[];
  legacyManual: LegacyProposal[];
  resolvedCandidates: { id: unknown; body: unknown }[];
};

async function refresh(): Promise<RefreshResult> {
  // Baseline freshness matters even for a standalone refresh: origin/master
  // may be stale between pulls.
  execFileSync('git', ['fetch', 'origin', 'master'], { cwd: REPO_ROOT, stdio: 'ignore' });
  // Guard before writing: a standalone refresh must never clobber uncommitted
  // maintainer work in the two data files (open() checks too, pre-checkout).
  assertBatchFilesClean();
  const venues = loadBaselineVenues();
  const knownCodes = Object.keys(venues);

  const { relevant: proposals, resolvedCandidates } = await collectProposals(venues);
  const legacy = await collectLegacyProposals();
  // Legacy proposals participate in contest detection: a new proposal
  // conflicting with an open legacy correction becomes contested instead of
  // auto-applied. Legacy-only venues are pulled back out of `applied` into
  // the carry-over appendix — legacy changes stay manual, always. Legacy
  // entries already reflected in the baseline are no-ops everywhere (batch
  // and form alike), so they are filtered out before grouping too.
  const legacyAsProposals: ParsedProposal[] = legacy
    .filter((l) => !isSatisfiedByBaseline({ venue: l.venue, patch: l.patch }, venues))
    .map((l) => ({
      venue: l.venue,
      patch: l.patch,
      source: { login: l.author, association: 'legacy-issue', url: l.sourceUrl ?? l.issueUrl },
    }));
  const grouped = routeCaseAmbiguous(
    groupProposals([...proposals, ...legacyAsProposals], knownCodes),
    venues,
  );
  const legacyManual: LegacyProposal[] = [];
  for (const [canonical, entry] of grouped.applied) {
    if (entry.sources.length > 0 && entry.sources.every((s) => s.association === 'legacy-issue')) {
      grouped.applied.delete(canonical);
      // Match on venue AND patch, not venue alone: an earlier legacy issue for
      // the same venue may already be satisfied by the baseline (filtered out
      // of the grouping), and a venue-only lookup could still find it — the
      // appendix would then render the wrong, already-completed correction
      // instead of the pending one.
      const match = legacy.find(
        (l) =>
          canonicalVenueCode(l.venue, knownCodes) === canonical &&
          stableKey(l.patch) === stableKey(entry.patch),
      );
      if (match) legacyManual.push(match);
    }
  }
  const { venues: patched, newKeys, incomplete } = computePatchedVenues(grouped.applied, venues);

  // Incomplete proposals are not applied, so they must not also render as
  // applied — drop them from the applied set before the index is built.
  for (const entry of incomplete) {
    grouped.applied.delete(entry.canonical);
  }

  // The committed copies end with a trailing newline; keep diffs clean.
  fs.writeFileSync(VENUES_PATH, `${JSON.stringify(patched, null, 2)}\n`);
  fs.writeFileSync(OPTIMISER_PATH, `${JSON.stringify(patched, null, 2)}\n`);
  fs.writeFileSync(
    INDEX_PATH,
    buildBodyIndex(grouped, patched, {
      legacy: legacyManual,
      incomplete,
      asOf: new Date().toISOString(),
    }),
  );

  console.log(
    `applied: ${grouped.applied.size} venue(s), contested: ${grouped.contested.size}, ` +
      `new keys: ${newKeys.length || 'none'}, incomplete: ${incomplete.length || 'none'}, ` +
      `legacy carry-over: ${legacyManual.length} of ${legacy.length}`,
  );
  for (const [canonical] of grouped.contested) {
    console.error(`⚠ contested, not applied: ${canonical}`);
  }
  console.log(`review index written to ${INDEX_PATH}`);
  return {
    venues,
    grouped,
    patched,
    newKeys,
    incomplete,
    legacy,
    legacyManual,
    resolvedCandidates,
  };
}

function assertBatchFilesClean() {
  const dirty = execFileSync(
    'git',
    ['status', '--porcelain', '--', VENUES_REL_PATH, OPTIMISER_PATH],
    {
      cwd: REPO_ROOT,
      encoding: 'utf-8',
    },
  ).trim();
  if (dirty !== '') {
    throw new Error(
      `uncommitted changes in batch data files — commit or stash them first:\n${dirty}`,
    );
  }
}

/** Tip of the remote-tracking ref for a branch, or null when it has none. */
function remoteBranchTip(branch: string): string | null {
  try {
    return execFileSync('git', ['rev-parse', '--verify', `refs/remotes/origin/${branch}`], {
      cwd: REPO_ROOT,
      encoding: 'utf-8',
    }).trim();
  } catch {
    return null;
  }
}

/**
 * Idempotent label bootstrap: gh pr create --label fails after PR creation
 * when the label is missing, orphaning the PR unlabeled. --force creates or
 * refreshes without failing when it exists.
 */
function ensureLabels() {
  execFileSync(
    'gh',
    [
      'label',
      'create',
      ACTIVE_LABEL,
      '--force',
      '--color',
      '84b6eb',
      '--description',
      'The currently open venue batch PR (intake target)',
    ],
    { cwd: REPO_ROOT, stdio: 'ignore' },
  );
  execFileSync(
    'gh',
    [
      'label',
      'create',
      QUEUE_LABEL,
      '--force',
      '--color',
      'fef2c0',
      '--description',
      'Tracking issue holding venue proposals while no batch PR is open',
    ],
    { cwd: REPO_ROOT, stdio: 'ignore' },
  );
}

async function open() {
  ensureLabels();
  assertBatchFilesClean();
  // Fetch all refs: the push-safety checks below inspect remote batch-branch
  // tips, not just master.
  execFileSync('git', ['fetch', 'origin'], { cwd: REPO_ROOT, stdio: 'inherit' });

  const originalBranch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
    cwd: REPO_ROOT,
    encoding: 'utf-8',
  }).trim();

  try {
    await openInner();
  } finally {
    // A mid-run abort (fail-closed ledger/carry write, push refusal) can
    // leave this run's refresh() output in the two data files; restore them
    // so the next open() is not blocked by assertBatchFilesClean. --staged
    // matters: a post-`git add` abort (unexpected-staged-files guard, commit
    // failure) leaves the generated data STAGED, and a plain checkout
    // restores the worktree FROM the index — still dirty. Any dirt here is
    // from this run — open() refuses to start with pre-existing changes —
    // and HEAD is the batch branch at origin/master's tip, so this restores
    // exactly the pre-run baseline.
    try {
      execFileSync(
        'git',
        ['restore', '--staged', '--worktree', '--', VENUES_REL_PATH, OPTIMISER_REL_PATH],
        {
          cwd: REPO_ROOT,
          stdio: 'ignore',
        },
      );
    } catch {
      // Best-effort; the abort error (if any) is the real signal.
    }
    // Best-effort: leave the maintainer back where they started.
    try {
      execFileSync('git', ['checkout', originalBranch], { cwd: REPO_ROOT, stdio: 'ignore' });
    } catch {
      console.error(`⚠ could not switch back to ${originalBranch}; you are on ${BATCH_BRANCH}`);
    }
  }
}

/**
 * The active batch PR's head info: the PR may have been opened on a
 * different branch by hand, and updates must go to the branch it watches —
 * but only when that branch lives in this repo (see batchPrPushTarget).
 */
function activePrHead(prNumber: number): PrHeadInfo {
  const json = execFileSync(
    'gh',
    ['pr', 'view', String(prNumber), '--json', 'headRefName,isCrossRepository,baseRefName'],
    { cwd: REPO_ROOT, encoding: 'utf-8' },
  ).trim();
  const info = parsePrHeadInfo(json);
  if (info === null || info.headRefName === '') {
    throw new Error(`gh pr view #${prNumber} returned no usable head info`);
  }
  return info;
}

/**
 * Fresh-read the ledger queue's body, append `entry`, PATCH, then re-read and
 * confirm the entry is present; returns whether it is verified. GitHub has no
 * conditional issue-body write, so every write re-reads first and verifies
 * after — callers retry and fail closed. Shared by the per-entry loop and the
 * final audit so both record through ONE code path.
 */
async function patchLedgerEntry(issueNumber: number, entry: ResolvedLedgerEntry): Promise<boolean> {
  const queue = await gh<GhIssue>(`/issues/${issueNumber}`);
  const ledgerBody = typeof queue.body === 'string' ? queue.body : '';
  await gh(`/issues/${issueNumber}`, {
    method: 'PATCH',
    body: JSON.stringify({ body: withResolvedLedgerEntry(ledgerBody, entry) }),
  });
  const verify = await gh<GhIssue>(`/issues/${issueNumber}`);
  const verifyBody = typeof verify.body === 'string' ? verify.body : '';
  return parseResolvedLedger(verifyBody).some((e) => sameLedgerEntry(e, entry));
}

/**
 * Records resolved proposals in the resolution ledger on the queue issue —
 * never by editing the authors' comments, which is inherently clobber-prone
 * (a read-modify-write race could overwrite an edit made between our read and
 * write). Each entry is a comment id plus a venue-bound digest of the
 * validated proposal: identical content stays resolved forever (a superseded
 * correction can never resurface and revert it), while an author's edit
 * changes the digest and resurfaces the proposal as pending.
 *
 * Fail-CLOSED: a ledger write failure throws and aborts the run BEFORE any
 * batch data is published. Retrying later would be unsafe — once a later
 * correction supersedes the proposal the satisfied-filter stops protecting
 * it, and an unrecorded resolution could resurface and revert that
 * correction.
 */
async function markResolved(
  resolvedCandidates: { id: unknown; body: unknown }[],
  venues: Record<string, VenueEntry>,
) {
  if (resolvedCandidates.length === 0) {
    return;
  }
  const queues = await findQueueIssues();
  const ledgerIssue =
    queues[0] ??
    (await gh<GhIssue>('/issues', {
      method: 'POST',
      body: JSON.stringify({
        title: 'Venue batch queue',
        labels: [QUEUE_LABEL],
        body: 'Proposals posted here are picked up by the next venue batch PR.',
      }),
    }));
  const recorded: ResolvedLedgerEntry[] = [];
  for (const { id, body: scannedBody } of resolvedCandidates) {
    if (typeof id !== 'number') {
      continue;
    }
    const fresh = await gh<unknown>(`/issues/comments/${id}`);
    const freshComment =
      fresh === null || typeof fresh !== 'object' ? null : (fresh as { body?: unknown });
    const decision = resolutionDecision(freshComment, venues, scannedBody);
    if (decision.action === 'skip') {
      // Edited since the scan or no longer a valid proposal: leave pending.
      continue;
    }
    const parsed = parseProposalComment(freshComment);
    if (parsed === null) {
      continue;
    }
    // Write with verify-and-retry: GitHub offers no atomic issue-body update,
    // so two concurrent runs can overwrite each other's entries. After each
    // PATCH the entry is re-read and confirmed present; a lost write is
    // re-recorded (up to 3 attempts), and a persistent loss throws — an
    // unverified resolution is exactly the failure mode this ledger exists to
    // prevent (a lost record superseded before the next open could resurface
    // and stage a revert).
    const entry: ResolvedLedgerEntry = {
      id,
      digest: resolutionDigest(parsed.venue, parsed.patch, Object.keys(venues)),
    };
    for (let attempt = 1; attempt <= 3; attempt++) {
      if (await patchLedgerEntry(ledgerIssue.number, entry)) {
        recorded.push(entry);
        break;
      }
      if (attempt === 3) {
        throw new Error(
          `ledger write for comment ${id} could not be verified after 3 attempts — aborting before publish`,
        );
      }
      console.warn(`⚠ ledger write for comment ${id} lost to a concurrent write; retrying`);
    }
  }
  // Final audit: a stale concurrent writer can overwrite an ALREADY-verified
  // entry after its per-entry verification passed (the GitHub API has no
  // conditional issue-body write). Re-read once at the end and re-record any
  // recorded entry that went missing, so concurrent runs converge on a
  // complete ledger instead of both reporting success over a lost one.
  // Accepted residual: a concurrent write landing after this audit AND a
  // superseding correction merged before the next open — the human-merge gate
  // is the backstop, and the next open re-records any satisfied proposal
  // still missing from the ledger.
  for (let attempt = 1; attempt <= 3 && recorded.length > 0; attempt++) {
    const queue = await gh<GhIssue>(`/issues/${ledgerIssue.number}`);
    const ledgerBody = typeof queue.body === 'string' ? queue.body : '';
    const present = parseResolvedLedger(ledgerBody);
    const missing = recorded.filter((e) => !present.some((p) => sameLedgerEntry(p, e)));
    if (missing.length === 0) {
      break;
    }
    if (attempt === 3) {
      throw new Error(
        `ledger audit found ${missing.length} lost resolution(s) after 3 attempts — aborting before publish`,
      );
    }
    console.warn(`⚠ ${missing.length} ledger entr(ies) lost after verification; re-recording`);
    for (const missingEntry of missing) {
      await patchLedgerEntry(ledgerIssue.number, missingEntry);
    }
  }
}

async function openInner() {
  const active = await findActiveBatchPr();
  // Update the active PR's own branch when one exists; otherwise use the
  // fixed rollover branch. Fork PRs and master-targeting PRs are refused:
  // force-pushing their names to origin would miss the PR or rewrite master.
  let branch = BATCH_BRANCH;
  if (active) {
    const head = activePrHead(active.number);
    // The diff is always generated against origin/master; a batch PR based
    // elsewhere would merge a diff that does not match its base.
    if (head.baseRefName !== 'master') {
      throw new Error(
        `active batch PR #${active.number} targets ${head.baseRefName}, not master — retarget it before refreshing`,
      );
    }
    const target = batchPrPushTarget(head);
    if (!target.ok) {
      throw new Error(`active batch PR #${active.number}: ${target.reason}`);
    }
    branch = target.branch;
  }

  // Push safety: the batch branch may only carry commits the script itself
  // generated. A maintainer's manual commit there (eg. a contested selection
  // applied by hand) must not be reset away by a refresh, so refuse instead;
  // the lease below then protects against a concurrent push between
  // inspection and push.
  let expectedRemoteSha: string | null = null;
  const remoteTip = remoteBranchTip(branch);
  // The guard below compares against origin/master; if that ref is missing
  // (fresh clone, interrupted fetch) the comparison is meaningless. Fail
  // closed HERE rather than let commitSubjects' unknown-revision
  // classification mistake a broken baseline for a missing branch ref.
  execFileSync('git', ['rev-parse', '--verify', 'origin/master'], {
    cwd: REPO_ROOT,
    stdio: 'ignore',
  });
  const commitSubjects = (ref: string): string[] => {
    // Fail closed: only a genuinely missing ref yields []. A git error while
    // reading an EXISTING ref (corruption, permissions) throws instead of
    // silently passing the guard — the two are told apart by git's stable
    // "unknown revision" message, not by exit code alone.
    let log: string;
    try {
      log = execFileSync('git', ['log', `origin/master..${ref}`, '--format=%s'], {
        cwd: REPO_ROOT,
        encoding: 'utf-8',
      });
    } catch (err) {
      const stderr = String((err as { stderr?: unknown }).stderr ?? '');
      if (/unknown revision/.test(stderr)) {
        return []; // ref does not exist
      }
      throw err;
    }
    return log.trim().split('\n').filter(Boolean);
  };
  // Inspect BOTH the remote tip and the local branch: checkout -B would
  // discard local-only commits (unpushed manual work) just as blind as it
  // discards pushed ones, so the foreign-commit guard covers both.
  const subjects = [...commitSubjects(`origin/${branch}`), ...commitSubjects(branch)];
  const foreign = foreignBatchSubjects([...new Set(subjects)]);
  if (foreign.length > 0) {
    throw new Error(
      `batch branch ${branch} carries commits the batch script did not create — resolve them manually before refreshing:\n${foreign.join('\n')}`,
    );
  }
  if (remoteTip !== null) {
    expectedRemoteSha = remoteTip;
  }

  execFileSync('git', ['checkout', '-B', branch, 'origin/master'], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
  });

  const { venues: baseline, grouped, legacy, incomplete, resolvedCandidates } = await refresh();

  // Record resolutions and carry pending proposals BEFORE publishing: both
  // are persistence writes, and a failure aborts the run (fail-closed) rather
  // than leave a published, possibly rolled-over batch whose ledger entries
  // or queue carries were never recorded. Re-running open retries.
  await markResolved(resolvedCandidates, baseline);
  const carries = await carryUnresolvedPending(grouped, baseline, incomplete);
  if (carries.posted > 0) {
    console.log(`${carries.posted} pending proposal(s) carried to the queue issue`);
  }
  if (carries.failures > 0) {
    throw new Error(
      `${carries.failures} carry failure(s) — aborting before publish; re-run open to retry`,
    );
  }

  execFileSync('git', ['add', VENUES_REL_PATH, OPTIMISER_REL_PATH], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
  });

  // The batch commit must contain ONLY the two data files: unrelated staged
  // changes (eg. left over from the maintainer's work) must never ride into
  // the public batch branch.
  const staged = execFileSync('git', ['diff', '--cached', '--name-only'], {
    cwd: REPO_ROOT,
    encoding: 'utf-8',
  })
    .trim()
    .split('\n')
    .filter(Boolean);
  const unexpected = unexpectedStagedFiles(staged, [VENUES_REL_PATH, OPTIMISER_REL_PATH]);
  if (unexpected.length > 0) {
    throw new Error(
      `refusing to continue: the index holds files other than the batch data files:\n${unexpected.join('\n')}`,
    );
  }
  const hasStagedChanges = staged.length > 0;

  // A review-only batch (nothing applicable, but contested / incomplete /
  // legacy proposals to surface) still deserves a PR: its body is the review
  // index. With literally nothing pending and no active PR, skip entirely.
  const hasReviewContent = grouped.contested.size > 0 || incomplete.length > 0 || legacy.length > 0;
  if (!hasStagedChanges && !active && !hasReviewContent) {
    console.log('Nothing to batch and no active PR — nothing to open.');
    return;
  }

  if (hasStagedChanges) {
    execFileSync('git', ['commit', '-m', BATCH_COMMIT_SUBJECTS[0]], {
      cwd: REPO_ROOT,
      stdio: 'inherit',
    });
  } else {
    execFileSync('git', ['commit', '--allow-empty', '-m', BATCH_COMMIT_SUBJECTS[1]], {
      cwd: REPO_ROOT,
      stdio: 'inherit',
    });
    console.log('No data changes — opening a review-only batch.');
  }
  if (expectedRemoteSha !== null) {
    execFileSync(
      'git',
      ['push', `--force-with-lease=${branch}:${expectedRemoteSha}`, 'origin', branch],
      {
        cwd: REPO_ROOT,
        stdio: 'inherit',
      },
    );
  } else {
    execFileSync('git', ['push', 'origin', branch], {
      cwd: REPO_ROOT,
      stdio: 'inherit',
    });
  }

  if (active) {
    // Always-one-active-batch-PR: refresh the open PR's body (the review
    // index lives there, so it must not go stale) and note the refresh.
    execFileSync('gh', ['pr', 'edit', String(active.number), '--body-file', INDEX_PATH], {
      cwd: REPO_ROOT,
      stdio: 'inherit',
    });
    await gh(`/issues/${active.number}/comments`, {
      method: 'POST',
      body: JSON.stringify({
        body: `Batch refreshed from the latest proposals; see the updated review index.`,
      }),
    });
    console.log(`Updated active batch PR #${active.number}`);
  } else {
    // gh prints progress on stderr and the PR URL on stdout. Print it
    // immediately: a later failure (eg. a backlink comment) must not hide it.
    const prUrl = execFileSync(
      'gh',
      [
        'pr',
        'create',
        '--head',
        branch,
        '--base',
        'master',
        '--title',
        `Venue batch ${new Date().toISOString().slice(0, 10)}`,
        '--body-file',
        INDEX_PATH,
        '--label',
        ACTIVE_LABEL,
      ],
      { cwd: REPO_ROOT, encoding: 'utf-8', stdio: ['inherit', 'pipe', 'inherit'] },
    )
      .trim()
      .split('\n')
      .filter(Boolean)
      .pop();

    if (!prUrl) {
      throw new Error('gh pr create succeeded but printed no URL');
    }
    console.log(prUrl);

    // Backlink: tell reporters on carried-over legacy issues where their
    // correction went. Failures warn and continue — the PR exists either way.
    let backlinkFailures = 0;
    for (const entry of legacy) {
      try {
        await gh(`/issues/${entry.issueNumber}/comments`, {
          method: 'POST',
          body: JSON.stringify({
            body: `Carried over to the next venue batch: ${prUrl} — a maintainer will verify against NUS sources before merge.`,
          }),
        });
      } catch (err) {
        backlinkFailures += 1;
        console.error(`⚠ could not backlink #${entry.issueNumber}: ${err.message}`);
      }
    }
    if (backlinkFailures > 0) {
      console.error(`⚠ ${backlinkFailures} backlink(s) failed; the batch PR itself is fine`);
    }
  }
}

const mode = process.argv[2] ?? 'refresh';
if (mode !== 'refresh' && mode !== 'open') {
  console.error(`unknown mode "${mode}" — usage: venue-batch refresh|open`);
  process.exit(1);
}
Promise.resolve(mode === 'open' ? open() : refresh()).catch((err) => {
  console.error(err.message);
  process.exit(1);
});

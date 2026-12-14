#!/usr/bin/env node

/**
 * Venue batch PR machinery (#4533).
 *
 * refresh: recompute the batch diff (venues.json + optimiser copy) and the
 *   review index, from proposal comments on the active batch PR (plus the
 *   most recent batch PR, so unresolved proposals carry forward), the
 *   tracking-issue queue, and open legacy `venue data` issues. Read-only
 *   against GitHub; writes only the two venues.json copies and the index.
 * open:    refresh, then update the active batch PR in place — or open one
 *   when none is active (the successor's data is complete before the
 *   current PR closes, so submissions never face a missing PR).
 *
 * Invariants: contested venues are never applied automatically; nothing
 * auto-accepts — a human reviews the index and merges the batch PR. The
 * baseline for every diff is always origin/master, never the working copy,
 * so repeated runs are idempotent and a contest appearing between runs
 * cannot leave a stale patch behind.
 *
 * Prerequisites: GITHUB_TOKEN (GitHub API), and git credentials that can
 * push to the repo (gh honors GITHUB_TOKEN; git push uses your git
 * credential helper / remote auth). The venue-batch-active and
 * venue-batch-queue labels are created idempotently on `open`.
 *
 * Usage: node scripts/venue-batch.js refresh|open   (any cwd)
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  parseLegacyIssueProposal,
  parseProposalComment,
  groupProposals,
  routeCaseAmbiguous,
  computePatchedVenues,
  buildBodyIndex,
} = require('../src/utils/venue-batch.js');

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
const VENUES_PATH = path.join(REPO_ROOT, VENUES_REL_PATH);
const OPTIMISER_PATH = path.join(REPO_ROOT, 'website/api/optimiser/_constants/venues.json');
const INDEX_PATH = path.join(os.tmpdir(), 'venue-batch-index.md');
// 50 pages x 100 = 5000 comments per source before we give up; the guard
// exists to catch runaway pagination, not to cap realistic batch PRs.
const MAX_PAGES = 50;

function headers() {
  if (!process.env.GITHUB_TOKEN) {
    throw new Error('GITHUB_TOKEN is required');
  }
  return {
    Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'nusmods-venue-batch',
  };
}

async function gh(pathname, options = {}) {
  const res = await fetch(`${API}${pathname}`, {
    ...options,
    headers: { ...headers(), ...options.headers },
  });
  if (!res.ok) {
    throw new Error(`GitHub API responded with ${res.status} for ${pathname}`);
  }
  return res.json();
}

async function ghPaginated(pathname) {
  const items = [];
  const separator = pathname.includes('?') ? '&' : '?';
  for (let page = 1; page <= MAX_PAGES; page++) {
    const batch = await gh(`${pathname}${separator}per_page=100&page=${page}`);
    if (!Array.isArray(batch)) {
      throw new Error(`expected a JSON array from ${pathname}`);
    }
    items.push(...batch);
    if (batch.length < 100) {
      return items;
    }
  }
  throw new Error(`pagination truncated after ${MAX_PAGES} pages for ${pathname}`);
}

/**
 * venues.json straight from origin/master: the single trusted baseline for
 * every diff, so a stale or patched working copy can never leak into a batch.
 */
function loadBaselineVenues() {
  const json = execFileSync('git', ['show', `origin/master:${VENUES_REL_PATH}`], {
    cwd: REPO_ROOT,
    encoding: 'utf-8',
    maxBuffer: 32 * 1024 * 1024,
  });
  return JSON.parse(json);
}

async function findActiveBatchPr() {
  const issues = await ghPaginated(`/issues?labels=${encodeURIComponent(ACTIVE_LABEL)}&state=open`);
  const prs = issues.filter((issue) => issue.pull_request);
  if (prs.length > 1) {
    console.error(`⚠ ${prs.length} active batch PRs; using #${prs[0].number}`);
  }
  return prs[0] ?? null;
}

/**
 * The most recent batch PR in any state. Reading its comments as well as the
 * active PR's carries contested or late proposals forward after a merge
 * instead of dropping them when the PR closes.
 */
async function findLatestBatchPr() {
  const issues = await ghPaginated(`/issues?labels=${encodeURIComponent(ACTIVE_LABEL)}&state=all`);
  const prs = issues.filter((issue) => issue.pull_request);
  if (prs.length === 0) return null;
  return prs.reduce((latest, pr) => (pr.number > latest.number ? pr : latest));
}

function isPullRequestless(issue) {
  return !issue.pull_request;
}

async function findQueueIssues() {
  const issues = await ghPaginated(`/issues?labels=${encodeURIComponent(QUEUE_LABEL)}&state=open`);
  // Oldest first: concurrent intake can race two queue issues into existence;
  // always posting to the oldest keeps proposals in one place.
  return issues.filter(isPullRequestless).sort((a, b) => a.number - b.number);
}

/**
 * True when the proposal's patch is already fully present in the baseline
 * (eg. a queued correction that was merged by hand in the meantime). Such
 * proposals are dropped before contest detection, so a merged correction can
 * never falsely contest a later one.
 */
function isSatisfiedByBaseline(proposal, venues) {
  const key = Object.keys(venues).find(
    (venue) => venue.toLowerCase() === proposal.venue.toLowerCase(),
  );
  if (key === undefined) {
    return false; // Unknown venue: the proposal would add it, never a no-op.
  }
  const existing = venues[key];
  return Object.entries(proposal.patch).every(([field, value]) => {
    if (field === 'location') {
      return existing.location?.x === value.x && existing.location?.y === value.y;
    }
    return existing[field] === value;
  });
}

async function collectProposals(venues) {
  const sources = [];
  const [active, latest] = await Promise.all([findActiveBatchPr(), findLatestBatchPr()]);
  const batchPrs = new Map();
  for (const pr of [active, latest]) {
    if (pr) batchPrs.set(pr.number, pr);
  }
  for (const pr of batchPrs.values()) {
    sources.push(...(await ghPaginated(`/issues/${pr.number}/comments`)));
  }
  for (const issue of await findQueueIssues()) {
    sources.push(...(await ghPaginated(`/issues/${issue.number}/comments`)));
  }

  const proposals = sources.map(parseProposalComment).filter(Boolean);
  const relevant = proposals.filter((proposal) => !isSatisfiedByBaseline(proposal, venues));
  const skipped = proposals.length - relevant.length;
  if (skipped > 0) {
    console.log(`skipped ${skipped} proposal(s) already present in venues.json`);
  }
  return relevant;
}

/**
 * Open corrections from the pre-batch `venue data` issue flow, for the
 * carry-over section of the review index. Never applied automatically.
 */
async function collectLegacyProposals() {
  const issues = await ghPaginated(`/issues?labels=${encodeURIComponent(LEGACY_LABEL)}&state=open`);
  const legacy = [];
  for (const issue of issues) {
    if (issue.pull_request || SKIP_LEGACY_ISSUES.has(issue.number)) continue;
    const proposal = parseLegacyIssueProposal(issue.body);
    if (!proposal) continue;
    legacy.push({
      ...proposal,
      issueNumber: issue.number,
      issueUrl: issue.html_url,
      author: issue.user?.login,
    });
  }
  return legacy;
}

async function refresh() {
  const venues = loadBaselineVenues();

  const proposals = await collectProposals(venues);
  const grouped = routeCaseAmbiguous(groupProposals(proposals, Object.keys(venues)), venues);
  const legacy = await collectLegacyProposals();
  const { venues: patched, newKeys, incomplete } = computePatchedVenues(grouped.applied, venues);

  // The committed copies end with a trailing newline; keep diffs clean.
  fs.writeFileSync(VENUES_PATH, `${JSON.stringify(patched, null, 2)}\n`);
  fs.writeFileSync(OPTIMISER_PATH, `${JSON.stringify(patched, null, 2)}\n`);
  fs.writeFileSync(INDEX_PATH, buildBodyIndex(grouped, patched, { legacy, incomplete }));

  console.log(
    `applied: ${grouped.applied.size} venue(s), contested: ${grouped.contested.size}, ` +
      `new keys: ${newKeys.length || 'none'}, incomplete: ${incomplete.length || 'none'}, ` +
      `legacy carry-over: ${legacy.length}`,
  );
  for (const [canonical] of grouped.contested) {
    console.error(`⚠ contested, not applied: ${canonical}`);
  }
  console.log(`review index written to ${INDEX_PATH}`);
  return { grouped, patched, newKeys, incomplete, legacy };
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
  execFileSync('git', ['fetch', 'origin', 'master'], { cwd: REPO_ROOT, stdio: 'inherit' });

  const originalBranch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
    cwd: REPO_ROOT,
    encoding: 'utf-8',
  }).trim();

  try {
    await openInner();
  } finally {
    // Best-effort: leave the maintainer back where they started.
    try {
      execFileSync('git', ['checkout', originalBranch], { cwd: REPO_ROOT, stdio: 'ignore' });
    } catch {
      console.error(`⚠ could not switch back to ${originalBranch}; you are on ${BATCH_BRANCH}`);
    }
  }
}

async function openInner() {
  const active = await findActiveBatchPr();
  execFileSync('git', ['checkout', '-B', BATCH_BRANCH, 'origin/master'], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
  });

  const { grouped, legacy, incomplete } = await refresh();
  execFileSync('git', ['add', VENUES_REL_PATH, 'website/api/optimiser/_constants/venues.json'], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
  });

  // git diff --cached --quiet exits 1 when something is staged.
  let hasStagedChanges = true;
  try {
    execFileSync('git', ['diff', '--cached', '--quiet'], { cwd: REPO_ROOT });
    hasStagedChanges = false;
  } catch {
    hasStagedChanges = true;
  }

  // A review-only batch (nothing applicable, but contested / incomplete /
  // legacy proposals to surface) still deserves a PR: its body is the review
  // index. With literally nothing pending and no active PR, skip entirely.
  const hasReviewContent = grouped.contested.size > 0 || incomplete.length > 0 || legacy.length > 0;
  if (!hasStagedChanges && !active && !hasReviewContent) {
    console.log('Nothing to batch and no active PR — nothing to open.');
    return;
  }

  if (hasStagedChanges) {
    execFileSync('git', ['commit', '-m', 'chore(venues): batch proposal changes'], {
      cwd: REPO_ROOT,
      stdio: 'inherit',
    });
  } else {
    execFileSync('git', ['commit', '--allow-empty', '-m', 'chore(venues): batch review index'], {
      cwd: REPO_ROOT,
      stdio: 'inherit',
    });
    console.log('No data changes — opening a review-only batch.');
  }
  execFileSync('git', ['push', '--force', 'origin', BATCH_BRANCH], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
  });

  if (active) {
    // Always-one-active-batch-PR: update the open PR instead of opening a
    // second one; its branch is the same BATCH_BRANCH we just force-pushed.
    await gh(`/issues/${active.number}/comments`, {
      method: 'POST',
      body: JSON.stringify({
        body: `Batch refreshed from the latest proposals; see the updated review index.`,
      }),
    });
    console.log(`Updated active batch PR #${active.number}`);
    return;
  }

  // gh prints progress on stderr and the PR URL on stdout. Print it
  // immediately: a later failure (eg. a backlink comment) must not hide it.
  const prUrl = execFileSync(
    'gh',
    [
      'pr',
      'create',
      '--head',
      BATCH_BRANCH,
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

const mode = process.argv[2] ?? 'refresh';
Promise.resolve(mode === 'open' ? open() : refresh()).catch((err) => {
  console.error(err.message);
  process.exit(1);
});

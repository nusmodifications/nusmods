#!/usr/bin/env node

/**
 * Venue batch PR machinery (#4533).
 *
 * refresh: recompute the batch diff (venues.json + optimiser copy) and the
 *   review index on the checked-out branch, from proposal comments on the
 *   active batch PR plus the tracking-issue queue.
 * open:    run refresh, then open the next batch PR carrying the result
 *   (rollover: the next PR is opened before the current one closes, so
 *   submissions never face a missing PR).
 *
 * Invariants: contested venues are never applied automatically; nothing
 * auto-accepts — a human reviews the index and merges the batch PR.
 *
 * Usage: node scripts/venue-batch.js refresh|open   (needs GITHUB_TOKEN)
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  parseProposalComment,
  groupProposals,
  computePatchedVenues,
  buildBodyIndex,
} = require('../src/utils/venue-batch.js');
const { buildQcNote } = require('../src/utils/venue-qc.js');

const REPO = 'nusmodifications/nusmods';
const API = `https://api.github.com/repos/${REPO}`;
const ACTIVE_LABEL = 'venue-batch-active';
const QUEUE_LABEL = 'venue-batch-queue';
const BATCH_BRANCH = 'venue-batch/next';
const VENUES_PATH = path.join(__dirname, '../src/data/venues.json');
const OPTIMISER_PATH = path.join(__dirname, '../api/optimiser/_constants/venues.json');
const INDEX_PATH = path.join(os.tmpdir(), 'venue-batch-index.md');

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
    headers: { ...headers(), ...(options.headers ?? {}) },
  });
  if (!res.ok) {
    throw new Error(`GitHub API responded with ${res.status} for ${pathname}`);
  }
  return res.json();
}

async function ghPaginated(pathname) {
  const items = [];
  for (let page = 1; page <= 10; page++) {
    const separator = pathname.includes('?') ? '&' : '?';
    const batch = await gh(`${pathname}${separator}per_page=100&page=${page}`);
    if (!Array.isArray(batch)) {
      throw new Error(`expected a JSON array from ${pathname}`);
    }
    items.push(...batch);
    if (batch.length < 100) {
      return items;
    }
  }
  throw new Error(`pagination truncated after 10 pages for ${pathname}`);
}

async function findActiveBatchPr() {
  const issues = await ghPaginated(`/issues?labels=${encodeURIComponent(ACTIVE_LABEL)}&state=open`);
  const prs = issues.filter((issue) => issue.pull_request);
  if (prs.length > 1) {
    console.error(`⚠ ${prs.length} active batch PRs; using #${prs[0].number}`);
  }
  return prs[0] ?? null;
}

async function collectProposals() {
  const sources = [];
  const active = await findActiveBatchPr();
  if (active) {
    sources.push(...(await ghPaginated(`/issues/${active.number}/comments`)));
  }
  const queue = await ghPaginated(`/issues?labels=${encodeURIComponent(QUEUE_LABEL)}&state=open`);
  for (const issue of queue) {
    sources.push(...(await ghPaginated(`/issues/${issue.number}/comments`)));
  }
  return sources.map(parseProposalComment).filter(Boolean);
}

async function refresh() {
  const venues = JSON.parse(fs.readFileSync(VENUES_PATH, 'utf-8'));
  const knownCodes = Object.keys(venues);

  const proposals = await collectProposals();
  const grouped = groupProposals(proposals, knownCodes);
  const { venues: patched, newKeys } = computePatchedVenues(grouped.applied, venues);

  fs.writeFileSync(VENUES_PATH, JSON.stringify(patched, null, 2));
  fs.writeFileSync(OPTIMISER_PATH, JSON.stringify(patched, null, 2));
  fs.writeFileSync(INDEX_PATH, buildBodyIndex(grouped, patched, buildQcNote));

  console.log(
    `applied: ${grouped.applied.size} venue(s), contested: ${grouped.contested.size}, new keys: ${
      newKeys.length || 'none'
    }`,
  );
  for (const [canonical] of grouped.contested) {
    console.error(`⚠ contested, not applied: ${canonical}`);
  }
  console.log(`review index written to ${INDEX_PATH}`);
  return { grouped, patched, newKeys };
}

async function open() {
  await refresh();
  execFileSync('git', ['checkout', '-B', BATCH_BRANCH, 'origin/master'], { stdio: 'inherit' });
  execFileSync(
    'git',
    ['add', 'website/src/data/venues.json', 'website/api/optimiser/_constants/venues.json'],
    { stdio: 'inherit' },
  );
  execFileSync('git', ['commit', '-m', 'chore(venues): batch proposal changes'], {
    stdio: 'inherit',
  });
  execFileSync('git', ['push', '--force', 'origin', BATCH_BRANCH], { stdio: 'inherit' });
  execFileSync(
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
    { stdio: 'inherit' },
  );
}

const mode = process.argv[2] ?? 'refresh';
Promise.resolve(mode === 'open' ? open() : refresh()).catch((err) => {
  console.error(err.message);
  process.exit(1);
});

#!/usr/bin/env node

/**
 * Downloads location update issues from GitHub and applies them to venues.json.
 *
 * Hardening (round-3/4 review): paginated fetches that throw on truncation,
 * pull-request entries skipped, GITHUB_TOKEN honoured (unauthenticated 60/hr
 * dies under pagination), proposals validated through the shared venue-patch
 * module, proposals grouped across issues by canonical venue code, and venues
 * with competing proposals are flagged and skipped instead of auto-resolved.
 */

const path = require('path');
const fs = require('fs');
const {
  canonicalVenueCode,
  validateProposal,
  patchVenueEntry,
} = require('../src/utils/venue-patch.js');

const VENUES_PATH = path.join(__dirname, '../src/data/venues.json');
const ISSUES_URL = 'https://api.github.com/repos/nusmodifications/nusmods/issues';
const PER_PAGE = 100;
const MAX_PAGES = 20;

// Meta-issues carrying the "venue data" label that are tracking/quality issues,
// not venue proposals — never parse corrections out of their comments.
const SKIP_ISSUE_NUMBERS = new Set([4533, 4551]);

/**
 * Returns the last code block from an issue body or comment.
 * @param {string} body
 * @returns {string|undefined}
 */
function getCodeBlock(body) {
  if (typeof body !== 'string') return undefined;
  const lines = body.trim().split('\n');

  const blocks = [];
  let currentBlock = '';
  let inCodeBlock = false;

  lines.forEach((line) => {
    if (line.indexOf('```') === 0) {
      if (inCodeBlock) {
        inCodeBlock = false;
        blocks.push(currentBlock.trim());
        currentBlock = '';
      } else {
        inCodeBlock = true;
      }

      return;
    }

    if (inCodeBlock) {
      currentBlock += `${line}\n`;
    }
  });

  return blocks[blocks.length - 1];
}

function headers() {
  const h = { 'user-agent': 'nusmodifications' };
  if (process.env.GITHUB_TOKEN) {
    h.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }
  return h;
}

async function fetchJson(url) {
  const res = await fetch(url, { headers: headers() });
  if (!res.ok) {
    throw new Error(`GitHub API responded with ${res.status} for ${url}`);
  }
  return res.json();
}

/**
 * Fetches every page of a paginated list, throwing rather than silently
 * truncating (a truncated read would apply a stale proposal as latest).
 */
async function fetchAllPages(baseUrl) {
  const items = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const separator = baseUrl.includes('?') ? '&' : '?';
    const batch = await fetchJson(`${baseUrl}${separator}per_page=${PER_PAGE}&page=${page}`);
    if (!Array.isArray(batch)) {
      throw new Error(`expected a JSON array from ${baseUrl}`);
    }
    items.push(...batch);
    if (batch.length < PER_PAGE) {
      return items;
    }
  }
  throw new Error(`pagination truncated after ${MAX_PAGES} pages for ${baseUrl}`);
}

/**
 * Collects the valid proposals from an issue body and its comments, in
 * chronological order; the latest valid one wins within a single issue.
 * Invalid blocks are logged and skipped, never merged. Provenance (kind,
 * author login, author association) is returned with the winning proposal so
 * the maintainer summary shows who is being applied.
 * @param {string} issueBody
 * @param {{ body: string, login?: string, association?: string }[]} comments
 * @returns {{ proposal: { venue: string, patch: import('../src/utils/venue-patch.js').VenuePatch }, source: { kind: string, login?: string, association?: string } }|null}
 */
function latestProposalFrom(issueBody, comments) {
  let latest = null;
  let latestSource = null;
  const sources = [
    { body: issueBody, kind: 'body' },
    ...comments.map((comment) => ({ ...comment, kind: 'comment' })),
  ];
  for (const { body, kind, login, association } of sources) {
    const codeBlock = getCodeBlock(body);
    if (!codeBlock) continue;

    let parsed;
    try {
      parsed = JSON.parse(`{${codeBlock}}`);
    } catch {
      console.error(`Cannot parse code block as JSON:\n${codeBlock}`);
      continue;
    }

    const proposal = validateProposal(parsed);
    if (!proposal.ok) {
      console.error(`Skipping invalid proposal: ${proposal.error}`);
      continue;
    }
    latest = proposal;
    latestSource = { kind, login, association };
  }
  return latest ? { proposal: latest, source: latestSource } : null;
}

/**
 * Existing venues.json keys that differ only by case (legacy duplicates).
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

async function main() {
  // eslint-disable-next-line import/no-dynamic-require, global-require
  const venues = require(VENUES_PATH);
  const knownCodes = Object.keys(venues);

  const issues = (
    await fetchAllPages(`${ISSUES_URL}?labels=venue data&state=open&direction=asc`)
  ).filter((issue) => !issue.pull_request && !SKIP_ISSUE_NUMBERS.has(issue.number));

  // Group every venue's proposals across issues by canonical code.
  const byVenue = new Map();
  for (const issue of issues) {
    const comments = await fetchAllPages(`${ISSUES_URL}/${issue.number}/comments`);
    const result = latestProposalFrom(
      issue.body,
      comments.map((comment) => ({
        body: comment.body,
        login: comment.user?.login,
        association: comment.author_association,
      })),
    );
    if (!result) continue;

    const canonical = canonicalVenueCode(result.proposal.venue, knownCodes);
    const list = byVenue.get(canonical) ?? [];
    list.push({ issue, ...result });
    byVenue.set(canonical, list);
  }

  const applied = [];
  const contested = [];

  for (const [canonical, list] of byVenue) {
    const distinct = new Map();
    for (const entry of list) {
      const key = JSON.stringify(entry.proposal.patch);
      if (!distinct.has(key)) distinct.set(key, []);
      distinct.get(key).push(entry);
    }

    const issuesForCanonical = list.map((entry) => entry.issue.number);

    if (distinct.size !== 1) {
      contested.push([canonical, issuesForCanonical, [...distinct.keys()]]);
      continue;
    }

    const entries = distinct.values().next().value;
    const venue = entries[0].proposal.venue;
    const existingKey = knownCodes.find((key) => key.toLowerCase() === canonical.toLowerCase());
    const targetKey = existingKey ?? venue;

    venues[targetKey] = patchVenueEntry(venues[targetKey], entries[0].proposal.patch);
    applied.push([
      issuesForCanonical,
      targetKey,
      entries[0].source,
      entries[0].proposal.patch,
      existingKey === undefined,
    ]);
  }

  if (applied.length) {
    console.log(
      applied
        .map(([numbers, venue, source, patch, isNew]) => {
          const who = source.login
            ? ` (via ${source.kind} by @${source.login}, ${source.association ?? 'unknown'})`
            : ` (via ${source.kind})`;
          const flag = isNew ? ' ⚠ new venue code, not in venues.json' : '';
          return `Closes ${numbers.map((n) => `#${n}`).join(' #')} - ${venue}${who}${flag}\n  patch: ${JSON.stringify(patch)}`;
        })
        .join('\n'),
    );
  }
  for (const [canonical, numbers, patches] of contested) {
    console.error(
      `⚠ ${patches.length} competing proposals for ${canonical} (issues ${numbers
        .map((n) => `#${n}`)
        .join(', ')}) — not applied; maintainer to select:\n${patches
        .map((patch) => `  ${patch}`)
        .join('\n')}`,
    );
  }
  const dupGroups = caseVariantDuplicateGroups(venues);
  if (dupGroups.length) {
    console.error(
      `⚠ pre-existing case-variant duplicate venue keys:\n${dupGroups
        .map((group) => `  ${group.join(' / ')}`)
        .join('\n')}`,
    );
  }

  fs.writeFileSync(VENUES_PATH, JSON.stringify(venues, null, 2));
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}

module.exports = { getCodeBlock, latestProposalFrom, caseVariantDuplicateGroups, fetchAllPages };

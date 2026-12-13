#!/usr/bin/env node

const path = require('path');
const fs = require('fs');
const last = require('lodash/last');

const VENUES_PATH = path.join(__dirname, '../src/data/venues.json');

/**
 * Downloads location update issues from GitHub and allows for easy
 * copy pasting into venues.json
 */

const ISSUES_URL = 'https://api.github.com/repos/nusmodifications/nusmods/issues';

/**
 * Returns the last code block from the issue
 */
function getCodeBlock(body) {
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

  return last(blocks);
}

/**
 * Returns the latest valid proposal across an issue body and its comments,
 * in chronological order (GitHub lists comments oldest first). The
 * venue-feedback endpoint routes repeat submissions for a venue to comments
 * on the existing issue, so the body alone can be a stale correction.
 * Throws when the comments cannot be fetched, so a flaky lookup never
 * silently applies a stale proposal.
 */
async function latestProposal(issue) {
  const commentsRes = await fetch(`${ISSUES_URL}/${issue.number}/comments`, {
    headers: {
      'user-agent': 'nusmodifications',
    },
  });

  if (!commentsRes.ok) {
    throw new Error(`Could not fetch comments for #${issue.number}: ${commentsRes.status}`);
  }

  const comments = await commentsRes.json();
  const bodies = [issue.body, ...comments.map((comment) => comment.body)];

  let proposal = null;
  let fromComment = false;

  bodies.forEach((body, index) => {
    const codeBlock = getCodeBlock(body);
    if (!codeBlock) {
      return;
    }

    try {
      proposal = JSON.parse(`{${codeBlock}}`);
      fromComment = index > 0;
    } catch (e) {
      console.error(`Cannot parse\n${codeBlock}\nas JSON`);
    }
  });

  return { proposal, fromComment };
}

async function downloadIssues() {
  // eslint-disable-next-line import/no-dynamic-require, global-require
  let venues = require(VENUES_PATH);

  const url = new URL(ISSUES_URL);
  url.searchParams.append('labels', 'venue data');
  url.searchParams.append('state', 'open');
  url.searchParams.append('direction', 'asc');

  const res = await fetch(url, {
    headers: {
      'user-agent': 'nusmodifications',
    },
  });

  const issues = await res.json();

  const issuesFound = [];
  for (const issue of issues) {
    let proposal;
    let fromComment;

    try {
      ({ proposal, fromComment } = await latestProposal(issue));
    } catch (err) {
      console.error(err.message);
      continue;
    }

    if (!proposal) {
      console.error(`Issue #${issue.number}: no parseable proposal`);
      continue;
    }

    issuesFound.push([issue.number, Object.keys(proposal)[0], fromComment]);
    venues = { ...venues, ...proposal };
  }

  console.log(
    issuesFound
      .map(
        ([id, venue, fromComment]) =>
          `Closes #${id} - ${venue}${fromComment ? ' (proposal from comment)' : ''}`,
      )
      .join('\n'),
  );
  console.log();

  fs.writeFileSync(VENUES_PATH, JSON.stringify(venues, null, 2));
}

downloadIssues();

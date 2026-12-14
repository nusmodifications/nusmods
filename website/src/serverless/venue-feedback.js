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

const { canonicalVenueCode, validateSubmission } = require('../utils/venue-patch.js');
const { PROPOSAL_MARKER, parseProposalComment } = require('../utils/venue-batch.js');
const venuesJson = require('../data/venues.json');

const REPO = 'nusmodifications/nusmods';
const API = `https://api.github.com/repos/${REPO}`;
const ACTIVE_LABEL = 'venue-batch-active';
const QUEUE_LABEL = 'venue-batch-queue';
const QUEUE_ISSUE_TITLE = 'Venue batch queue';

function headers() {
  if (!process.env.GITHUB_API_TOKEN) {
    throw new Error('GITHUB_API_TOKEN is required');
  }
  return {
    Authorization: `Bearer ${process.env.GITHUB_API_TOKEN}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'nusmods-venue-feedback',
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
  return issues.find((issue) => issue.pull_request) ?? null;
}

async function findQueueIssue() {
  const issues = await ghPaginated(`/issues?labels=${encodeURIComponent(QUEUE_LABEL)}&state=open`);
  return issues.find((issue) => !issue.pull_request) ?? null;
}

async function createQueueIssue() {
  return gh('/issues', {
    method: 'POST',
    body: JSON.stringify({
      title: QUEUE_ISSUE_TITLE,
      labels: [QUEUE_LABEL],
      body: 'Proposals posted here are picked up by the next venue batch PR.',
    }),
  });
}

/**
 * Builds the marked proposal comment body for a submission.
 * @param {{ venue: string, roomName?: string, floor?: number, latitude?: number, longitude?: number }} submission
 * @returns {string}
 */
function proposalCommentBody(submission) {
  const patch = {};
  if (submission.roomName !== undefined) {
    patch.roomName = submission.roomName;
  }
  if (submission.floor !== undefined) {
    patch.floor = submission.floor;
  }
  if (submission.latitude !== undefined) {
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

/** @type {import('./handler').Handler} */
async function postVenueFeedback(req, res) {
  const validation = validateSubmission(req.body);
  if (!validation.valid) {
    res.status(400).json({ error: validation.error });
    return;
  }

  const active = await findActiveBatchPr();
  const queued = !active;
  const target = active ?? (await findQueueIssue()) ?? (await createQueueIssue());

  await gh(`/issues/${target.number}/comments`, {
    method: 'POST',
    body: JSON.stringify({ body: proposalCommentBody(validation.submission) }),
  });

  res.status(202).json({
    message: queued
      ? 'Queued for the next venue batch — a maintainer will open it shortly.'
      : 'Recorded on the active venue batch for maintainer review.',
    queued,
  });
}

/** @type {import('./handler').Handler} */
async function getVenueProposals(req, res) {
  const venue = req.query.venue;
  if (typeof venue !== 'string' || venue.length === 0 || venue.length > 40) {
    res.status(400).json({ error: 'venue query parameter is required' });
    return;
  }

  const knownCodes = Object.keys(venuesJson);
  const canonical = canonicalVenueCode(venue, knownCodes);

  const sources = [];
  const active = await findActiveBatchPr();
  if (active) {
    sources.push(...(await ghPaginated(`/issues/${active.number}/comments`)));
  }
  const queue = await ghPaginated(`/issues?labels=${encodeURIComponent(QUEUE_LABEL)}&state=open`);
  for (const issue of queue) {
    sources.push(...(await ghPaginated(`/issues/${issue.number}/comments`)));
  }

  const proposals = sources
    .map(parseProposalComment)
    .filter((proposal) => proposal !== null)
    .filter((proposal) => canonicalVenueCode(proposal.venue, knownCodes) === canonical)
    .map((proposal) => ({
      venue: proposal.venue,
      patch: proposal.patch,
      author: proposal.source.login ?? null,
      association: proposal.source.association ?? null,
      url: proposal.source.url ?? null,
    }));

  res.json({ proposals });
}

module.exports = {
  postVenueFeedback,
  getVenueProposals,
  proposalCommentBody,
  findActiveBatchPr,
};

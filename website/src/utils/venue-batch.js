/**
 * Core logic for the venue batch PR flow (#4533): parse proposal comments,
 * group them by canonical venue code, decide what may go into the batch diff,
 * and render the review index the maintainer verifies against NUS sources.
 *
 * Invariants (from the converged plan):
 * - Contested venues (more than one distinct proposal) are NEVER applied
 *   automatically; they are listed for the maintainer to select.
 * - Nothing auto-accepts: the batch PR is prepared here, a human merges it.
 * - Applied patches are field-level (venue-patch.patchVenueEntry), so unknown
 *   keys on existing entries survive.
 */

const { canonicalVenueCode, validateProposal, patchVenueEntry } = require('./venue-patch.js');

// Proposal comments carry a machine-readable marker so the batch script can
// tell proposals apart from ordinary conversation and queue noise.
const PROPOSAL_MARKER = '<!-- venue-proposal v1 -->';

/**
 * Extracts the first fenced code block from a string, or undefined.
 * @param {string} text
 * @returns {string|undefined}
 */
function getCodeBlock(text) {
  if (typeof text !== 'string') return undefined;
  const lines = text.trim().split('\n');
  const blocks = [];
  let currentBlock = '';
  let inCodeBlock = false;
  for (const line of lines) {
    if (line.indexOf('```') === 0) {
      if (inCodeBlock) {
        inCodeBlock = false;
        blocks.push(currentBlock.trim());
        currentBlock = '';
      } else {
        inCodeBlock = true;
      }
      continue;
    }
    if (inCodeBlock) {
      currentBlock += `${line}\n`;
    }
  }
  return blocks[0];
}

/**
 * Parses one GitHub comment into a proposal, or null when the comment is not
 * a marked, valid proposal. The fenced block carries the full single-venue
 * object (`{"COM1-B108": {...}}`), unlike the issue-body format which omits
 * the outer braces.
 * @param {unknown} comment
 * @returns {{ venue: string, patch: object, source: { login?: string, association?: string, url?: string } }|null}
 */
function parseProposalComment(comment) {
  if (typeof comment !== 'object' || comment === null) {
    return null;
  }
  const body = comment.body;
  if (typeof body !== 'string' || !body.includes(PROPOSAL_MARKER)) {
    return null;
  }
  const codeBlock = getCodeBlock(body);
  if (!codeBlock) return null;

  let parsed;
  try {
    parsed = JSON.parse(codeBlock);
  } catch {
    return null;
  }

  const proposal = validateProposal(parsed);
  if (!proposal.ok) return null;

  return {
    venue: proposal.venue,
    patch: proposal.patch,
    source: {
      login: comment.user?.login,
      association: comment.author_association,
      url: comment.html_url,
    },
  };
}

/**
 * One-off migration parser (#4533 cutover): extracts the proposed venue
 * object from a legacy `venue data` issue body. Legacy bodies carry fenced
 * blocks where the LAST one is the proposal (`"VENUE": {...}`, no outer
 * braces). Kept only so the first batch PR can carry over open corrections;
 * remove once no legacy issues remain open.
 * @param {unknown} body
 * @returns {{ venue: string, patch: object }|null}
 */
function parseLegacyIssueProposal(body) {
  if (typeof body !== 'string') return null;
  const blocks = [];
  let currentBlock = '';
  let inCodeBlock = false;
  for (const line of body.trim().split('\n')) {
    if (line.indexOf('```') === 0) {
      if (inCodeBlock) {
        inCodeBlock = false;
        blocks.push(currentBlock.trim());
        currentBlock = '';
      } else {
        inCodeBlock = true;
      }
      continue;
    }
    if (inCodeBlock) {
      currentBlock += `${line}\n`;
    }
  }
  const last = blocks[blocks.length - 1];
  if (!last) return null;

  let parsed;
  try {
    parsed = JSON.parse(`{${last}}`);
  } catch {
    return null;
  }
  const proposal = validateProposal(parsed);
  if (!proposal.ok) return null;
  return { venue: proposal.venue, patch: proposal.patch };
}

/**
 * Groups proposals by canonical venue code and splits them into what may be
 * applied (exactly one distinct patch per venue) and what is contested
 * (more than one distinct patch — maintainer selects, never auto-applied).
 * @param {{ venue: string, patch: object, source: object }[]} proposals chronological
 * @param {string[]} knownVenueCodes keys of the current venues.json
 * @returns {{ applied: Map<string, { venue: string, patch: object, sources: object[] }>, contested: Map<string, { venue: string, patch: object, source: object }[]> }}
 */
function groupProposals(proposals, knownVenueCodes) {
  const byVenue = new Map();
  for (const proposal of proposals) {
    const canonical = canonicalVenueCode(proposal.venue, knownVenueCodes);
    const list = byVenue.get(canonical) ?? [];
    list.push(proposal);
    byVenue.set(canonical, list);
  }

  const applied = new Map();
  const contested = new Map();
  for (const [canonical, list] of byVenue) {
    const distinct = new Map();
    for (const proposal of list) {
      const key = JSON.stringify(proposal.patch);
      if (!distinct.has(key)) distinct.set(key, []);
      distinct.get(key).push(proposal);
    }

    if (distinct.size === 1) {
      const group = distinct.values().next().value;
      applied.set(canonical, {
        venue: group[0].venue,
        patch: group[0].patch,
        sources: group.map((proposal) => proposal.source),
      });
    } else {
      contested.set(
        canonical,
        list.map(({ venue, patch, source }) => ({ venue, patch, source })),
      );
    }
  }

  return { applied, contested };
}

/**
 * Computes the patched venues map for the batch diff: field-level merges over
 * the current entries; unknown venues are appended under their proposed code.
 * @param {Map<string, { venue: string, patch: object }>} applied
 * @param {Record<string, object>} venues current venues.json contents
 * @returns {{ venues: Record<string, object>, newKeys: string[] }}
 */
function computePatchedVenues(applied, venues) {
  const next = { ...venues };
  const newKeys = [];
  for (const [canonical, entry] of applied) {
    const existingKey = Object.keys(venues).find(
      (key) => key.toLowerCase() === canonical.toLowerCase(),
    );
    if (existingKey === undefined) {
      newKeys.push(entry.venue);
    }
    next[existingKey ?? entry.venue] = patchVenueEntry(
      venues[existingKey ?? entry.venue],
      entry.patch,
    );
  }
  return { venues: next, newKeys };
}

/**
 * Renders the review index for the batch PR body: one section per venue with
 * provenance and the applied patch (or the contested options) plus a map
 * link, so the maintainer's verify-against-source pass is one screen.
 * @param {ReturnType<typeof groupProposals>} grouped
 * @param {Record<string, object>} venues
 * @param {{ venue: string, patch: object, issueNumber: number, issueUrl: string, author?: string }[]} legacy open corrections from the pre-batch flow, carried over for manual review (never applied automatically)
 * @returns {string}
 */
function buildBodyIndex(grouped, venues, legacy = []) {
  const lines = ['## Venue batch review index', ''];
  lines.push(
    'Each proposal below must be verified against NUS sources or an independent',
    'campus map before the merge (the #4604 operating rule). Contested venues',
    'are NOT applied — select or defer them in review.',
    '',
  );

  for (const [canonical, entry] of grouped.applied) {
    lines.push(`### ${canonical}`);
    for (const source of entry.sources) {
      lines.push(
        `- proposed by @${source.login ?? 'unknown'} (${source.association ?? 'unknown'})`,
      );
    }
    lines.push(`- patch: ${JSON.stringify(entry.patch)}`);
    if (entry.patch.location) {
      const { x, y } = entry.patch.location;
      lines.push(`- map: https://www.openstreetmap.org/?mlat=${y}&mlon=${x}#map=19/${y}/${x}`);
    }
    lines.push('');
  }

  for (const [canonical, entries] of grouped.contested) {
    lines.push(`### ${canonical} — CONTESTED (not applied)`);
    entries.forEach((entry, index) => {
      lines.push(
        `${index + 1}. @${entry.source.login ?? 'unknown'} (${entry.source.association ?? 'unknown'}): ${JSON.stringify(entry.patch)}`,
      );
    });
    lines.push('');
  }

  if (legacy.length > 0) {
    lines.push('### Carried over from open venue-data issues (not applied)');
    lines.push(
      'These predate the batch flow. Verify against NUS sources; if correct,',
      're-submit through the venue form or apply manually in review.',
      '',
    );
    for (const entry of legacy) {
      lines.push(
        `- ${entry.venue}: ${JSON.stringify(entry.patch)} — [#${entry.issueNumber}](${entry.issueUrl}) by @${entry.author ?? 'unknown'}`,
      );
    }
    lines.push('');
  }

  if (!grouped.applied.size && !grouped.contested.size && legacy.length === 0) {
    lines.push('_No pending proposals._');
  }
  return lines.join('\n');
}

module.exports = {
  PROPOSAL_MARKER,
  getCodeBlock,
  parseLegacyIssueProposal,
  parseProposalComment,
  groupProposals,
  computePatchedVenues,
  buildBodyIndex,
};

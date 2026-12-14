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

const {
  canonicalVenueCode,
  validateProposal,
  patchVenueEntry,
  caseVariantDuplicateGroups,
} = require('./venue-patch.js');

// Proposal comments carry a machine-readable marker so the batch script can
// tell proposals apart from ordinary conversation and queue noise.
const PROPOSAL_MARKER = '<!-- venue-proposal v1 -->';
// Appended by the batch script once a proposal is resolved (already present
// in venues.json): resolved comments are skipped everywhere — refresh,
// carry-forward and the form's existing-proposal list — so a correction that
// was merged (even by hand, then superseded by a later one) can never
// resurface and revert it.
const PROPOSAL_RESOLVED_MARKER = '<!-- venue-proposal-resolved -->';

/**
 * Order-insensitive canonicalisation of a value for identity comparison:
 * objects compare by sorted keys, so { x, y } and { y, x } pins are the same
 * proposal. Used for contest detection (JSON.stringify alone would treat
 * differently-ordered but equivalent patches as distinct).
 * @param {unknown} value
 * @returns {string}
 */
function stableKey(value) {
  if (Array.isArray(value)) {
    return `[${value.map(stableKey).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableKey(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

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
 * True when the body carries the resolution marker: either as a STANDALONE
 * line outside any fenced code block, or as the final line of `open`'s
 * stamp shape — the last non-empty line, preceded by the blank separator
 * that `open` always writes ("\n\n" + marker). The final-line rule covers
 * hand-authored bodies whose stray unclosed fence would otherwise shadow
 * the outside-a-fence check and make the stamp invisible (infinite
 * re-stamping); requiring the blank separator keeps a quoted EXAMPLE of
 * the marker (text, opening fence, bare marker) from being mistaken for
 * one. Checking `includes` on the whole body would be worst of all: a room
 * name containing the marker (validation allows arbitrary printable text)
 * would masquerade as resolution and silently swallow the proposal.
 * @param {string} body
 * @returns {boolean}
 */
function hasStandaloneResolvedMarker(body) {
  const lines = body.split('\n');
  let inCodeBlock = false;
  for (const rawLine of lines) {
    if (rawLine.indexOf('```') === 0) {
      inCodeBlock = !inCodeBlock;
      continue;
    }
    if (!inCodeBlock && rawLine.trim() === PROPOSAL_RESOLVED_MARKER) {
      return true;
    }
  }

  let lastIndex = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].trim() !== '') {
      lastIndex = i;
      break;
    }
  }
  if (lastIndex <= 0) {
    return false;
  }
  return lines[lastIndex].trim() === PROPOSAL_RESOLVED_MARKER && lines[lastIndex - 1].trim() === '';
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
  if (hasStandaloneResolvedMarker(body)) {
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
      id: comment.id,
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
      const key = stableKey(proposal.patch);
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
 * Routes proposals for venues with legacy case-variant duplicate keys (eg.
 * both i3-0344 and I3-0344 in venues.json) into the contested list: there is
 * no safe way to pick which key a correction targets, so a human decides.
 * @param {ReturnType<typeof groupProposals>} grouped
 * @param {Record<string, object>} venues
 * @returns {ReturnType<typeof groupProposals>}
 */
function routeCaseAmbiguous(grouped, venues) {
  const ambiguous = new Set(
    caseVariantDuplicateGroups(venues)
      .flat()
      .map((key) => key.toLowerCase()),
  );
  if (ambiguous.size === 0) {
    return grouped;
  }

  const applied = new Map();
  const contested = new Map(grouped.contested);
  for (const [canonical, entry] of grouped.applied) {
    if (!ambiguous.has(canonical.toLowerCase())) {
      applied.set(canonical, entry);
      continue;
    }
    const list = contested.get(canonical) ?? [];
    for (const source of entry.sources) {
      list.push({ venue: entry.venue, patch: entry.patch, source });
    }
    contested.set(canonical, list);
  }
  return { applied, contested };
}

/**
 * Computes the patched venues map for the batch diff: field-level merges over
 * the current entries; unknown venues are appended under their proposed code.
 * A proposal for an unknown venue without a roomName cannot form a valid
 * venues.json entry (roomName is required by the Venue type and read
 * unguarded by venue search), so it is reported as incomplete instead of
 * applied. Partial patches against complete existing entries are fine.
 * @param {Map<string, { venue: string, patch: object }>} applied
 * @param {Record<string, object>} venues current venues.json contents
 * @returns {{ venues: Record<string, object>, newKeys: string[], incomplete: { canonical: string, venue: string, patch: object }[] }}
 */
function computePatchedVenues(applied, venues) {
  const next = { ...venues };
  const newKeys = [];
  const incomplete = [];
  for (const [canonical, entry] of applied) {
    const existingKey =
      venues[canonical] !== undefined
        ? canonical
        : Object.keys(venues).find((key) => key.toLowerCase() === canonical.toLowerCase());
    if (existingKey === undefined) {
      if (entry.patch.roomName === undefined) {
        // canonical rides along so callers can drop the entry from the
        // applied set — an incomplete proposal must not also count as applied.
        incomplete.push({ canonical, venue: entry.venue, patch: entry.patch });
        continue;
      }
      newKeys.push(entry.venue);
    }
    next[existingKey ?? entry.venue] = patchVenueEntry(
      venues[existingKey ?? entry.venue],
      entry.patch,
    );
  }
  return { venues: next, newKeys, incomplete };
}

/**
 * Renders the review index for the batch PR body: one section per venue with
 * provenance and the applied patch (or the contested options) plus a map
 * link, so the maintainer's verify-against-source pass is one screen.
 * @param {ReturnType<typeof groupProposals>} grouped
 * @param {Record<string, object>} venues
 * @param {{ legacy?: { venue: string, patch: object, issueNumber: number, issueUrl: string, author?: string }[], incomplete?: { venue: string, patch: object }[] }} [extras] open corrections from the pre-batch flow and incomplete new-venue proposals, both carried over for manual review (never applied automatically)
 * @returns {string}
 */
function buildBodyIndex(grouped, venues, extras = {}) {
  const { legacy = [], incomplete = [] } = extras;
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

  if (incomplete.length > 0) {
    lines.push('### Incomplete proposals (not applied)');
    lines.push(
      'These target venues not yet in venues.json but carry no room name, so',
      'they cannot form a valid entry. Ask the reporter for a room name.',
      '',
    );
    for (const entry of incomplete) {
      lines.push(`- ${entry.venue}: ${JSON.stringify(entry.patch)}`);
    }
    lines.push('');
  }

  const duplicateGroups = caseVariantDuplicateGroups(venues);
  if (duplicateGroups.length > 0) {
    lines.push('### Legacy case-variant duplicate keys (manual attention)');
    lines.push(
      'venues.json holds these keys with different casing; proposals touching',
      'them are listed as contested. Merge the duplicates manually.',
      '',
    );
    for (const group of duplicateGroups) {
      lines.push(`- ${group.join(' / ')}`);
    }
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

  if (
    !grouped.applied.size &&
    !grouped.contested.size &&
    legacy.length === 0 &&
    incomplete.length === 0
  ) {
    lines.push('_No pending proposals._');
  }
  return lines.join('\n');
}

/**
 * Staged file names that are NOT batch data files. `open` refuses to commit
 * when this is non-empty, so unrelated staged work can never ride into the
 * public batch branch. Pure so the guarantee is unit-testable.
 * @param {string[]} staged repo-relative paths currently staged
 * @param {string[]} allowed the only paths a batch commit may contain
 * @returns {string[]} the unexpected paths
 */
function unexpectedStagedFiles(staged, allowed) {
  return staged.filter((file) => !allowed.includes(file));
}

/**
 * Parses `gh pr view --json headRefName,isCrossRepository,baseRefName`
 * output. gh prints a single object for `pr view` (an array for `pr list`);
 * accept both so a shape change cannot take `open` down, and return null
 * for anything unusable. Pure so the CLI parsing is unit-testable.
 * @param {string} json
 * @returns {{ headRefName: string, isCrossRepository: boolean, baseRefName: string }|null}
 */
function parsePrHeadInfo(json) {
  let parsed;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  const info = Array.isArray(parsed) ? parsed[0] : parsed;
  if (info === null || typeof info !== 'object') {
    return null;
  }
  return {
    headRefName: info.headRefName,
    isCrossRepository: info.isCrossRepository === true,
    baseRefName: info.baseRefName,
  };
}

/**
 * Decides whether the active batch PR's head branch is safe to force-push
 * from this repo: same-repo PRs only, and never master or the PR's own base
 * (a head that IS the base would rewrite it). A fork PR's branch lives in
 * the fork — pushing it to origin would silently miss the PR (or worse,
 * target a same-named origin branch). Pure so the guard is unit-testable.
 * @param {{ headRefName: string, isCrossRepository: boolean, baseRefName?: string }} pr
 * @returns {{ ok: true, branch: string } | { ok: false, reason: string }}
 */
function batchPrPushTarget(pr) {
  if (pr.isCrossRepository) {
    return {
      ok: false,
      reason: 'the active batch PR comes from a fork — close it and run open again',
    };
  }
  if (pr.headRefName === 'master') {
    return {
      ok: false,
      reason: 'the active batch PR heads master — refusing to rewrite the default branch',
    };
  }
  if (pr.baseRefName !== undefined && pr.headRefName === pr.baseRefName) {
    return {
      ok: false,
      reason: `the active batch PR heads its own base (${pr.baseRefName}) — refusing`,
    };
  }
  return { ok: true, branch: pr.headRefName };
}

/**
 * True when the proposal's patch is already fully present in the venues data
 * (eg. a queued correction that was merged by hand in the meantime). Such
 * proposals never apply, never contest, and are hidden from the form's
 * existing-proposal list; `open` marks their comments resolved. Exact key
 * first, mirroring canonicalVenueCode: a case-variant duplicate must not be
 * judged against the wrong twin. Shared by the batch script and the intake
 * endpoint so the two agree on what is already done.
 * @param {{ venue: string, patch: Record<string, unknown> }} proposal
 * @param {Record<string, any>} venues
 * @returns {boolean}
 */
function isSatisfiedByBaseline(proposal, venues) {
  const key =
    venues[proposal.venue] !== undefined
      ? proposal.venue
      : Object.keys(venues).find((venue) => venue.toLowerCase() === proposal.venue.toLowerCase());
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

/**
 * Decides what `open` does with a re-fetched comment when marking resolved
 * proposals: stamp only when the CURRENT body is still a valid proposal AND
 * still fully satisfied by the baseline. An author's edit between scan and
 * mark (the comment no longer parses, lost its marker, or now proposes
 * something else) yields "skip" — the proposal stays pending. Pure, so the
 * orchestration's safety rules are unit-testable; the caller does the GET
 * and PATCH around it.
 * @param {{ body?: unknown }|null} freshComment the comment as just fetched
 * @param {Record<string, any>} venues baseline venues.json contents
 * @returns {{ action: 'stamp', body: string } | { action: 'skip' }}
 */
function resolutionDecision(freshComment, venues) {
  const body = freshComment?.body;
  if (typeof body !== 'string' || hasStandaloneResolvedMarker(body)) {
    return { action: 'skip' };
  }
  const parsed = parseProposalComment(freshComment);
  if (parsed === null || !isSatisfiedByBaseline(parsed, venues)) {
    return { action: 'skip' };
  }
  return { action: 'stamp', body };
}

module.exports = {
  PROPOSAL_MARKER,
  PROPOSAL_RESOLVED_MARKER,
  getCodeBlock,
  hasStandaloneResolvedMarker,
  stableKey,
  parseLegacyIssueProposal,
  parseProposalComment,
  parsePrHeadInfo,
  groupProposals,
  routeCaseAmbiguous,
  computePatchedVenues,
  buildBodyIndex,
  unexpectedStagedFiles,
  batchPrPushTarget,
  isSatisfiedByBaseline,
  resolutionDecision,
};

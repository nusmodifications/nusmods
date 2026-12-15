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

import { createHash } from 'crypto';
import {
  canonicalVenueCode,
  validateProposal,
  patchVenueEntry,
  caseVariantDuplicateGroups,
} from './venue-patch';
import type { VenueEntry, VenuePatch } from './venue-patch';

// Proposal comments carry a machine-readable marker so the batch script can
// tell proposals apart from ordinary conversation and queue noise.
export const PROPOSAL_MARKER = '<!-- venue-proposal v1 -->';

export type ProposalSource = {
  id?: number;
  login?: string;
  association?: string;
  url?: string;
};

export type ParsedProposal = {
  venue: string;
  patch: VenuePatch;
  source: ProposalSource;
};

export type AppliedGroup = {
  venue: string;
  patch: VenuePatch;
  sources: ProposalSource[];
};

export type ContestedEntry = {
  venue: string;
  patch: VenuePatch;
  source: ProposalSource;
};

export type GroupedProposals = {
  applied: Map<string, AppliedGroup>;
  contested: Map<string, ContestedEntry[]>;
};

export type LegacyProposal = {
  venue: string;
  patch: VenuePatch;
  issueNumber: number;
  issueUrl: string;
  author?: string;
  /** Comment that supplied the patch, when it did not come from the body. */
  sourceUrl?: string;
};

export type IncompleteProposal = {
  canonical: string;
  venue: string;
  patch: VenuePatch;
};

export type PrHeadInfo = {
  headRefName: string;
  isCrossRepository: boolean;
  baseRefName: string;
};

export type ResolutionDecision = { action: 'stamp'; body: string } | { action: 'skip' };

export const REVIEW_INDEX_HEADER = '## Venue batch review index';

/**
 * Order-insensitive canonicalisation of a value for identity comparison:
 * objects compare by sorted keys, so { x, y } and { y, x } pins are the same
 * proposal. Used for contest detection (JSON.stringify alone would treat
 * differently-ordered but equivalent patches as distinct).
 */
export function stableKey(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableKey).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableKey(record[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * How many of the most recent labeled batch PRs (any state) the batch scan
 * and the form's proposal list both read: one constant, two consumers, so
 * the form can never show a different proposal set than the batch applies.
 */
export const MAX_BATCH_PRS_READ = 10;

/** Pagination guard shared by both GitHub readers (50 pages x 100). */
export const GH_MAX_PAGES = 50;

/**
 * All fenced code blocks in a string, in order. One fence state machine for
 * every consumer (first block = comment proposal, last block = legacy issue
 * proposal) so fence-handling changes cannot desync proposal parsing.
 */
export function fencedBlocks(text: string): string[] {
  const lines = text.split('\n');
  const blocks: string[] = [];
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
  return blocks;
}

/** Extracts the first fenced code block from a string, or undefined. */
export function getCodeBlock(text: unknown): string | undefined {
  if (typeof text !== 'string') return undefined;
  return fencedBlocks(text.trim())[0];
}

export const RESOLVED_LEDGER_MARKER = '<!-- venue-batch-resolved-ledger -->';

export type ResolvedLedgerEntry = { id: number; digest: string };

/**
 * Resolution identity: a fixed-length digest over the FULL validated
 * proposal — canonical venue AND patch. The venue canonicalises against the
 * CURRENT venues.json when possible, so legacy case-variant duplicate keys
 * (i3-0344 vs I3-0344) stay distinct instead of being conflated by blanket
 * upper-casing; unknown venues upper-case consistently across reporters.
 * Fixed-length so the ledger body stays small and its JSON can never contain
 * backticks or marker text that would corrupt serialization.
 *
 * knownVenueCodes is REQUIRED: every writer and reader must canonicalise the
 * venue the same way, and the exact-match-first rule is what keeps duplicate
 * keys distinct. Residual: the intake endpoint canonicalises against its
 * bundled venues.json while the batch script uses origin/master — during a
 * deploy lag these can disagree, which only ever makes a resolved proposal
 * reappear as pending (fail-open), never hides one.
 *
 * The digest format changed from stableKey(patch) (council batch 3) to this
 * sha256 before the flow ever ran against the repository — no queue issues
 * existed at the change, so there is no legacy-format ledger to migrate.
 */
export function resolutionDigest(
  venue: string,
  patch: VenuePatch,
  knownVenueCodes: string[],
): string {
  return createHash('sha256')
    .update(`${canonicalVenueCode(venue, knownVenueCodes)}|${stableKey(patch)}`)
    .digest('hex');
}

/**
 * Resolution ledger: records which proposal comments were already reflected
 * in venues.json, as comment id + resolution digest. Stored on OUR queue
 * issue body (line-anchored marker + fenced JSON block), never on the
 * author's comment — editing authors' comments is inherently clobber-prone.
 *
 * Entries are append-only per (id, digest): resolving A, editing to B,
 * resolving B and restoring A keeps ALL three records, so no previously
 * resolved content can resurface and revert a later correction. A digest
 * that no longer matches the comment's current content means the author
 * edited it: the proposal resurfaces as pending and is re-evaluated.
 */
function ledgerBlockLines(entries: ResolvedLedgerEntry[]): string[] {
  return [RESOLVED_LEDGER_MARKER, '```json', JSON.stringify(entries, null, 2), '```'];
}

type LedgerSpan = { marker: number; open: number; close: number };

/**
 * Every marker+fence span in the body. The writer's exact block lines are
 * required — the marker, an opening fence on the very next line reading
 * ```json, and a closing fence reading ``` — compared after removing only a
 * terminal \r (CRLF compatibility). Indentation or trailing whitespace on
 * any block line makes it distinguishable from writer output: foreign
 * content, never consumed. A marker followed by anything else is prose, not
 * a ledger block: no unbounded fence search, no consuming nested or
 * unrelated fences. Duplicate or malformed blocks can still exist (hand
 * edits, interrupted writes): parsing MERGES all parseable ones so no
 * history is discarded, and writing consolidates them surgically — see
 * withResolvedLedgerEntry.
 */
function findLedgerSpans(lines: string[]): LedgerSpan[] {
  // Writer output uses exact lines; only a terminal \r (CRLF) is tolerated.
  const stripCR = (line: string) => line.replace(/\r$/, '');
  const isMarker = (line: string) => stripCR(line) === RESOLVED_LEDGER_MARKER;
  const isOpeningFence = (line: string) => stripCR(line) === '```json';
  const isClosingFence = (line: string) => stripCR(line) === '```';
  const spans: LedgerSpan[] = [];
  for (let marker = 0; marker < lines.length; marker++) {
    if (!isMarker(lines[marker])) continue;
    // Orphan marker (next line is not the writer's opening fence): carries
    // no block; the writer drops just the marker line.
    if (marker + 1 >= lines.length || !isOpeningFence(lines[marker + 1])) {
      spans.push({ marker, open: -1, close: -1 });
      continue;
    }
    const open = marker + 1;
    const close = lines.findIndex((line, index) => index > open && isClosingFence(line));
    spans.push({ marker, open, close });
  }
  return spans;
}

/**
 * Entries of a span, or null when the span is NOT our ledger block.
 *
 * A block is OURS iff it yields at least one valid WRITER-SHAPED entry: a
 * nonempty JSON array with a positive safe-integer comment id and a 64-char
 * lowercase-hex digest (exactly what resolutionDigest emits). Recovered
 * entries are normalized to { id, digest }: extra keys on an element never
 * ride into the canonical block. Corrupt elements beside valid ones (a stray
 * null, a hand-edit slip) are corruption: the reader recovers the valid
 * records — a dropped resolution would reactivate a superseded proposal —
 * and the writer drops the corrupt elements when it consolidates the block.
 *
 * ZERO valid entries makes the block foreign content (empty array, [1,2],
 * {"id":1,"digest":"example"}, unparseable JSON): it is preserved untouched,
 * never consumed. A genuinely ledger-shaped foreign block remains inherently
 * indistinguishable — the accepted limit of body-based ledgers.
 */
function ledgerEntriesOf(lines: string[], span: LedgerSpan): ResolvedLedgerEntry[] | null {
  if (span.open === -1 || span.close === -1) return null;
  try {
    const parsed = JSON.parse(lines.slice(span.open + 1, span.close).join('\n')) as unknown;
    if (!Array.isArray(parsed) || parsed.length === 0) return null;
    const entries = parsed
      .filter(
        (entry): entry is ResolvedLedgerEntry =>
          entry !== null &&
          typeof entry === 'object' &&
          typeof (entry as ResolvedLedgerEntry).id === 'number' &&
          Number.isSafeInteger((entry as ResolvedLedgerEntry).id) &&
          (entry as ResolvedLedgerEntry).id > 0 &&
          typeof (entry as ResolvedLedgerEntry).digest === 'string' &&
          /^[0-9a-f]{64}$/.test((entry as ResolvedLedgerEntry).digest),
      )
      // Normalize to { id, digest }: writer output never carries extra
      // keys, so any others on an element are dropped here rather than
      // laundered into the canonical block.
      .map(({ id, digest }) => ({ id, digest }));
    // At least one valid writer-shaped entry makes this OUR block; zero
    // means foreign content, which must never be consumed.
    if (entries.length === 0) return null;
    return entries;
  } catch {
    return null;
  }
}

/**
 * Ledger identity: two entries are the same record iff (id, digest) match.
 * Exported so every reader, writer and audit check compares entries with
 * ONE predicate — they must never drift apart on what a ledger record is.
 */
export function sameLedgerEntry(a: ResolvedLedgerEntry, b: ResolvedLedgerEntry): boolean {
  return a.id === b.id && a.digest === b.digest;
}

/**
 * Union of entry lists deduped by (id, digest), first-seen order wins. Null
 * lists (spans that are not parseable ledger blocks) contribute nothing.
 * Shared by the reader and the writer so both agree on what is ledger data.
 */
function mergeLedgerEntries(lists: (ResolvedLedgerEntry[] | null)[]): ResolvedLedgerEntry[] {
  const merged: ResolvedLedgerEntry[] = [];
  for (const entries of lists) {
    if (entries === null) continue;
    for (const entry of entries) {
      if (!merged.some((m) => sameLedgerEntry(m, entry))) {
        merged.push(entry);
      }
    }
  }
  return merged;
}

export function parseResolvedLedger(queueBody: unknown): ResolvedLedgerEntry[] {
  if (typeof queueBody !== 'string') return [];
  const lines = queueBody.split('\n');
  return mergeLedgerEntries(findLedgerSpans(lines).map((span) => ledgerEntriesOf(lines, span)));
}

/**
 * Adds an entry to the ledger of a queue-issue body, consolidating duplicate
 * PARSEABLE ledger blocks into one canonical one. The replacement is
 * surgical: only the marker+fence spans that actually parse as ledger JSON
 * are touched (the first is replaced with the consolidated block, later ones
 * dropped — their entries live on in it). A marker whose content is not
 * parseable ledger JSON is not a ledger block — it may front an unrelated
 * code block — so only the bare marker line is dropped and everything else
 * (maintainer notes between blocks, fenced content, a corrupted ledger's
 * unreadable remnants) is preserved byte-for-byte. Digests are hex, so the
 * consolidated block can never itself contain fences.
 */
export function withResolvedLedgerEntry(queueBody: string, entry: ResolvedLedgerEntry): string {
  const lines = queueBody.split('\n');
  const spans = findLedgerSpans(lines);
  const statuses = spans.map((span) => ledgerEntriesOf(lines, span));
  const merged = mergeLedgerEntries(statuses);
  const next = [...merged.filter((e) => !sameLedgerEntry(e, entry)), entry];
  const block = ledgerBlockLines(next);

  const drop = new Set<number>();
  const emitBefore = new Map<number, string[]>();
  let inserted = false;
  for (let i = 0; i < spans.length; i++) {
    const span = spans[i];
    // Parseable span: marker..close. Unparseable: the marker line only.
    const end = statuses[i] === null ? span.marker : span.close;
    for (let j = span.marker; j <= end; j++) drop.add(j);
    if (statuses[i] !== null && !inserted) {
      emitBefore.set(span.marker, block);
      inserted = true;
    }
  }
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const before = emitBefore.get(i);
    if (before) out.push(...before);
    if (drop.has(i)) continue;
    out.push(lines[i]);
  }
  if (!inserted) {
    // No parseable ledger block exists: append the canonical one. The body
    // is preserved byte-for-byte — no trimming, because trailing whitespace
    // (even an NBSP, which String.trimEnd() eats) is foreign content too;
    // only orphan ledger marker lines were dropped above.
    return `${out.join('\n')}\n\n${block.join('\n')}\n`;
  }
  return out.join('\n');
}

/**
 * True when a parsed comment is already recorded as resolved. The caller must
 * pass the same knownVenueCodes it will pass to resolutionDigest when
 * recording, so writer and reader agree on the venue's canonical identity.
 */
export function isResolutionLedgered(
  ledger: ResolvedLedgerEntry[],
  comment: { id?: unknown },
  parsed: { venue: string; patch: VenuePatch },
  knownVenueCodes: string[],
): boolean {
  const { id } = comment;
  if (typeof id !== 'number') return false;
  const digest = resolutionDigest(parsed.venue, parsed.patch, knownVenueCodes);
  return ledger.some((entry) => sameLedgerEntry(entry, { id, digest }));
}

type RawComment = {
  body?: unknown;
  id?: unknown;
  user?: { login?: unknown };
  author_association?: unknown;
  html_url?: unknown;
};

/**
 * Parses one GitHub comment into a proposal, or null when the comment is not
 * a marked, valid proposal. The fenced block carries the full single-venue
 * object (`{"COM1-B108": {...}}`), unlike the issue-body format which omits
 * the outer braces.
 */
export function parseProposalComment(comment: unknown): ParsedProposal | null {
  if (typeof comment !== 'object' || comment === null) {
    return null;
  }
  const raw = comment as RawComment;
  const body = raw.body;
  if (typeof body !== 'string' || !body.includes(PROPOSAL_MARKER)) {
    return null;
  }
  // Resolution is ledger-based (see parseResolvedLedger): callers filter
  // ledgered comments out, so this parser stays pure.
  const codeBlock = getCodeBlock(body);
  if (!codeBlock) return null;

  let parsed: unknown;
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
      id: typeof raw.id === 'number' ? raw.id : undefined,
      login: typeof raw.user?.login === 'string' ? raw.user.login : undefined,
      association: typeof raw.author_association === 'string' ? raw.author_association : undefined,
      url: typeof raw.html_url === 'string' ? raw.html_url : undefined,
    },
  };
}

/**
 * One-off migration parser (#4533 cutover): extracts the proposed venue
 * object from a legacy `venue data` issue body. Legacy bodies carry fenced
 * blocks where the LAST one is the proposal (`"VENUE": {...}`, no outer
 * braces). Kept only so the first batch PR can carry over open corrections;
 * remove once no legacy issues remain open.
 */
export function parseLegacyIssueProposal(body: unknown): {
  venue: string;
  patch: VenuePatch;
} | null {
  if (typeof body !== 'string') return null;
  const blocks = fencedBlocks(body.trim());
  const last = blocks[blocks.length - 1];
  if (!last) return null;

  let parsed: unknown;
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
 * @param proposals chronological
 * @param knownVenueCodes keys of the current venues.json
 */
export function groupProposals(
  proposals: ParsedProposal[],
  knownVenueCodes: string[],
): GroupedProposals {
  const byVenue = new Map<string, ParsedProposal[]>();
  for (const proposal of proposals) {
    const canonical = canonicalVenueCode(proposal.venue, knownVenueCodes);
    const list = byVenue.get(canonical) ?? [];
    list.push(proposal);
    byVenue.set(canonical, list);
  }

  const applied = new Map<string, AppliedGroup>();
  const contested = new Map<string, ContestedEntry[]>();
  for (const [canonical, list] of byVenue) {
    const distinct = new Map<string, ParsedProposal[]>();
    for (const proposal of list) {
      const key = stableKey(proposal.patch);
      const group = distinct.get(key) ?? [];
      group.push(proposal);
      distinct.set(key, group);
    }

    if (distinct.size === 1) {
      const [group] = [...distinct.values()];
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
 */
export function routeCaseAmbiguous(
  grouped: GroupedProposals,
  venues: Record<string, VenueEntry>,
): GroupedProposals {
  const ambiguous = new Set(
    caseVariantDuplicateGroups(venues)
      .flat()
      .map((key) => key.toLowerCase()),
  );
  if (ambiguous.size === 0) {
    return grouped;
  }

  const applied = new Map<string, AppliedGroup>();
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
 * @param applied grouped applied proposals
 * @param venues current venues.json contents
 */
export function computePatchedVenues(
  applied: Map<string, { venue: string; patch: VenuePatch }>,
  venues: Record<string, VenueEntry>,
): { venues: Record<string, VenueEntry>; newKeys: string[]; incomplete: IncompleteProposal[] } {
  const next: Record<string, VenueEntry> = { ...venues };
  const newKeys: string[] = [];
  const incomplete: IncompleteProposal[] = [];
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
      newKeys.push(canonical);
    }
    // New venues land under the CANONICAL code (the same identity the review
    // index heading renders), not the reporter's raw casing: two proposals
    // for "zzz-1" and "ZZZ-1" must produce one key, not whichever comment
    // arrived first.
    next[existingKey ?? canonical] = patchVenueEntry(venues[existingKey ?? canonical], entry.patch);
  }
  return { venues: next, newKeys, incomplete };
}

/**
 * Renders the review index for the batch PR body: one section per venue with
 * provenance and the applied patch (or the contested options) plus a map
 * link, so the maintainer's verify-against-source pass is one screen.
 * @param extras open corrections from the pre-batch flow and incomplete
 *   new-venue proposals, both carried over for manual review (never applied
 *   automatically)
 */
export function buildBodyIndex(
  grouped: GroupedProposals,
  venues: Record<string, VenueEntry>,
  extras: {
    legacy?: LegacyProposal[];
    incomplete?: { venue: string; patch: VenuePatch }[];
    asOf?: string;
  } = {},
): string {
  const { legacy = [], incomplete = [], asOf } = extras;
  const lines = [REVIEW_INDEX_HEADER, ''];
  lines.push(
    'Each proposal below must be verified against NUS sources or an independent',
    'campus map before the merge (the #4604 operating rule). Contested venues',
    'are NOT applied — select or defer them in review.',
    '',
  );
  if (asOf) {
    lines.push(
      `Proposals as considered at ${asOf}. Submissions after this go to the`,
      'queue issue — run refresh/open again before merging to pick them up.',
      '',
    );
  }

  for (const [canonical, entry] of grouped.applied) {
    lines.push(`### ${canonical}`);
    for (const source of entry.sources) {
      lines.push(
        `- proposed by @${source.login ?? 'unknown'} (${source.association ?? 'unknown'})`,
      );
    }
    // Patches render as fenced JSON: untrusted text must never reach the
    // index as live Markdown (links, mentions, HTML).
    lines.push('- patch:', '```json', JSON.stringify(entry.patch, null, 2), '```');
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
        `${index + 1}. @${entry.source.login ?? 'unknown'} (${entry.source.association ?? 'unknown'}):`,
      );
      lines.push('```json', JSON.stringify(entry.patch, null, 2), '```');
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
      lines.push(`- ${entry.venue}:`, '```json', JSON.stringify(entry.patch, null, 2), '```');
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
        `- ${entry.venue}: [#${entry.issueNumber}](${entry.issueUrl}) by @${entry.author ?? 'unknown'}`,
      );
      lines.push('```json', JSON.stringify(entry.patch, null, 2), '```');
      if (entry.sourceUrl && entry.sourceUrl !== entry.issueUrl) {
        lines.push(`  supplied by comment: ${entry.sourceUrl}`);
      }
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
 * Commit subjects the batch script itself creates. Anything else on a batch
 * branch is a maintainer's manual work (eg. a contested selection applied by
 * hand) and must never be reset away by a refresh.
 * Accepted residual: a maintainer who AMENDS a generated commit keeps its
 * subject and would pass this allowlist; detecting that would require
 * comparing against the generated tree, which has no stable shape. Amending a
 * generated commit is self-inflicted, and the lease plus this guard cover the
 * realistic cases.
 */
export const BATCH_COMMIT_SUBJECTS = [
  'chore(venues): batch proposal changes',
  'chore(venues): batch review index',
];

/**
 * Commit subjects on a batch branch that the batch script did not create.
 * Pure so the push-safety guard is unit-testable.
 */
export function foreignBatchSubjects(subjects: string[]): string[] {
  return subjects.filter((subject) => !BATCH_COMMIT_SUBJECTS.includes(subject));
}

/**
 * Staged file names that are NOT batch data files. `open` refuses to commit
 * when this is non-empty, so unrelated staged work can never ride into the
 * public batch branch. Pure so the guarantee is unit-testable.
 * @param staged repo-relative paths currently staged
 * @param allowed the only paths a batch commit may contain
 * @returns the unexpected paths
 */
export function unexpectedStagedFiles(staged: string[], allowed: string[]): string[] {
  return staged.filter((file) => !allowed.includes(file));
}

/**
 * Parses `gh pr view --json headRefName,isCrossRepository,baseRefName`
 * output. gh prints a single object for `pr view` (an array for `pr list`);
 * accept both so a shape change cannot take `open` down, and return null
 * for anything unusable. Pure so the CLI parsing is unit-testable.
 */
export function parsePrHeadInfo(json: string): PrHeadInfo | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  const info: unknown = Array.isArray(parsed) ? parsed[0] : parsed;
  if (info === null || typeof info !== 'object') {
    return null;
  }
  const { headRefName, isCrossRepository, baseRefName } = info as Record<string, unknown>;
  if (typeof headRefName !== 'string') {
    return null;
  }
  return {
    headRefName,
    isCrossRepository: isCrossRepository === true,
    baseRefName: typeof baseRefName === 'string' ? baseRefName : '',
  };
}

/**
 * Decides whether the active batch PR's head branch is safe to force-push
 * from this repo: same-repo PRs only, and never master or the PR's own base
 * (a head that IS the base would rewrite it). A fork PR's branch lives in
 * the fork — pushing it to origin would silently miss the PR (or worse,
 * target a same-named origin branch). Pure so the guard is unit-testable.
 */
export function batchPrPushTarget(pr: {
  headRefName: string;
  isCrossRepository: boolean;
  baseRefName?: string;
}): { ok: true; branch: string } | { ok: false; reason: string } {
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
 */
export function isSatisfiedByBaseline(
  proposal: { venue: string; patch: VenuePatch },
  venues: Record<string, VenueEntry>,
): boolean {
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
      const loc = value as { x?: number; y?: number } | null | undefined;
      return existing.location?.x === loc?.x && existing.location?.y === loc?.y;
    }
    return existing[field] === value;
  });
}

/**
 * Decides whether a re-fetched proposal comment should be recorded as
 * resolved: stamp only when the CURRENT body is still a valid proposal AND
 * still fully satisfied by the baseline. An author's edit between scan and
 * mark (the comment no longer parses or now proposes something else) yields
 * "skip" — the proposal stays pending. Pure, so the decision is unit-testable;
 * the caller does the GET around it and records the resolution in the ledger
 * (see withResolvedLedgerEntry) rather than editing the author's comment.
 * @param freshComment the comment as just fetched
 */
export function resolutionDecision(
  freshComment: { body?: unknown } | null,
  venues: Record<string, VenueEntry>,
  scannedBody?: unknown,
): ResolutionDecision {
  const body = freshComment?.body;
  if (typeof body !== 'string') {
    return { action: 'skip' };
  }
  // Equality guard: if the author edited the comment between scan and mark,
  // recording anything now would overwrite their edit — leave it pending;
  // the next run re-evaluates the edited content instead.
  if (scannedBody !== undefined && body !== scannedBody) {
    return { action: 'skip' };
  }
  const parsed = parseProposalComment(freshComment);
  if (parsed === null || !isSatisfiedByBaseline(parsed, venues)) {
    return { action: 'skip' };
  }
  return { action: 'stamp', body };
}

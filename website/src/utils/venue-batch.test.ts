import { describe, expect, it } from 'vitest';

import {
  PROPOSAL_MARKER,
  RESOLVED_LEDGER_MARKER,
  batchPrPushTarget,
  buildBodyIndex,
  computePatchedVenues,
  foreignBatchSubjects,
  groupProposals,
  isResolutionLedgered,
  isSatisfiedByBaseline,
  parseLegacyIssueProposal,
  parsePrHeadInfo,
  parseProposalComment,
  parseResolvedLedger,
  resolutionDecision,
  resolutionDigest,
  routeCaseAmbiguous,
  stableKey,
  unexpectedStagedFiles,
  withResolvedLedgerEntry,
} from './venue-batch';

const proposalComment = (venue: string, patch: object, login = 'reporter') => ({
  body: `${PROPOSAL_MARKER}\n\n\`\`\`json\n${JSON.stringify({ [venue]: patch })}\n\`\`\`\n`,
  user: { login },
  author_association: 'NONE',
});

describe('parseProposalComment', () => {
  it('parses a marked proposal with provenance', () => {
    const parsed = parseProposalComment(proposalComment('COM1-B108', { floor: 3 }, 'alice'));
    expect(parsed?.venue).toBe('COM1-B108');
    expect(parsed?.patch).toEqual({ floor: 3 });
    expect(parsed?.source).toEqual({
      id: undefined,
      login: 'alice',
      association: 'NONE',
      url: undefined,
    });
  });

  it('parses proposals whose body mentions resolution-marker text', () => {
    // Resolution is ledger-based (parseResolvedLedger + isResolutionLedgered
    // at the callers), not marker-based: marker-like text inside a proposal
    // body is just text and must never swallow the proposal.
    const tricky = proposalComment(
      'COM1-B108',
      { roomName: 'Lab <!-- venue-proposal-resolved -->' },
      'alice',
    );
    const parsed = parseProposalComment(tricky);
    expect(parsed?.venue).toBe('COM1-B108');
    expect(parsed?.patch).toEqual({ roomName: 'Lab <!-- venue-proposal-resolved -->' });
  });

  it('ignores unmarked, unparseable or invalid comments', () => {
    expect(parseProposalComment({ body: 'just chat', user: { login: 'x' } })).toBeNull();
    expect(
      parseProposalComment({ body: `${PROPOSAL_MARKER}\nno block`, user: { login: 'x' } }),
    ).toBeNull();
    expect(
      parseProposalComment({
        body: `${PROPOSAL_MARKER}\n\`\`\`json\nnot json\n\`\`\`\n`,
        user: { login: 'x' },
      }),
    ).toBeNull();
    expect(
      parseProposalComment({
        body: `${PROPOSAL_MARKER}\n\`\`\`json\n{"toString": {"floor": 1}}\n\`\`\`\n`,
        user: { login: 'x' },
      }),
    ).toBeNull();
    expect(parseProposalComment(undefined)).toBeNull();
  });
});

describe('groupProposals', () => {
  const known = ['COM1-B108', 'E3-01'];

  it('applies a venue with a single distinct proposal, case-insensitively', () => {
    const { applied, contested } = groupProposals(
      [
        { venue: 'COM1-B108', patch: { floor: 3 }, source: { login: 'a' } },
        { venue: 'com1-b108', patch: { floor: 3 }, source: { login: 'b' } },
      ],
      known,
    );
    expect(applied.get('COM1-B108')?.sources).toHaveLength(2);
    expect(contested.size).toBe(0);
  });

  it('contests a venue with distinct patches', () => {
    const { applied, contested } = groupProposals(
      [
        { venue: 'COM1-B108', patch: { floor: 3 }, source: { login: 'a' } },
        { venue: 'COM1-B108', patch: { floor: 4 }, source: { login: 'b' } },
      ],
      known,
    );
    expect(applied.size).toBe(0);
    expect(contested.get('COM1-B108')).toHaveLength(2);
  });
});

describe('computePatchedVenues', () => {
  it('merges field-wise and preserves unknown keys', () => {
    const venues = {
      'COM1-B108': {
        roomName: 'R',
        floor: 1,
        nusRoomCode: 'X',
        location: { x: 103.7, y: 1.29, z: 5 },
      },
    };
    const { venues: next, newKeys } = computePatchedVenues(
      new Map([['COM1-B108', { venue: 'COM1-B108', patch: { floor: 2 } }]]),
      venues,
    );
    expect(next['COM1-B108']).toEqual({
      roomName: 'R',
      floor: 2,
      nusRoomCode: 'X',
      location: { x: 103.7, y: 1.29, z: 5 },
    });
    expect(newKeys).toEqual([]);
  });

  it('appends new venues under the proposed code', () => {
    const { venues: next, newKeys } = computePatchedVenues(
      new Map([['NEW-1', { venue: 'NEW-1', patch: { roomName: 'N' } }]]),
      {},
    );
    expect(next['NEW-1']).toEqual({ roomName: 'N' });
    expect(newKeys).toEqual(['NEW-1']);
  });

  it("keys new venues canonically regardless of the reporter's casing", () => {
    // The review index heading and the venues.json key must agree on ONE
    // identity for a venue absent from venues.json.
    const { venues: next, newKeys } = computePatchedVenues(
      new Map([['ZZZ-1', { venue: 'zzz-1', patch: { roomName: 'N' } }]]),
      {},
    );
    expect(next['ZZZ-1']).toEqual({ roomName: 'N' });
    expect(newKeys).toEqual(['ZZZ-1']);
  });

  it('flags new venues without a room name as incomplete instead of applying', () => {
    const {
      venues: next,
      newKeys,
      incomplete,
    } = computePatchedVenues(new Map([['NEW-1', { venue: 'NEW-1', patch: { floor: 2 } }]]), {});
    expect(next['NEW-1']).toBeUndefined();
    expect(newKeys).toEqual([]);
    expect(incomplete).toEqual([{ canonical: 'NEW-1', venue: 'NEW-1', patch: { floor: 2 } }]);
  });

  it('allows partial patches against complete existing entries', () => {
    const { incomplete } = computePatchedVenues(
      new Map([['COM1-B108', { venue: 'COM1-B108', patch: { floor: 2 } }]]),
      { 'COM1-B108': { roomName: 'R', floor: 1 } },
    );
    expect(incomplete).toEqual([]);
  });
});

describe('parseLegacyIssueProposal', () => {
  it('takes the last fenced block from a legacy venue-data issue body', () => {
    const body = [
      '**Current version:**',
      '',
      '```json',
      '"COM1-B108": { "roomName": "Old" }',
      '```',
      '',
      '**Update proposed:**',
      '',
      '```json',
      '"COM1-B108": { "roomName": "New" }',
      '```',
    ].join('\n');
    expect(parseLegacyIssueProposal(body)).toEqual({
      venue: 'COM1-B108',
      patch: { roomName: 'New' },
    });
  });

  it('returns null for invalid or blockless bodies', () => {
    expect(parseLegacyIssueProposal('no blocks')).toBeNull();
    expect(parseLegacyIssueProposal('```json\nnot json\n```')).toBeNull();
    expect(parseLegacyIssueProposal('```json\n{"junk": true}\n```')).toBeNull();
    expect(parseLegacyIssueProposal(undefined)).toBeNull();
  });
});

describe('buildBodyIndex', () => {
  it('renders provenance, contested sections and map links', () => {
    const grouped = groupProposals(
      [
        {
          venue: 'COM1-B108',
          patch: { floor: 3, location: { x: 103.774, y: 1.2948 } },
          source: { login: 'alice', association: 'MEMBER' },
        },
        { venue: 'E3-01', patch: { roomName: 'A' }, source: { login: 'bob' } },
        { venue: 'E3-01', patch: { roomName: 'B' }, source: { login: 'carol' } },
      ],
      ['COM1-B108', 'E3-01'],
    );
    const index = buildBodyIndex(grouped, {});
    expect(index).toContain('### COM1-B108');
    expect(index).toContain('@alice (MEMBER)');
    expect(index).toContain('openstreetmap.org');
    expect(index).toContain('### E3-01 — CONTESTED (not applied)');
    expect(index).toContain('@bob');
    expect(index).toContain('@carol');
  });

  it('renders the legacy carry-over section when given', () => {
    const grouped = groupProposals([], ['COM1-B108']);
    const index = buildBodyIndex(
      grouped,
      {},
      {
        legacy: [
          {
            venue: 'COM1-B108',
            patch: { floor: 2 },
            issueNumber: 123,
            issueUrl: 'https://github.com/nusmodifications/nusmods/issues/123',
            author: 'legacy-reporter',
          },
        ],
      },
    );
    expect(index).toContain('### Carried over from open venue-data issues (not applied)');
    expect(index).toContain('issues/123');
    expect(index).toContain('@legacy-reporter');
  });

  it('still shows the empty state with no proposals at all', () => {
    const grouped = groupProposals([], ['COM1-B108']);
    const index = buildBodyIndex(grouped, {}, {});
    expect(index).toContain('_No pending proposals._');
  });

  it('renders incomplete proposals and case-variant warnings', () => {
    const grouped = groupProposals([], []);
    const index = buildBodyIndex(
      grouped,
      { 'i3-0336': {}, 'I3-0336': {} },
      {
        incomplete: [{ venue: 'NEW-1', patch: { floor: 2 } }],
      },
    );
    expect(index).toContain('### Incomplete proposals (not applied)');
    expect(index).toContain('NEW-1');
    expect(index).toContain('### Legacy case-variant duplicate keys (manual attention)');
    expect(index).toContain('i3-0336 / I3-0336');
  });
});

describe('stableKey', () => {
  it('treats differently-ordered objects as equal', () => {
    expect(stableKey({ x: 1, y: 2 })).toBe(stableKey({ y: 2, x: 1 }));
    expect(stableKey({ a: { b: 1, c: 2 } })).toBe(stableKey({ a: { c: 2, b: 1 } }));
    expect(stableKey({ x: 1 })).not.toBe(stableKey({ x: 2 }));
  });
});

describe('buildBodyIndex rendering', () => {
  it('fences every patch so untrusted text cannot render as Markdown', () => {
    const grouped = groupProposals(
      [
        {
          venue: 'COM1-B108',
          patch: { roomName: '[click](http://evil)' },
          source: { login: 'a' },
        },
      ],
      ['COM1-B108'],
    );
    const index = buildBodyIndex(grouped, {}, { asOf: '2026-12-15T00:00:00.000Z' });
    expect(index).toContain('```json');
    expect(index).not.toContain('- patch: [click]');
    expect(index).toContain('as considered at 2026-12-15T00:00:00.000Z');
  });

  it('contests a new proposal against an open legacy correction', () => {
    const grouped = groupProposals(
      [
        { venue: 'COM1-B108', patch: { floor: 3 }, source: { login: 'student' } },
        {
          venue: 'COM1-B108',
          patch: { floor: 4 },
          source: {
            login: 'legacy-reporter',
            association: 'legacy-issue',
            url: 'https://x/issues/1',
          },
        },
      ],
      ['COM1-B108'],
    );
    expect(grouped.applied.size).toBe(0);
    expect(grouped.contested.get('COM1-B108')).toHaveLength(2);
  });
});

describe('foreignBatchSubjects', () => {
  it('flags commits the batch script did not create', () => {
    expect(
      foreignBatchSubjects([
        'chore(venues): batch proposal changes',
        'chore(venues): batch review index',
      ]),
    ).toEqual([]);
    expect(foreignBatchSubjects(['chore(venues): hand-fix contested pick'])).toEqual([
      'chore(venues): hand-fix contested pick',
    ]);
    expect(
      foreignBatchSubjects(['chore(venues): batch proposal changes', 'wip manual edit']),
    ).toEqual(['wip manual edit']);
  });
});

describe('unexpectedStagedFiles', () => {
  it('flags every staged file outside the batch data set', () => {
    const allowed = [
      'website/src/data/venues.json',
      'website/api/optimiser/_constants/venues.json',
    ];
    expect(unexpectedStagedFiles([...allowed], allowed)).toEqual([]);
    expect(unexpectedStagedFiles([], allowed)).toEqual([]);
    expect(unexpectedStagedFiles([...allowed, 'website/src/secrets.json'], allowed)).toEqual([
      'website/src/secrets.json',
    ]);
    // Quoted/special-character paths never match the allowed set → refused.
    expect(unexpectedStagedFiles(['"weird\\\\path.json"'], allowed)).toEqual([
      '"weird\\\\path.json"',
    ]);
  });
});

describe('batchPrPushTarget', () => {
  it('accepts the same-repo head branch', () => {
    expect(
      batchPrPushTarget({ headRefName: 'venue-batch/next', isCrossRepository: false }),
    ).toEqual({ ok: true, branch: 'venue-batch/next' });
  });

  it('refuses fork PRs — their branch does not live in origin', () => {
    expect(
      batchPrPushTarget({ headRefName: 'venue-batch/next', isCrossRepository: true }),
    ).toMatchObject({ ok: false });
  });

  it('refuses master as the head regardless of the base', () => {
    // A mislabeled PR must never become a force-push target for the default
    // branch — even when the base is something else (eg. a release branch).
    expect(
      batchPrPushTarget({
        headRefName: 'master',
        isCrossRepository: false,
        baseRefName: 'release',
      }),
    ).toMatchObject({ ok: false });
    expect(batchPrPushTarget({ headRefName: 'master', isCrossRepository: false })).toMatchObject({
      ok: false,
    });
  });

  it('refuses a head branch that equals its base', () => {
    expect(
      batchPrPushTarget({
        headRefName: 'release',
        isCrossRepository: false,
        baseRefName: 'release',
      }),
    ).toMatchObject({ ok: false });
  });
});

describe('parsePrHeadInfo', () => {
  it('parses the single object gh pr view --json prints', () => {
    const info = parsePrHeadInfo(
      '{"headRefName":"venue-batch/next","isCrossRepository":false,"baseRefName":"master"}',
    );
    expect(info).toEqual({
      headRefName: 'venue-batch/next',
      isCrossRepository: false,
      baseRefName: 'master',
    });
  });

  it('also accepts the array shape (gh pr list --json)', () => {
    const info = parsePrHeadInfo(
      '[{"headRefName":"venue-batch/next","isCrossRepository":true,"baseRefName":"master"}]',
    );
    expect(info).toMatchObject({ headRefName: 'venue-batch/next', isCrossRepository: true });
  });

  it('returns null for unusable payloads', () => {
    expect(parsePrHeadInfo('not json')).toBeNull();
    expect(parsePrHeadInfo('null')).toBeNull();
    expect(parsePrHeadInfo('"master"')).toBeNull();
  });
});

describe('resolution ledger', () => {
  const known = ['COM1-B108'];
  const digestA = resolutionDigest('COM1-B108', { floor: 3 }, known);
  const digestB = resolutionDigest('COM1-B108', { floor: 4 }, known);
  const entryA = { id: 42, digest: digestA };

  it('round-trips entries through the queue-issue body', () => {
    const body = 'Queue intro text.\n';
    const withEntry = withResolvedLedgerEntry(body, entryA);
    expect(parseResolvedLedger(withEntry)).toEqual([entryA]);
    const withTwo = withResolvedLedgerEntry(withEntry, { id: 7, digest: digestB });
    expect(parseResolvedLedger(withTwo)).toEqual([entryA, { id: 7, digest: digestB }]);
  });

  it('preserves every distinct (id, digest): resolving an edit forgets nothing', () => {
    // Resolve A, edit to B, resolve B, restore A: all records survive, so no
    // previously resolved content can resurface and revert a later one.
    let body = withResolvedLedgerEntry('intro\n', entryA);
    body = withResolvedLedgerEntry(body, { id: 42, digest: digestB });
    body = withResolvedLedgerEntry(body, entryA);
    // Append-only per distinct (id, digest): the restored A is a NEW entry
    // after B, and the earlier A record was never dropped.
    expect(parseResolvedLedger(body)).toEqual([{ id: 42, digest: digestB }, entryA]);
    const ledger = parseResolvedLedger(body);
    expect(
      isResolutionLedgered(ledger, { id: 42 }, { venue: 'COM1-B108', patch: { floor: 3 } }, known),
    ).toBe(true);
    expect(
      isResolutionLedgered(ledger, { id: 42 }, { venue: 'COM1-B108', patch: { floor: 4 } }, known),
    ).toBe(true);
  });

  it('is venue-bound: an edit into another venue is not hidden', () => {
    const ledger = parseResolvedLedger(withResolvedLedgerEntry('intro\n', entryA));
    expect(
      isResolutionLedgered(ledger, { id: 42 }, { venue: 'E3-01', patch: { floor: 3 } }, ['E3-01']),
    ).toBe(false);
  });

  it('keeps legacy case-variant duplicate keys distinct', () => {
    // venues.json can hold both i3-0344 and I3-0344; blanket upper-casing in
    // the digest would collapse their resolution identities, so a resolution
    // recorded for one twin would hide the other's pending correction.
    const twins = ['i3-0344', 'I3-0344'];
    const lower = resolutionDigest('i3-0344', { floor: 2 }, twins);
    const upper = resolutionDigest('I3-0344', { floor: 2 }, twins);
    expect(lower).not.toBe(upper);
    const ledger = parseResolvedLedger(
      withResolvedLedgerEntry('intro\n', { id: 1, digest: lower }),
    );
    expect(
      isResolutionLedgered(ledger, { id: 1 }, { venue: 'i3-0344', patch: { floor: 2 } }, twins),
    ).toBe(true);
    expect(
      isResolutionLedgered(ledger, { id: 1 }, { venue: 'I3-0344', patch: { floor: 2 } }, twins),
    ).toBe(false);
  });

  it('survives marker-like and fence-like text elsewhere in the body', () => {
    // Proposal text quoting the ledger marker or stray fences must not
    // corrupt parsing or replacement (line-anchored block, hex digests).
    const noisy = `intro with <!-- venue-batch-resolved-ledger --> mention and a stray \`\`\`\n${withResolvedLedgerEntry('plain intro\n', entryA).split('plain intro\n')[1]}`;
    expect(parseResolvedLedger(noisy)).toEqual([entryA]);
  });

  it('consolidates duplicate blocks without deleting intervening content', () => {
    const e1 = { id: 1, digest: 'a'.repeat(64) };
    const e2 = { id: 2, digest: 'b'.repeat(64) };
    const block = (entries: { id: number; digest: string }[]) => [
      RESOLVED_LEDGER_MARKER,
      '```json',
      JSON.stringify(entries, null, 2),
      '```',
    ];
    const body = [
      'Maintainer intro.',
      '',
      ...block([e1]),
      '',
      'Note between blocks.',
      '',
      ...block([e2]),
      '',
      'Footer.',
    ].join('\n');
    const result = withResolvedLedgerEntry(body, { id: 3, digest: 'c'.repeat(64) });
    // All three entries consolidated into one parseable ledger...
    expect(parseResolvedLedger(result)).toEqual([e1, e2, { id: 3, digest: 'c'.repeat(64) }]);
    // ...and the maintainer content around/between the blocks survives.
    expect(result).toContain('Maintainer intro.');
    expect(result).toContain('Note between blocks.');
    expect(result).toContain('Footer.');
    // Exactly one canonical block remains.
    expect(result.split(RESOLVED_LEDGER_MARKER).length - 1).toBe(1);
  });

  it('drops a stray marker line but preserves an unrelated fenced block', () => {
    // A marker followed by a NON-ledger code block (hand edit, quoted text):
    // the fence is not parseable ledger JSON, so only the bare marker line
    // is dropped — the unrelated block must survive consolidation.
    const body = [RESOLVED_LEDGER_MARKER, '```js', 'const x = 1;', '```', 'tail'].join('\n');
    const result = withResolvedLedgerEntry(body, { id: 9, digest: 'd'.repeat(64) });
    expect(result).toContain('const x = 1;');
    expect(result).toContain('tail');
    expect(result.split(RESOLVED_LEDGER_MARKER).length - 1).toBe(1); // appended canonical block only
    expect(parseResolvedLedger(result)).toEqual([{ id: 9, digest: 'd'.repeat(64) }]);
  });

  it('keeps a corrupted ledger block instead of deleting its content', () => {
    // Truncated JSON (interrupted write) is not a parseable ledger: the
    // marker line goes, the unreadable remnant is PRESERVED rather than
    // silently deleted, and the new entry lands in an appended block. Lost
    // entries self-heal: the next open re-records satisfied proposals.
    const corrupted = [
      RESOLVED_LEDGER_MARKER,
      '```json',
      '[{ "id": 1, "digest": "truncated...',
      '```',
    ].join('\n');
    const result = withResolvedLedgerEntry(corrupted, { id: 2, digest: 'e'.repeat(64) });
    expect(result).toContain('truncated');
    expect(parseResolvedLedger(result)).toEqual([{ id: 2, digest: 'e'.repeat(64) }]);
  });

  it('does not consolidate a stray marker over unrelated prose and a JSON array', () => {
    // Security final-round repro: marker, prose, then a NON-adjacent fence
    // holding a non-ledger JSON array. The fence is only searched adjacent
    // to the marker, so the paragraph and the array are never consumed.
    const body = [RESOLVED_LEDGER_MARKER, 'Keep this paragraph', '```json', '[1,2]', '```'].join(
      '\n',
    );
    const result = withResolvedLedgerEntry(body, { id: 5, digest: 'f'.repeat(64) });
    expect(result).toContain('Keep this paragraph');
    expect(result).toContain('[1,2]');
    expect(parseResolvedLedger(result)).toEqual([{ id: 5, digest: 'f'.repeat(64) }]);
  });

  it('refuses to consolidate an adjacent array that is not a valid ledger', () => {
    // Adjacent fence, but not EVERY element is a valid entry ([1,2]): the
    // writer only emits filtered entries, so this array is foreign content.
    // Only the bare marker line is dropped; the array survives.
    const body = [RESOLVED_LEDGER_MARKER, '```json', '[1,2]', '```'].join('\n');
    const result = withResolvedLedgerEntry(body, { id: 6, digest: 'a'.repeat(64) });
    expect(result).toContain('[1,2]');
    expect(parseResolvedLedger(result)).toEqual([{ id: 6, digest: 'a'.repeat(64) }]);
  });

  it('refuses adjacent blocks that are not writer-shaped ledgers', () => {
    // Empty arrays pass a bare length check vacuously, and loose id/digest
    // typing accepted foreign JSON objects: writer-shaped means nonempty,
    // positive safe-integer ids, 64-char lowercase-hex digests.
    const wrap = (json: string) => [RESOLVED_LEDGER_MARKER, '```json', json, '```'].join('\n');

    const empty = withResolvedLedgerEntry(wrap('[]'), { id: 7, digest: 'b'.repeat(64) });
    expect(empty).toContain('[]');
    expect(parseResolvedLedger(empty)).toEqual([{ id: 7, digest: 'b'.repeat(64) }]);

    const foreign = withResolvedLedgerEntry(wrap('[{"id":1,"digest":"example"}]'), {
      id: 8,
      digest: 'c'.repeat(64),
    });
    expect(foreign).toContain('"example"');
    expect(parseResolvedLedger(foreign)).toEqual([{ id: 8, digest: 'c'.repeat(64) }]);

    // Non-positive and non-integer ids are equally foreign.
    const badIds = withResolvedLedgerEntry(wrap('[{"id":0,"digest":"' + 'd'.repeat(64) + '"}]'), {
      id: 9,
      digest: 'e'.repeat(64),
    });
    expect(badIds).toContain('"id":0');
    expect(parseResolvedLedger(badIds)).toEqual([{ id: 9, digest: 'e'.repeat(64) }]);
  });

  it('requires the writer exact opening fence shape', () => {
    // An adjacent fence that is not ```json never becomes a ledger span:
    // the fenced content stays untouched and the marker drops alone.
    const body = [RESOLVED_LEDGER_MARKER, '```', '[]', '```'].join('\n');
    const result = withResolvedLedgerEntry(body, { id: 10, digest: 'f'.repeat(64) });
    expect(result).toContain('[]');
    expect(result.split(RESOLVED_LEDGER_MARKER).length - 1).toBe(1);
    expect(parseResolvedLedger(result)).toEqual([{ id: 10, digest: 'f'.repeat(64) }]);
  });

  it('recovers valid records from a mixed (hand-corrupted) ledger block', () => {
    // Operations final-round MEDIUM: one corrupt element must not discard
    // the valid resolutions beside it — a dropped record would reactivate a
    // superseded proposal. The reader recovers the valid subset, and the
    // next write carries it into the canonical block, dropping the corrupt
    // element. Zero-valid blocks ([]) stay foreign and are preserved.
    const digestA = 'a'.repeat(64);
    const body = [
      RESOLVED_LEDGER_MARKER,
      '```json',
      JSON.stringify([{ id: 1, digest: digestA }, null], null, 2),
      '```',
    ].join('\n');
    expect(parseResolvedLedger(body)).toEqual([{ id: 1, digest: digestA }]);

    const result = withResolvedLedgerEntry(body, { id: 2, digest: 'b'.repeat(64) });
    expect(parseResolvedLedger(result)).toEqual([
      { id: 1, digest: digestA },
      { id: 2, digest: 'b'.repeat(64) },
    ]);
    expect(result).not.toContain('null');
  });

  it('rejects fences that are not the writer exact lines', () => {
    // Security re-verification MEDIUM: trailing whitespace on the opening
    // fence or an indented closing fence are distinguishable from writer
    // output — a foreign block fronted by a stray marker is never
    // consolidated, even when it carries a valid-looking entry.
    const entry = JSON.stringify({ id: 1, digest: 'a'.repeat(64) });

    const indentedClose = [RESOLVED_LEDGER_MARKER, '```json', `[${entry}, 0]`, '    ```'].join(
      '\n',
    );
    const r1 = withResolvedLedgerEntry(indentedClose, { id: 2, digest: 'b'.repeat(64) });
    expect(r1).toContain(entry);
    expect(parseResolvedLedger(r1)).toEqual([{ id: 2, digest: 'b'.repeat(64) }]);

    const trailingOpen = [RESOLVED_LEDGER_MARKER, '```json  ', `[${entry}, 0]`, '```'].join('\n');
    const r2 = withResolvedLedgerEntry(trailingOpen, { id: 3, digest: 'c'.repeat(64) });
    expect(r2).toContain(entry);
    expect(parseResolvedLedger(r2)).toEqual([{ id: 3, digest: 'c'.repeat(64) }]);
  });

  it('accepts CRLF line endings (terminal \\r only)', () => {
    // Exact-line comparison strips only a terminal \r, so a CRLF body still
    // round-trips while indented or trailing-whitespace lines stay foreign.
    const digest = 'b'.repeat(64);
    const crlf = [
      RESOLVED_LEDGER_MARKER,
      '```json',
      JSON.stringify([{ id: 1, digest }], null, 2),
      '```',
    ].join('\r\n');
    expect(parseResolvedLedger(crlf)).toEqual([{ id: 1, digest }]);

    const result = withResolvedLedgerEntry(crlf, { id: 2, digest: 'c'.repeat(64) });
    expect(parseResolvedLedger(result)).toEqual([
      { id: 1, digest },
      { id: 2, digest: 'c'.repeat(64) },
    ]);
  });

  it('resolutionDigest output satisfies the ledger entry guard', () => {
    // Pin: sha256 hex is exactly the 64-char lowercase-hex shape the
    // writer-shaped entry guard requires, and a real digest round-trips
    // through a full block write/read.
    const digest = resolutionDigest('COM1-B108', { floor: 3 }, ['COM1-B108']);
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    const body = withResolvedLedgerEntry('intro\n', { id: 1, digest });
    expect(parseResolvedLedger(body)).toEqual([{ id: 1, digest }]);
  });

  it('preserves trailing whitespace byte-for-byte when appending', () => {
    // Security re-verification LOW: the append fallback must not trim
    // trailing whitespace from foreign content — String.trimEnd() eats an
    // NBSP, so the fallback now appends without trimming.
    const body = ['```json', '[1,2]', '```', '\u00a0'].join('\n');
    const result = withResolvedLedgerEntry(body, { id: 1, digest: 'a'.repeat(64) });
    expect(result).toContain('[1,2]');
    expect(result).toContain('\u00a0');
    expect(result.startsWith(body)).toBe(true);
    expect(parseResolvedLedger(result)).toEqual([{ id: 1, digest: 'a'.repeat(64) }]);
  });

  it('normalizes entries to {id, digest}, dropping extra keys', () => {
    // Maintainability LOW: the guard checks id/digest validity but must not
    // carry extra keys from a foreign element into the canonical block —
    // writer output never has any.
    const digest = 'a'.repeat(64);
    const body = [
      RESOLVED_LEDGER_MARKER,
      '```json',
      JSON.stringify([{ id: 1, digest, payload: '<script>alert(1)</script>' }], null, 2),
      '```',
    ].join('\n');
    expect(parseResolvedLedger(body)).toEqual([{ id: 1, digest }]);

    const result = withResolvedLedgerEntry(body, { id: 2, digest: 'b'.repeat(64) });
    expect(result).not.toContain('script');
    expect(parseResolvedLedger(result)).toEqual([
      { id: 1, digest },
      { id: 2, digest: 'b'.repeat(64) },
    ]);
  });

  it('ignores bodies without a ledger', () => {
    expect(parseResolvedLedger('plain queue body')).toEqual([]);
    expect(parseResolvedLedger(undefined)).toEqual([]);
  });
});

describe('resolutionDecision', () => {
  const venues = { 'COM1-B108': { roomName: 'Lab', floor: 2 } };
  const proposal = (patch: object, extra = '') => ({
    body: `${PROPOSAL_MARKER}\n\n\`\`\`json\n${JSON.stringify({ 'COM1-B108': patch })}\n\`\`\`\n${extra}`,
  });

  it('stamps when the fresh comment still matches the baseline', () => {
    const fresh = proposal({ floor: 2 });
    expect(resolutionDecision(fresh, venues)).toEqual({ action: 'stamp', body: fresh.body });
  });

  it('skips an edit that changed the proposal away from the baseline', () => {
    // Scanned as floor 2 (satisfied), edited to floor 5 before the mark ran.
    expect(resolutionDecision(proposal({ floor: 5 }), venues)).toEqual({ action: 'skip' });
  });

  it('skips non-proposal comments', () => {
    expect(resolutionDecision({ body: 'just chat' }, venues)).toEqual({ action: 'skip' });
    expect(resolutionDecision(null, venues)).toEqual({ action: 'skip' });
    expect(resolutionDecision({ body: 42 }, venues)).toEqual({ action: 'skip' });
  });

  it('skips when the author edited the comment between scan and mark', () => {
    // Equality guard: the scanned body no longer matches the fresh fetch, so
    // recording now would overwrite their edit — leave it pending.
    const fresh = proposal({ floor: 2 });
    expect(resolutionDecision(fresh, venues, 'a different scanned body')).toEqual({
      action: 'skip',
    });
    expect(resolutionDecision(fresh, venues, fresh.body)).toEqual({
      action: 'stamp',
      body: fresh.body,
    });
  });
});

describe('isSatisfiedByBaseline', () => {
  const venues = {
    'COM1-B108': { roomName: 'Lab', floor: 2, location: { x: 103.77, y: 1.29, z: 5 } },
  };

  it('is true only when every patched field already matches', () => {
    expect(isSatisfiedByBaseline({ venue: 'COM1-B108', patch: { floor: 2 } }, venues)).toBe(true);
    expect(
      isSatisfiedByBaseline(
        { venue: 'COM1-B108', patch: { location: { x: 103.77, y: 1.29 } } },
        venues,
      ),
    ).toBe(true);
    expect(isSatisfiedByBaseline({ venue: 'COM1-B108', patch: { floor: 3 } }, venues)).toBe(false);
    expect(isSatisfiedByBaseline({ venue: 'NEW-1', patch: { roomName: 'N' } }, venues)).toBe(false);
  });

  it('prefers an exact venue key over case variants', () => {
    const dupes = { i3: { floor: 1 }, I3: { floor: 2 } };
    expect(isSatisfiedByBaseline({ venue: 'I3', patch: { floor: 2 } }, dupes)).toBe(true);
    expect(isSatisfiedByBaseline({ venue: 'I3', patch: { floor: 1 } }, dupes)).toBe(false);
  });
});

describe('routeCaseAmbiguous', () => {
  it('moves proposals for case-variant duplicate keys to contested', () => {
    const grouped = groupProposals(
      [
        { venue: 'i3-0344', patch: { floor: 2 }, source: { login: 'a' } },
        { venue: 'COM1-B108', patch: { floor: 3 }, source: { login: 'b' } },
      ],
      ['i3-0344', 'I3-0344', 'COM1-B108'],
    );
    // i3-0344 exactly matches the lowercase key, so it is canonical there —
    // but that key is ambiguous and must not be auto-applied.
    const routed = routeCaseAmbiguous(grouped, { 'i3-0344': {}, 'I3-0344': {}, 'COM1-B108': {} });
    expect(routed.applied.has('i3-0344')).toBe(false);
    expect(routed.contested.get('i3-0344')).toHaveLength(1);
    expect(routed.applied.has('COM1-B108')).toBe(true);
  });

  it('is a no-op without duplicate keys', () => {
    const grouped = groupProposals(
      [{ venue: 'COM1-B108', patch: { floor: 3 }, source: {} }],
      ['COM1-B108'],
    );
    expect(routeCaseAmbiguous(grouped, { 'COM1-B108': {} })).toBe(grouped);
  });
});

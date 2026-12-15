import { describe, expect, it } from 'vitest';

import {
  PROPOSAL_MARKER,
  batchPrPushTarget,
  buildBodyIndex,
  computePatchedVenues,
  foreignBatchSubjects,
  groupProposals,
  hasStandaloneResolvedMarker,
  isSatisfiedByBaseline,
  parseLegacyIssueProposal,
  parsePrHeadInfo,
  parseProposalComment,
  resolutionDecision,
  routeCaseAmbiguous,
  stableKey,
  unexpectedStagedFiles,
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

  it('skips resolved proposals so merged corrections never resurface', () => {
    const resolved = {
      ...proposalComment('COM1-B108', { floor: 3 }, 'alice'),
      body: `${proposalComment('COM1-B108', { floor: 3 }, 'alice').body}\n<!-- venue-proposal-resolved -->`,
    };
    expect(parseProposalComment(resolved)).toBeNull();
  });

  it('does not treat a marker embedded in a room name as resolution', () => {
    // The marker only counts as resolution metadata on a standalone line
    // outside the fenced JSON; inside the block it is just text.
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

describe('hasStandaloneResolvedMarker', () => {
  const marker = '<!-- venue-proposal-resolved -->';

  it('recognises only standalone lines outside fenced blocks', () => {
    expect(hasStandaloneResolvedMarker(`proposal body\n${marker}\n`)).toBe(true);
    // Inside the fenced JSON: just text, never resolution metadata.
    expect(hasStandaloneResolvedMarker(`\`\`\`json\n{"a": "${marker}"}\n\`\`\``)).toBe(false);
    // Embedded mid-line: not standalone.
    expect(hasStandaloneResolvedMarker(`text ${marker} more`)).toBe(false);
    expect(hasStandaloneResolvedMarker('no marker here')).toBe(false);
  });

  it('recognises a stamp shadowed by a stray unclosed fence when it is the last line', () => {
    // Hand-authored bodies can contain an odd ``` after the JSON; open's
    // stamp is appended as "\n\n" + marker (blank separator included), so
    // the final line after a blank counts regardless of fence state —
    // otherwise every open would re-stamp forever.
    const shadowed = `\`\`\`json\n{"COM1-B108": {"floor": 2}}\n\`\`\`\n\`\`\`\nappended note\n\n${marker}`;
    expect(hasStandaloneResolvedMarker(shadowed)).toBe(true);
    // A quoted EXAMPLE of the marker (text, opening fence, bare marker,
    // no blank separator) is not a stamp: the proposal must survive.
    const quotedExample = `\`\`\`json\n{"COM1-B108": {"floor": 2}}\n\`\`\`\nExample of the resolution marker:\n\`\`\`text\n${marker}`;
    expect(hasStandaloneResolvedMarker(quotedExample)).toBe(false);
    // A field value mentioning the marker is never the final line of an
    // intake-produced body (JSON.stringify keeps it inside the fence).
    expect(hasStandaloneResolvedMarker(`\`\`\`json\n{"a": "Lab ${marker}"}\n\`\`\``)).toBe(false);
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

  it('skips already-marked and non-proposal comments', () => {
    expect(
      resolutionDecision(proposal({ floor: 2 }, '\n<!-- venue-proposal-resolved -->'), venues),
    ).toEqual({ action: 'skip' });
    expect(resolutionDecision({ body: 'just chat' }, venues)).toEqual({ action: 'skip' });
    expect(resolutionDecision(null, venues)).toEqual({ action: 'skip' });
    expect(resolutionDecision({ body: 42 }, venues)).toEqual({ action: 'skip' });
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

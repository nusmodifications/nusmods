import { describe, expect, it } from 'vitest';

import {
  canonicalVenueCode,
  patchVenueEntry,
  validateProposal,
  validateSubmission,
} from './venue-patch';
import {
  caseVariantDuplicateGroups,
  latestProposalFrom,
} from '../../scripts/apply-venue-updates.js';

describe('validateProposal', () => {
  it('accepts a valid single-venue patch', () => {
    const result = validateProposal({
      'COM1-B108': { roomName: 'Lab 2', floor: -1, location: { x: 103.774, y: 1.2948 } },
    });
    expect(result.ok).toBe(true);
  });

  it('rejects zero or multiple venues', () => {
    expect(validateProposal({}).ok).toBe(false);
    expect(validateProposal({ 'COM1-B108': {}, 'E3-01': {} }).ok).toBe(false);
    expect(validateProposal(null).ok).toBe(false);
    expect(validateProposal([]).ok).toBe(false);
  });

  it('rejects malformed venue codes', () => {
    for (const venue of ['COM 1', 'a'.repeat(41)]) {
      const result = validateProposal({ [venue]: {} });
      expect(result.ok, `venue ${venue} should be rejected`).toBe(false);
    }
  });

  it('rejects unknown patch fields', () => {
    const result = validateProposal({ 'COM1-B108': { nusRoomCode: 'x' } });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('unknown patch field');
  });

  it('validates floor as number, string, or null', () => {
    expect(validateProposal({ 'COM1-B108': { floor: 3 } }).ok).toBe(true);
    expect(validateProposal({ 'COM1-B108': { floor: 'B1' } }).ok).toBe(true);
    expect(validateProposal({ 'COM1-B108': { floor: null } }).ok).toBe(true);
    for (const floor of [51, -11, 'x'.repeat(21), {}]) {
      expect(validateProposal({ 'COM1-B108': { floor } }).ok, `floor ${floor}`).toBe(false);
    }
  });

  it('validates location bounds and shape', () => {
    expect(validateProposal({ 'COM1-B108': { location: { x: 103.77, y: 1.29 } } }).ok).toBe(true);
    expect(validateProposal({ 'COM1-B108': { location: { x: 0, y: 0 } } }).ok).toBe(false);
    expect(validateProposal({ 'COM1-B108': { location: { x: 103.77, y: 1.29, z: 10 } } }).ok).toBe(
      false,
    );
    expect(validateProposal({ 'COM1-B108': { location: null } }).ok).toBe(false);
  });
});

describe('validatePatch / validateProposal hardening', () => {
  it('rejects empty patches', () => {
    expect(validateProposal({ 'COM1-B108': {} }).ok).toBe(false);
  });

  it('rejects control characters in roomName and string floors', () => {
    expect(validateProposal({ 'COM1-B108': { roomName: 'a\u0000b' } }).ok).toBe(false);
    expect(validateProposal({ 'COM1-B108': { floor: 'b\u00001' } }).ok).toBe(false);
    expect(validateProposal({ 'COM1-B108': { roomName: 'Lab 2' } }).ok).toBe(true);
  });

  it('rejects venue codes that shadow Object.prototype members', () => {
    for (const venue of ['toString', 'hasOwnProperty', 'valueOf', '__proto__']) {
      expect(validateProposal({ [venue]: { roomName: 'x' } }).ok, venue).toBe(false);
    }
  });

  it('merges location field-wise, preserving existing z', () => {
    const patched = patchVenueEntry(
      { roomName: 'R', location: { x: 103.7, y: 1.29, z: 10 } },
      { location: { x: 103.78, y: 1.295 } },
    );
    expect(patched.location).toEqual({ x: 103.78, y: 1.295, z: 10 });
    expect(patched.roomName).toBe('R');
  });
});

describe('patchVenueEntry', () => {
  it('preserves omitted and unknown fields on the existing entry', () => {
    const existing = {
      roomName: 'Old Room',
      floor: 2,
      location: { x: 103.7, y: 1.29 },
      nusRoomCode: 'AS4-0110',
    };
    const patched = patchVenueEntry(existing, { location: { x: 103.78, y: 1.295 } });
    expect(patched.roomName).toBe('Old Room');
    expect(patched.floor).toBe(2);
    expect(patched.location).toEqual({ x: 103.78, y: 1.295 });
    expect(patched.nusRoomCode).toBe('AS4-0110');
  });
});

describe('canonicalVenueCode', () => {
  it('matches known keys case-insensitively', () => {
    expect(canonicalVenueCode('com1-b108', ['COM1-B108', 'E3-01'])).toBe('COM1-B108');
  });

  it('upper-cases unknown codes', () => {
    expect(canonicalVenueCode('zzz-1', ['COM1-B108'])).toBe('ZZZ-1');
  });
});

describe('latestProposalFrom', () => {
  const block = (venue: string, room: string) =>
    `**Update proposed:**\n\n\`\`\`json\n"${venue}": { "roomName": "${room}" }\n\`\`\`\n`;
  const comment = (venue: string, room: string, login = 'reporter') => ({
    body: block(venue, room),
    login,
    association: 'NONE',
  });

  it('lets the latest valid proposal within an issue win, with provenance', () => {
    const result = latestProposalFrom(block('COM1-B108', 'A'), [
      comment('COM1-B108', 'B', 'editor'),
    ]);
    expect(result).not.toBe(null);
    expect(result?.proposal.patch.roomName).toBe('B');
    expect(result?.source).toEqual({ kind: 'comment', login: 'editor', association: 'NONE' });
  });

  it('reports body provenance when the body carries the proposal', () => {
    const result = latestProposalFrom(block('COM1-B108', 'A'), []);
    expect(result?.source.kind).toBe('body');
  });

  it('skips invalid blocks without failing the issue', () => {
    const result = latestProposalFrom('**Current version:**\n\n```json\n{ "junk": true }\n```\n', [
      comment('COM1-B108', 'A'),
    ]);
    expect(result?.proposal.venue).toBe('COM1-B108');
  });

  it('returns null when nothing parses', () => {
    expect(latestProposalFrom('no blocks here', [{ body: 'also none', login: 'x' }])).toBe(null);
  });
});

describe('validateSubmission', () => {
  const valid = {
    venue: 'COM1-B108',
    room: 'Lab 2',
    floor: -1,
    latlng: [1.2948, 103.774],
  };

  it('accepts a valid submission and trims the room name', () => {
    const result = validateSubmission({ ...valid, room: '  Lab 2  ' });
    expect(result.valid).toBe(true);
    if (result.valid) {
      expect(result.submission.roomName).toBe('Lab 2');
      expect(result.submission.latitude).toBe(1.2948);
      expect(result.submission.longitude).toBe(103.774);
    }
  });

  it('rejects malformed and prototype-colliding venue codes', () => {
    for (const venue of ['COM 1', '__proto__', 'toString', 'a'.repeat(41)]) {
      expect(validateSubmission({ ...valid, venue }).valid, venue).toBe(false);
    }
  });

  it('rejects control characters and bad room lengths', () => {
    expect(validateSubmission({ ...valid, room: 'a\u0000b' }).valid).toBe(false);
    expect(validateSubmission({ ...valid, room: '  ' }).valid).toBe(false);
    expect(validateSubmission({ ...valid, room: 'x'.repeat(121) }).valid).toBe(false);
  });

  it('rejects non-integer or out-of-range floors', () => {
    for (const floor of [51, -11, 2.5, 'B1', null]) {
      expect(validateSubmission({ ...valid, floor }).valid, String(floor)).toBe(false);
    }
  });

  it('rejects latlng outside Singapore', () => {
    expect(validateSubmission({ ...valid, latlng: [0, 0] }).valid).toBe(false);
    expect(validateSubmission({ ...valid, latlng: [1.29, 12] }).valid).toBe(false);
    expect(validateSubmission({ ...valid, latlng: [1.29] }).valid).toBe(false);
  });

  it('validates the optional reporter email', () => {
    expect(validateSubmission({ ...valid, reporterEmail: 'a@b.co' }).valid).toBe(true);
    expect(validateSubmission({ ...valid, reporterEmail: '' }).valid).toBe(true);
    expect(validateSubmission({ ...valid, reporterEmail: 'nope' }).valid).toBe(false);
  });

  it('rejects non-object bodies', () => {
    expect(validateSubmission(null).valid).toBe(false);
    expect(validateSubmission('x').valid).toBe(false);
  });
});

describe('caseVariantDuplicateGroups', () => {
  it('detects legacy case-variant keys', () => {
    const groups = caseVariantDuplicateGroups({
      'i3-0336': {},
      'I3-0336': {},
      'COM1-B108': {},
    });
    expect(groups).toEqual([['i3-0336', 'I3-0336']]);
  });
});

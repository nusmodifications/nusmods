import { describe, expect, it } from 'vitest';

import { buildQcNote } from './venue-qc';

describe('buildQcNote', () => {
  it('returns null for unknown buildings', () => {
    expect(buildQcNote('LT17', 1.2948, 103.774)).toBeNull();
    expect(buildQcNote('ZZZZ-01-01', 1.2948, 103.774)).toBeNull();
  });

  it('warns when the pin is far from the building centroid', () => {
    // COM1 centroid is 1.294826, 103.773973; the S16 centroid ~760 m away.
    const note = buildQcNote('COM1-B108', 1.296761, 103.780477);
    expect(note).toContain('Quality check');
    expect(note).toContain('⚠️');
    expect(note).toContain('COM1');
  });

  it('confirms a pin at the building centroid', () => {
    const note = buildQcNote('COM1-B108', 1.294826, 103.773973);
    expect(note).toContain('Quality check');
    expect(note).not.toContain('⚠️');
  });

  it('stays silent in the ambiguous middle band', () => {
    // ~190 m from the COM1 centroid: too far to confirm (<=150 m), too close
    // to warn (>250 m).
    expect(buildQcNote('COM1-B108', 1.296226, 103.774973)).toBeNull();
  });
});

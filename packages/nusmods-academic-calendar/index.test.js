import { describe, expect, it } from 'vitest';

import {
  getEffectiveSpecialTermAcadYear,
  isPreviousAySpecialTermActive,
  isUsingPreviousAySpecialTermData,
  scraperPeriod,
  shouldUsePreviousAyForSemester,
  validateScraperPeriod,
} from './index.js';

// Refer to packages/nusmods-academic-calendar/academic-calendar.json each AY's configs.

describe(isPreviousAySpecialTermActive, () => {
  it('returns true during previous AY Special Term I after AY migration', () => {
    expect(isPreviousAySpecialTermActive('2025/2026', new Date(2025, 4, 15))).toBe(true);
    expect(isPreviousAySpecialTermActive('2025/2026', new Date(2025, 4, 12))).toBe(true);
  });

  it('returns true during previous AY Special Term II after AY migration', () => {
    expect(isPreviousAySpecialTermActive('2025/2026', new Date(2025, 6, 1))).toBe(true);
    expect(isPreviousAySpecialTermActive('2025/2026', new Date(2025, 7, 10))).toBe(true);
  });

  it('returns false before previous AY Special Term I starts', () => {
    expect(isPreviousAySpecialTermActive('2025/2026', new Date(2025, 4, 1))).toBe(false);
    expect(isPreviousAySpecialTermActive('2025/2026', new Date(2025, 4, 11))).toBe(false);
  });

  it('returns false after new AY semester 1 starts', () => {
    expect(isPreviousAySpecialTermActive('2025/2026', new Date(2025, 7, 11))).toBe(false);
    expect(isPreviousAySpecialTermActive('2025/2026', new Date(2026, 0, 1))).toBe(false);
  });
});

describe(getEffectiveSpecialTermAcadYear, () => {
  it('auto-detects previous AY during overlap', () => {
    expect(getEffectiveSpecialTermAcadYear('2025/2026', null, new Date(2025, 4, 15))).toBe(
      '2024/2025',
    );
    expect(getEffectiveSpecialTermAcadYear('2025/2026', null, new Date(2025, 6, 1))).toBe(
      '2024/2025',
    );
    expect(getEffectiveSpecialTermAcadYear('2025/2026', null, new Date(2025, 7, 10))).toBe(
      '2024/2025',
    );
  });

  it('uses current AY outside overlap', () => {
    expect(getEffectiveSpecialTermAcadYear('2025/2026', null, new Date(2025, 7, 11))).toBe(
      '2025/2026',
    );
    expect(getEffectiveSpecialTermAcadYear('2025/2026', null, new Date(2025, 8, 1))).toBe(
      '2025/2026',
    );
  });

  it('uses manual override when configured', () => {
    expect(getEffectiveSpecialTermAcadYear('2025/2026', '2023/2024', new Date(2025, 6, 1))).toBe(
      '2023/2024',
    );
  });
});

describe(isUsingPreviousAySpecialTermData, () => {
  it('returns true only during overlap', () => {
    expect(isUsingPreviousAySpecialTermData('2025/2026', null, new Date(2025, 4, 15))).toBe(true);
    expect(isUsingPreviousAySpecialTermData('2025/2026', null, new Date(2025, 6, 1))).toBe(true);
    expect(isUsingPreviousAySpecialTermData('2025/2026', null, new Date(2025, 8, 1))).toBe(false);
  });
});

describe(shouldUsePreviousAyForSemester, () => {
  it('returns true for special term semesters during overlap', () => {
    expect(shouldUsePreviousAyForSemester(3, '2025/2026', null, new Date(2025, 4, 15))).toBe(true);
    expect(shouldUsePreviousAyForSemester(4, '2025/2026', null, new Date(2025, 6, 1))).toBe(true);
  });

  it('returns false for normal semesters during overlap', () => {
    expect(shouldUsePreviousAyForSemester(1, '2025/2026', null, new Date(2025, 6, 1))).toBe(false);
    expect(shouldUsePreviousAyForSemester(2, '2025/2026', null, new Date(2025, 6, 1))).toBe(false);
  });
});

describe('scraperPeriod', () => {
  it('ships a valid current period', () => {
    expect(scraperPeriod.academicYear).toMatch(/^\d{4}\/\d{4}$/);
    expect([1, 2, 3, 4]).toContain(scraperPeriod.semester);
  });
});

describe(validateScraperPeriod, () => {
  it('accepts consecutive years and a valid semester', () => {
    expect(() => validateScraperPeriod({ academicYear: '2026/2027', semester: 1 })).not.toThrow();
    expect(() => validateScraperPeriod({ academicYear: '2017/2018', semester: 4 })).not.toThrow();
  });

  it('rejects malformed academic years', () => {
    expect(() => validateScraperPeriod({ academicYear: '2026', semester: 1 })).toThrow(
      /academicYear/,
    );
    expect(() => validateScraperPeriod({ academicYear: '2026/2028', semester: 1 })).toThrow(
      /consecutive/,
    );
    expect(() => validateScraperPeriod({ semester: 1 })).toThrow(/academicYear/);
    expect(() => validateScraperPeriod(undefined)).toThrow(/academicYear/);
  });

  it('rejects non-string academic years', () => {
    expect(() => validateScraperPeriod({ academicYear: ['2026/2027'], semester: 1 })).toThrow(
      /string/,
    );
    expect(() => validateScraperPeriod({ academicYear: 20262027, semester: 1 })).toThrow(/string/);
  });

  it('rejects semesters outside 1-4', () => {
    expect(() => validateScraperPeriod({ academicYear: '2026/2027', semester: 0 })).toThrow(
      /semester/,
    );
    expect(() => validateScraperPeriod({ academicYear: '2026/2027', semester: 5 })).toThrow(
      /semester/,
    );
    expect(() => validateScraperPeriod({ academicYear: '2026/2027' })).toThrow(/semester/);
  });
});

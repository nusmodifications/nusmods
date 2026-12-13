const academicCalendar = require('./academic-calendar.json');
const scraperPeriod = require('./scraper-period.json');

const SPECIAL_TERM_SEMESTERS = [3, 4];

const ACADEMIC_YEAR_RE = /^(\d{4})\/(\d{4})$/;

/**
 * Validate the hand-edited scraper period config. Every consumer imports this
 * package, so a malformed file fails fast in CI everywhere instead of
 * silently serving the wrong academic year.
 */
function validateScraperPeriod(period) {
  const academicYear = period?.academicYear;
  // exec() stringifies its argument, so a non-string like ["2026/2027"]
  // would match — require an actual string first.
  if (typeof academicYear !== 'string') {
    throw new Error(
      `scraper-period.json: academicYear must be a "YYYY/YYYY" string, got ${JSON.stringify(academicYear)}`,
    );
  }
  const yearMatch = ACADEMIC_YEAR_RE.exec(academicYear);
  if (!yearMatch || Number(yearMatch[2]) !== Number(yearMatch[1]) + 1) {
    throw new Error(
      `scraper-period.json: academicYear must be "YYYY/YYYY" with consecutive years, got ${JSON.stringify(academicYear)}`,
    );
  }
  if (![1, 2, 3, 4].includes(period?.semester)) {
    throw new Error(
      `scraper-period.json: semester must be 1, 2, 3 or 4, got ${JSON.stringify(period?.semester)}`,
    );
  }
  return period;
}

validateScraperPeriod(scraperPeriod);

function subtractAcadYear(acadYear) {
  return acadYear.replace(/\d+/g, (year) => String(parseInt(year, 10) - 1));
}

function getSemesterStart(acadYear, semester) {
  const semesterConfig = academicCalendar[acadYear]?.[String(semester)];
  if (!semesterConfig) {
    return null;
  }

  const [year, month, day] = semesterConfig.start;
  return new Date(year, month - 1, day);
}

/**
 * Returns true when previous AY Special Term I or II is still in session after
 * config has switched to the new AY. Overlap runs from previous AY ST I start
 * until new AY Semester 1 starts.
 */
function isPreviousAySpecialTermActive(academicYear, date = new Date()) {
  const previousAcadYear = subtractAcadYear(academicYear);
  const specialTermStart = getSemesterStart(previousAcadYear, 3);
  const specialTermEnd = getSemesterStart(academicYear, 1);

  if (!specialTermStart || !specialTermEnd) {
    return false;
  }

  return date >= specialTermStart && date < specialTermEnd;
}

function getEffectiveSpecialTermAcadYear(
  academicYear,
  specialTermAcademicYear = null,
  date = new Date(),
) {
  if (specialTermAcademicYear) {
    return specialTermAcademicYear;
  }

  if (isPreviousAySpecialTermActive(academicYear, date)) {
    return subtractAcadYear(academicYear);
  }

  return academicYear;
}

function isUsingPreviousAySpecialTermData(
  academicYear,
  specialTermAcademicYear = null,
  date = new Date(),
) {
  return (
    getEffectiveSpecialTermAcadYear(academicYear, specialTermAcademicYear, date) !== academicYear
  );
}

function shouldUsePreviousAyForSemester(
  semester,
  academicYear,
  specialTermAcademicYear = null,
  date = new Date(),
) {
  if (!SPECIAL_TERM_SEMESTERS.includes(semester)) {
    return false;
  }

  return isUsingPreviousAySpecialTermData(academicYear, specialTermAcademicYear, date);
}

module.exports = {
  SPECIAL_TERM_SEMESTERS,
  academicCalendar,
  scraperPeriod,
  validateScraperPeriod,
  default: academicCalendar,
  subtractAcadYear,
  getSemesterStart,
  isPreviousAySpecialTermActive,
  getEffectiveSpecialTermAcadYear,
  isUsingPreviousAySpecialTermData,
  shouldUsePreviousAyForSemester,
};

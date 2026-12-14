/**
 * Runtime configuration for the NUSMods MCP server.
 *
 * The academic year defaults to the shared scraper config
 * (`packages/nusmods-academic-calendar/scraper-period.json`) — the same source
 * of truth the nus-v2 scraper reads — so the server tracks the current
 * academic year with no per-package yearly edit. `NUSMODS_ACAD_YEAR` is an
 * optional override, validated at startup. The upstreams default to the same
 * public endpoints the website uses and are overridable via environment
 * variables.
 */
import { scraperPeriod } from 'nusmods-academic-calendar';

const ACADEMIC_YEAR_OVERRIDE = process.env.NUSMODS_ACAD_YEAR;

if (ACADEMIC_YEAR_OVERRIDE != null && !/^\d{4}\/\d{4}$/.test(ACADEMIC_YEAR_OVERRIDE)) {
  throw new Error(
    'NUSMODS_ACAD_YEAR must be the academic year in "YYYY/YYYY" form. See mcp/.env.example.',
  );
}

const config = {
  // Academic year in "YYYY/YYYY" form, e.g. "2026/2027". Defaults to the
  // shared scraper config; NUSMODS_ACAD_YEAR overrides it when set.
  academicYear: ACADEMIC_YEAR_OVERRIDE || scraperPeriod.academicYear,

  // Public NUSMods v2 JSON API, hosted on the CDN.
  apiBaseUrl: process.env.NUSMODS_API_BASE_URL || 'https://api.nusmods.com',

  // Public ElasticSearch cluster that powers module search.
  elasticsearchBaseUrl:
    process.env.NUSMODS_ES_BASE_URL || 'https://nusmods-search.es.ap-southeast-1.aws.found.io:9243',

  // ElasticSearch index name for modules (current academic year only).
  elasticsearchIndex: 'modules_v2',

  // In-memory cache TTL for static JSON responses (1 hour). Module JSON is
  // static CDN content, so a generous TTL is safe.
  cacheTtlMs: 60 * 60 * 1000,
} as const;

export default config;

/** Convert an academic year to the URL segment form ("2026/2027" -> "2026-2027"). */
export function toUrlAcadYear(acadYear: string): string {
  return acadYear.replace('/', '-');
}

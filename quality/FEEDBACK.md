# Quality loop feedback

This file is the loop's memory. Read it before dispatching workers; append
decisions and review notes here; repeated notes get codified into rules
(`quality/rules/`) or allowlist entries (`quality/allowlist.json`). Newest
entries first.

## 2026-12-12 — Bootstrap

- Quality loop set up: ast-grep scan (`quality/scan.mjs` + `sgconfig.yml`),
  baseline, allowlist, and a GitHub Actions check on PRs and master.
- Baseline against master: 165 violations (115 eslint-disable, 13 ts-ignore,
  37 class components).
- Verified oxlint honours `eslint-disable` comments (probe: `debugger` with
  `no-debugger` denied; 0 errors with the comment, 1 without) — the existing
  ones are active suppressions, so batches must scrutinise each comment
  rather than bulk-delete.
- oxlint's `@typescript-eslint/ban-ts-comment` works when denied (caught all
  11 in parseString.ts), but 2 ts-ignores are invisible to it: they sit
  behind `eslint-disable-next-line` comments targeting that exact rule. A
  linter cannot see its own suppressions; the scan counts comment text, so
  it sees all 13.
- All `.ts`/`.tsx`/`.js` files are scanned with the Tsx grammar via
  `languageGlobs`, so one rule set covers them.
- Allowlisted: `ErrorBoundary.tsx` (error boundaries must be classes) and
  `react.test.tsx` (class fixtures under test).
- First batch: TBD (candidates: the 11 `ts-ignore` in
  `scrapers/nus-v2/src/services/requisite-tree/parseString.ts`; a
  `website/src/utils` slice for disables; one small class-component
  conversion).

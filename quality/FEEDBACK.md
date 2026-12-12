# Quality loop feedback

Protocol: this file is the loop's memory. Controllers read it before
dispatching workers; humans append review comments and decisions here;
repeated comments get codified into rules (`quality/rules/`) or the allowlist
(`quality/allowlist.json`). Newest entries first.

## 2026-12-12 — Bootstrap

- Loop built: ast-grep sensor (`quality/scan.mjs` + `sgconfig.yml`), ratchet
  baseline, allowlist, and a GitHub Actions gate on PRs and `master`.
- Verified oxlint honours `eslint-disable` comments (probe: `debugger` +
  `no-debugger` denied; 0 errors with the disable comment, 1 without) — the
  existing ones are active suppressions, not dead code. Burn-down must
  scrutinise each comment, not bulk-delete.
- All `.ts`/`.tsx`/`.js` files are scanned with the Tsx grammar via
  `languageGlobs` so a single rule set covers them.
- Allowlisted: `ErrorBoundary.tsx` (error boundaries must be classes) and
  `react.test.tsx` (class fixtures under test).
- First burn-down batch: TBD (candidates: the 11 `ts-ignore` in
  `scrapers/nus-v2/src/services/requisite-tree/parseString.ts`; a
  `website/src/utils/` slice for `eslint-disable`; one small class-component
  conversion).

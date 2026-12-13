# Quality loop feedback

This file is the loop's memory. Read it before dispatching workers; add new
entries at the top; repeated notes get codified into rules (`quality/rules/`)
or allowlist entries (`quality/allowlist.json`).

## 2026-12-13 — Review board and hardening pass

- Four independent reviews of the loop (security audit, red-team, code
  quality, rules & docs). Verdicts: sound design, no fail-open path in the
  gate, zero false positives in the current baseline. Hardening applied on
  the same branch:
  - `no-class-component` is now kind-based (anchored on `extends_clause`):
    catches type params on the class name, decorated/abstract classes, named
    class expressions, parenthesized bases and multi-line type arguments
    (the last found by a Greptile review comment, reproduced with a probe,
    fixed the same day); `SearchkitComponent` bases are matched too. The 4
    real Searchkit class components are allowlisted with reasons
    (conversion impractical); raw count 41 → 45, counted stays 37.
  - `no-eslint-disable` → `no-lint-disable`: counts both directive spellings
    (oxlint honours both); +3 in TestApi.ts. Baseline re-recorded: 168 total
    (118 + 13 + 37).
  - `no-ts-ignore` also covers `@ts-nocheck` (zero occurrences today);
    `.mts`/`.cts` added to languageGlobs.
  - scan.mjs: `--rule` no longer reports other rules as fixed; flag-like rule
    ids rejected; deterministic codepoint sorting; input validation (scan
    output must be an array, baseline counts must be non-negative integers,
    allowlist entries require a reason); execFileSync timeout.
  - Workflow: SHA-pinned actions, `persist-credentials: false`, 10-minute
    timeout, npm cache, and a baseline-integrity step (regenerate + diff)
    that fails hand-edited or stale baselines in CI.
- Correcting the 12-12 entry: of the 115 `eslint-disable` comments, 29
  definitively target rules oxlint 1.55 doesn't implement (`camelcase` ×10,
  `import/no-extraneous-dependencies` ×8, `no-underscore-dangle` ×6,
  `jsx-a11y/label-has-for` ×4, …) and many more target rules the config
  doesn't enable. They are inert relics — safe to delete once verified. Only
  comments naming enabled rules need fix-or-convert scrutiny. Batches triage
  per comment.
- Residual gaps accepted: aliased bases (`import { Component as C }`) are not
  matchable syntactically; `@ts-expect-error` is the sanctioned channel and
  is not counted (yet); count-based tracking does not catch same-file swaps
  (fix one violation, add another in the same file+rule) — a deliberate
  trade-off, since per-violation tracking would churn on line shifts.
- Deferred: lint-staged glob extension for `.mjs`/`.yml` (root cause of
  trailing-newline slips); `git ls-files`-based scanning to close the
  `.gitignore` blind spot (ast-grep applies gitignore mechanically, so one
  committed line can blind a tracked subtree — CODEOWNERS is the interim
  control); allowlist staleness warnings; `ast-grep test` fixtures.
- Decisions: the pinned CLI stays outside the lockfile (no Renovate rule;
  bumps are manual and deliberate). Required-status-check and CODEOWNERS
  changes are pending repo-admin decisions.

## 2026-12-12 — Bootstrap

- Quality loop set up: ast-grep scan (`quality/scan.mjs` + `sgconfig.yml`),
  baseline, allowlist, and a GitHub Actions check on PRs and master.
- Baseline against master: 165 violations (115 eslint-disable, 13 ts-ignore,
  37 class components) — superseded by the 2026-12-13 re-record (168).
- Verified oxlint honours `eslint-disable` comments (probe: `debugger` with
  `no-debugger` denied; 0 errors with the comment, 1 without) — but see
  2026-12-13: many of the 115 name rules oxlint doesn't implement or the
  config doesn't enable, so they are inert rather than active.
- oxlint's `@typescript-eslint/ban-ts-comment` works when denied (caught all
  11 in parseString.ts), but 2 ts-ignores are invisible to it: they sit
  behind `eslint-disable-next-line` comments targeting that exact rule. A
  linter cannot see its own suppressions; the scan counts comment text, so
  it sees all 13.
- All JS/TS-family files are scanned with the Tsx grammar via
  `languageGlobs`, so one rule set covers them.
- Allowlisted: `ErrorBoundary.tsx` (error boundaries must be classes) and
  `react.test.tsx` (class fixtures under test).
- First batch: TBD (candidates: the 11 `ts-ignore` in
  `scrapers/nus-v2/src/services/requisite-tree/parseString.ts`; a
  `website/src/utils` slice for disables; one small class-component
  conversion).

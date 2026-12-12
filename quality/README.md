# Quality loop

Keeps the codebase from getting worse while the existing violations get
fixed. Every suppression (`ts-ignore`, `eslint-disable`) and class component
is either fixed, allowlisted with a reason, or tracked in
`quality/baseline.json`. The CI check fails any PR that introduces new
violations; existing ones are worked down in batches until each count
reaches zero.

## Layout

| Artifact                        | What it does                                                                      |
| ------------------------------- | --------------------------------------------------------------------------------- |
| `sgconfig.yml` (repo root)      | ast-grep project config; scans all JS/TS files with one rule set                  |
| `quality/rules/*.yml`           | What counts as a violation                                                        |
| `quality/allowlist.json`        | Deliberate exceptions, each with a reason                                         |
| `quality/baseline.json`         | Current violation counts; these only go down                                      |
| `quality/scan.mjs`              | Runs the scan, compares against the baseline (`--check`), updates it (`--update`) |
| `quality/FEEDBACK.md`           | Decisions and review notes; read before every batch                               |
| `.github/workflows/quality.yml` | Runs the check on PRs and pushes to master                                        |

## Commands

```bash
pnpm quality          # report: counts per rule and file
pnpm quality:json     # violations as JSON (for picking batch targets)
pnpm quality:check    # fails if anything grew since the baseline (runs in CI)
pnpm quality:update   # record current counts as the new baseline (growth needs --force)
```

The ast-grep CLI is pinned inside `quality/scan.mjs` (`@ast-grep/cli`); there
are no workspace dependencies, so the check runs with just Node.

## Current rules

- `no-ts-ignore` — type-error suppressions. Fix the types, or use a justified
  `ts-expect-error` (it fails once the error is gone).
- `no-eslint-disable` — ESLint-era suppressions. oxlint still honours these
  comments (verified 2026-12-12), so each is an active suppression: fix the
  underlying issue, or keep it only as a justified `oxlint-disable`.
- `no-class-component` — class components; prefer function components. Error
  boundaries and test fixtures are allowlisted.

## Fixing violations in batches

1. `pnpm quality:json` lists every violation (file, line, text).
2. Pick a batch by rule and directory. Keep batches to disjoint file sets,
   PRs under ~400 lines, and at most four in flight at once.
3. Give each worker a spec with:
   - _Intent_ — why this cleanup exists.
   - _Acceptance criteria_ — e.g. "the rule count in these files is 0",
     `pnpm check` green in the touched package, no new suppressions added.
   - _Evidence_ — the commands run and their results, captured in the PR.
4. The PR fixes the violations, then runs `pnpm quality:update` and commits
   the lowered baseline in the same PR.
5. Repeat until a rule's count hits 0 or its remainder is allowlisted.
6. Append decisions and review notes to `FEEDBACK.md`; repeated notes become
   new rules or allowlist entries.

## Changing the loop

- **New rule** — add `quality/rules/<id>.yml`, run `pnpm quality` to size it,
  then `pnpm quality:update` to baseline it. Keep rule messages actionable.
- **New exception** — add an entry to `allowlist.json` with a reason, then
  `pnpm quality:update`.
- **Never grow the baseline** without `--force` and an explanation in the PR —
  the baseline diff is reviewed like code.

## End state per rule

When a rule's count reaches 0, move enforcement to whatever needs no custom
tooling:

- `no-ts-ignore` → enable `@typescript-eslint/ban-ts-comment` (deny) in the
  package's oxlint config, then delete the rule and its baseline entries.
  Verified working on oxlint 1.55 — with one caveat: the 2 existing
  ts-ignores in `Omelette.tsx` and `react.tsx` sit behind `eslint-disable`
  comments targeting that exact rule, which a linter cannot see. The
  text-based scan counts all 13.
- `no-eslint-disable` → no built-in lint rule exists yet (there is an
  experimental community plugin); this rule stays until one does.
- `no-class-component` → no lint rule exists; this stays a quality rule, or
  the category is dropped by decision.

Also on the roadmap: `ast-grep test` fixtures per rule so the rules themselves
are regression tested, and an independent reviewer worker for fix batches.

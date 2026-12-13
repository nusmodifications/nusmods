# Quality loop

Keeps the codebase from getting worse while the existing violations get
fixed. Every suppression (`@ts-ignore`, `@ts-nocheck`, lint-disable
directives) and class component is either fixed, allowlisted with a reason,
or tracked in `quality/baseline.json`. The CI check fails any PR that
introduces new violations; existing ones are worked down in batches until
each count reaches zero.

## Layout

| Artifact                        | What it does                                                                      |
| ------------------------------- | --------------------------------------------------------------------------------- |
| `sgconfig.yml` (repo root)      | ast-grep project config; scans all JS/TS files with one rule set                  |
| `quality/rules/*.yml`           | What counts as a violation                                                        |
| `quality/allowlist.json`        | Deliberate exceptions, each with a reason                                         |
| `quality/baseline.json`         | Current violation counts; these only go down                                      |
| `quality/scan.mjs`              | Runs the scan, compares against the baseline (`--check`), updates it (`--update`) |
| `.github/workflows/quality.yml` | Runs the check and a baseline-integrity step on PRs and pushes to master          |

## Commands

```bash
pnpm quality          # report: counts per rule and file
pnpm quality:json     # violations as JSON (for picking batch targets)
pnpm quality:check    # fails if anything grew since the baseline (runs in CI)
pnpm quality:update   # record current counts as the new baseline (growth needs --force)
```

The ast-grep CLI is pinned inside `quality/scan.mjs` (`@ast-grep/cli`,
fetched via npx and deliberately kept out of the lockfile — the repo's
`minimum-release-age` guard is pnpm-only and does not cover this path).
There are no workspace dependencies, so the check runs with just Node.

## Current rules

- `no-ts-ignore` — type-error suppressions (`@ts-ignore`, `@ts-nocheck`).
  Fix the types, or use a justified `ts-expect-error` (it fails once the
  error is gone). Matches comment _text_, so a comment that merely discusses
  a suppression counts too — reword it or allowlist with a reason.
- `no-lint-disable` — lint suppressions in both directive spellings; oxlint
  honours `eslint-disable*` and `oxlint-disable*`. Scrutinise each comment:
  many name rules oxlint doesn't implement or the config doesn't enable —
  those are inert relics, safe to delete once verified; only comments naming
  enabled rules need a fix or a justified conversion.
- `no-class-component` — class components, including wrapper bases like
  `SearchkitComponent`; prefer function components. Error boundaries, test
  fixtures and Searchkit-wired components are allowlisted. Residual gaps
  (none present in the repo): aliased or variable bases (`import {
Component as C }`, `const B = React.Component`) need type information to
  resolve; parenthesized generic bases, computed bases and comments inside
  the dotted name sit outside the grammar anchor. Closing them needs
  type-aware linting — see roadmap.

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
   the lowered baseline in the same PR. Rebase on master before running it;
   if `baseline.json` conflicts, resolve by re-running `pnpm quality:update`
   on the merged tree. CI's baseline-integrity step (regenerate and diff)
   fails stale or hand-edited baselines.
5. Repeat until a rule's count hits 0 or its remainder is allowlisted.
6. Repeated review notes become new rules or allowlist entries.

## Changing the loop

- **New rule** — add `quality/rules/<id>.yml`, run `pnpm quality` to size
  it, then `pnpm quality:update --force` to baseline it (a new rule's
  findings are growth by definition — say so in the PR).
- **New exception** — add an entry to `allowlist.json` with a reason (the
  scanner rejects entries without one), then `pnpm quality:update`.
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
- `no-lint-disable` → no built-in lint rule exists yet; the community plugin
  `oxlint-plugin-directive-comments` (`no-use` rule) is the candidate when
  it matures. The repo already enables `unicorn/no-abusive-eslint-disable`,
  which bans rule-less blanket disables.
- `no-class-component` → no lint rule exists; this stays a quality rule, or
  the category is dropped by decision.

Also on the roadmap: `ast-grep test` fixtures per rule so the rules
themselves are regression tested, an independent reviewer worker for fix
batches, and type-aware linting — the only way to close the aliased-base
gap in `no-class-component`.

# Quality loop

Slop control for this codebase, on the premise that _all code is slop except
mine_: every suppression and legacy pattern is either fixed, justified, or
tracked. The loop is a control system — sensor, baseline, controller,
actuator — that nudges the repo toward its ideal state and never lets it
regress.

## Layout

| Artifact                        | Role in the loop                                                                                           |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `sgconfig.yml` (repo root)      | ast-grep project config; maps all JS/TS files to the Tsx grammar so one rule set covers `.ts`/`.tsx`/`.js` |
| `quality/rules/*.yml`           | **Sensor** — what counts as a violation                                                                    |
| `quality/allowlist.json`        | Deliberate exceptions, each with a reason                                                                  |
| `quality/baseline.json`         | **Stabiliser** — ratchet state; counts only go down                                                        |
| `quality/scan.mjs`              | Sensor runner, ratchet gate (`--check`) and baseline writer (`--update`)                                   |
| `quality/FEEDBACK.md`           | **Human in the loop** — feedback file every loop iteration reads                                           |
| `.github/workflows/quality.yml` | **Loop trigger** — the gate runs on PRs and pushes to `master`                                             |

## Commands

```bash
pnpm quality          # human-readable report (counts vs baseline)
pnpm quality:json     # violations as JSON — input for controllers/dispatch
pnpm quality:check    # ratchet gate; exits 1 if anything grew (runs in CI)
pnpm quality:update   # record current state as the new baseline (growth needs --force)
```

The ast-grep CLI is pinned inside `quality/scan.mjs` (`@ast-grep/cli`); there
are no workspace dependencies, so the gate runs with just Node.

## Current rules

- `no-ts-ignore` — type-error suppressions. Fix the types, or use a justified
  `ts-expect-error` (it self-removes when the error goes away).
- `no-eslint-disable` — ESLint-era suppressions. oxlint _honours_ these
  comments (verified 2026-12-12), so each is an active suppression: scrutinise
  it, fix the underlying issue, or downgrade to a justified `oxlint-disable`.
- `no-class-component` — class components; prefer function components. Error
  boundaries and test fixtures are allowlisted.

## Running the loop

1. **Sensor** — `pnpm quality:json` lists every violation (file, line, text).
2. **Stabilise** — the CI gate fails any PR that grows the baseline, so the
   system stops getting worse before we work on making it better.
3. **Controller** — pick a batch of violations (by rule and directory, with
   disjoint file sets) and dispatch the actuator.
4. **Actuator** — a worker (Orca) with a spec containing:
   - _Intent_ — why this cleanup exists (the "why" a diff can't tell you).
   - _Acceptance criteria_ — e.g. "rule X count in these files is 0",
     `pnpm check` green in the touched package, no new suppressions added.
   - _Evidence_ — the commands run and their results, captured in the PR.
5. **Loop** — repeat batches until a rule's baseline hits 0 or its remaining
   violations are allowlisted with reasons. Trigger today: manual dispatch.
   Later: scheduled Orca automation, or label-triggered GitHub Actions agent
   runs (needs agent credentials in repo secrets).
6. **Human in the loop** — review comments and decisions get appended to
   `FEEDBACK.md`; controllers read it before dispatching. Repeated comments get
   codified into new rules or allowlist entries.
7. **Flow control** — at most 4 workers in flight, disjoint file sets, and each
   PR stays under ~400 lines (bigger PRs attract more defects).

## Changing the loop

- **New rule** — add `quality/rules/<id>.yml`, run `pnpm quality` to size it,
  then `pnpm quality:update` to baseline it. Keep rule messages actionable.
- **New exception** — add an entry to `allowlist.json` with a reason, then
  `pnpm quality:update`.
- **After a burn-down batch** — run `pnpm quality:update` and commit the
  lowered baseline _in the same PR_ as the fixes.
- **Never grow the baseline** without `--force` and an explanation in the PR —
  the baseline diff is reviewed like code.

## Roadmap

- `no-oxlint-disable` rule (3 violations today) once `no-eslint-disable` is
  burnt down, so suppressions can't just migrate to the new syntax.
- `ast-grep test` fixtures per rule so the rules themselves are regression
  tested (sample files with expected matches).
- Reviewer worker (the "argue" step): an independent agent with a different
  goal challenges each burn-down PR before merge; disagreements and their
  resolutions are recorded in `FEEDBACK.md`.
- Preview-environment evidence (the "prove" step) for component conversions.

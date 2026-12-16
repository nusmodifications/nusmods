#!/usr/bin/env node
// Quality scan for the NUSMods quality loop — see quality/README.md.
//
// Runs the pinned ast-grep CLI over the repo (project config: sgconfig.yml,
// rules: quality/rules/), aggregates matches per rule and file, filters
// quality/allowlist.json, and compares against quality/baseline.json.
//
// Usage:
//   node quality/scan.mjs             human-readable report
//   node quality/scan.mjs --json      violations as JSON (for picking batch targets)
//   node quality/scan.mjs --check     compare with the baseline; exits 1 if anything grew
//   node quality/scan.mjs --update    record current counts as the new baseline
//                                     (growth requires --force)
//   node quality/scan.mjs --rule ID   restrict to a single rule (never --update)

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

// Pinned so the check is reproducible everywhere; bump deliberately after review.
const AST_GREP_PKG = '@ast-grep/cli@0.51.3';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE_FILE = path.join(ROOT, 'quality', 'baseline.json');
const ALLOWLIST_FILE = path.join(ROOT, 'quality', 'allowlist.json');

function usageError(message) {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

// Codepoint ordering keeps output stable across machines and locales.
function cmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function cmpEntries([a], [b]) {
  return cmp(a, b);
}

function parseArgs(argv) {
  const args = { json: false, check: false, update: false, force: false, rule: null };
  for (let i = 0; i < argv.length; i += 1) {
    switch (argv[i]) {
      case '--json':
        args.json = true;
        break;
      case '--check':
        args.check = true;
        break;
      case '--update':
        args.update = true;
        break;
      case '--force':
        args.force = true;
        break;
      case '--rule':
        args.rule = argv[(i += 1)];
        if (!args.rule || args.rule.startsWith('-')) usageError('--rule needs a rule id');
        break;
      default:
        usageError(`Unknown argument: ${argv[i]}`);
    }
  }
  if ([args.json, args.check, args.update].filter(Boolean).length > 1) {
    usageError('Use only one of --json, --check or --update');
  }
  return args;
}

function loadJson(file, fallback) {
  if (!existsSync(file)) return fallback;
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    usageError(`${file} is not valid JSON: ${error.message}`);
  }
}

function validateData(baseline, allowlist) {
  for (const [ruleId, rule] of Object.entries(baseline.rules ?? {})) {
    if (!Number.isInteger(rule.total) || rule.total < 0) {
      usageError(`quality/baseline.json: invalid total for rule ${ruleId}`);
    }
    for (const [file, count] of Object.entries(rule.files ?? {})) {
      if (!Number.isInteger(count) || count < 0) {
        usageError(`quality/baseline.json: invalid count for ${file} (${ruleId})`);
      }
    }
  }
  for (const entry of allowlist) {
    if (typeof entry?.file !== 'string' || !entry.file) {
      usageError('quality/allowlist.json: every entry needs a file path');
    }
    if (typeof entry.reason !== 'string' || !entry.reason.trim()) {
      usageError(`quality/allowlist.json: entry for ${entry.file} needs a reason`);
    }
    if (entry.rule !== undefined && typeof entry.rule !== 'string') {
      usageError(`quality/allowlist.json: entry for ${entry.file} has an invalid rule`);
    }
  }
}

function runScan() {
  let stdout;
  try {
    stdout = execFileSync(
      'npx',
      ['-y', '-p', AST_GREP_PKG, 'ast-grep', 'scan', '--json=compact', '--globs', '!quality/**'],
      { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 300_000 },
    );
  } catch (error) {
    // Defensive: a non-zero exit usually means the scan failed and stdout is
    // empty; trust stdout only when it is non-empty.
    stdout = error.stdout?.toString() ?? '';
    if (!stdout.trim()) {
      process.stderr.write(`ast-grep scan failed:\n${error.stderr?.toString() ?? error.message}\n`);
      process.exit(2);
    }
  }
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    usageError('ast-grep scan produced unparseable output');
  }
  if (!Array.isArray(parsed)) {
    usageError('ast-grep scan produced unexpected output');
  }
  return parsed;
}

function buildState(args, allowlist) {
  const matches = runScan().filter((match) => {
    if (args.rule && match.ruleId !== args.rule) return false;
    return !allowlist.some(
      (entry) => entry.file === match.file && (!entry.rule || entry.rule === match.ruleId),
    );
  });
  const state = new Map();
  for (const match of matches) {
    let rule = state.get(match.ruleId);
    if (!rule) {
      rule = { total: 0, files: new Map(), violations: [] };
      state.set(match.ruleId, rule);
    }
    rule.total += 1;
    rule.files.set(match.file, (rule.files.get(match.file) ?? 0) + 1);
    rule.violations.push({
      file: match.file,
      line: match.range.start.line + 1,
      text: match.text.split('\n', 1)[0].trim().slice(0, 160),
    });
  }
  for (const rule of state.values()) {
    rule.violations.sort((a, b) => cmp(a.file, b.file) || a.line - b.line);
  }
  return state;
}

// Compare current state against the baseline. `grew` = files over the baseline;
// `fixed` = violations resolved since the baseline was recorded.
function compare(state, baseline) {
  const grew = [];
  let fixed = 0;
  const baseRules = baseline.rules ?? {};
  for (const [ruleId, rule] of state) {
    const files = baseRules[ruleId]?.files ?? {};
    for (const [file, count] of rule.files) {
      const base = files[file] ?? 0;
      if (count > base) grew.push({ rule: ruleId, file, baseline: base, current: count });
    }
  }
  for (const [ruleId, baseRule] of Object.entries(baseRules)) {
    const files = state.get(ruleId)?.files;
    for (const [file, count] of Object.entries(baseRule.files ?? {})) {
      const now = files?.get(file) ?? 0;
      if (now < count) fixed += count - now;
    }
  }
  grew.sort((a, b) => cmp(a.file, b.file) || cmp(a.rule, b.rule));
  return { grew, fixed };
}

function printReport(state, baseline, filtered) {
  const out = [`Quality loop report (${AST_GREP_PKG})`, ''];
  if (state.size === 0) out.push('No violations.');
  for (const [ruleId, rule] of [...state].sort(cmpEntries)) {
    const baseTotal = baseline.rules?.[ruleId]?.total ?? 0;
    const delta = rule.total - baseTotal;
    const deltaText = delta === 0 ? '' : ` (${delta > 0 ? '+' : ''}${delta} vs baseline)`;
    out.push(`${ruleId}: ${rule.total}${deltaText}`);
    for (const [file, count] of [...rule.files].sort(cmpEntries)) {
      out.push(`  ${String(count).padStart(3)}  ${file}`);
    }
    out.push('');
  }
  // Baseline-derived "all fixed" claims are only meaningful unfiltered: under
  // --rule the other rules simply were not scanned.
  if (!filtered) {
    for (const [ruleId, baseRule] of Object.entries(baseline.rules ?? {})) {
      if (!state.has(ruleId) && baseRule.total > 0) {
        out.push(`${ruleId}: 0 (-${baseRule.total} vs baseline) — all fixed`);
        out.push('');
      }
    }
  }
  process.stdout.write(`${out.join('\n')}\n`);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.update && args.rule) {
    usageError('--update cannot be combined with --rule (partial baselines are not allowed)');
  }
  const allowlist = loadJson(ALLOWLIST_FILE, []);
  const baseline = loadJson(BASELINE_FILE, { version: 1, rules: {} });
  validateData(baseline, allowlist);
  const state = buildState(args, allowlist);

  if (args.json) {
    const rules = {};
    for (const [ruleId, rule] of [...state].sort(cmpEntries)) {
      rules[ruleId] = { total: rule.total, violations: rule.violations };
    }
    process.stdout.write(`${JSON.stringify({ astGrep: AST_GREP_PKG, rules }, null, 2)}\n`);
    return;
  }

  if (args.check) {
    const { grew, fixed } = compare(state, baseline);
    if (grew.length > 0) {
      process.stderr.write(
        [
          `${grew.length} rule/file pair(s) have more violations than quality/baseline.json:`,
          ...grew.map((g) => `  ${g.file} — ${g.rule}: ${g.current} (baseline ${g.baseline})`),
          'Fix them, or if the increase is deliberate run',
          '`pnpm quality:update --force` and explain it in the PR.',
          '',
        ].join('\n'),
      );
      process.exit(1);
    }
    process.stdout.write('OK — no new violations.\n');
    if (fixed > 0 && !args.rule) {
      process.stdout.write(
        `${fixed} violation(s) were fixed since the baseline. Run \`pnpm quality:update\` to lower it.\n`,
      );
    }
    return;
  }

  if (args.update) {
    const { grew } = compare(state, baseline);
    if (grew.length > 0 && !args.force) {
      process.stderr.write(
        [
          `Refusing to grow the baseline: ${grew.length} rule/file pair(s) exceed it:`,
          ...grew.map((g) => `  ${g.file} — ${g.rule}: ${g.current} (baseline ${g.baseline})`),
          'Re-run with --force only if this growth is a deliberate, reviewed decision.',
          '',
        ].join('\n'),
      );
      process.exit(1);
    }
    const rules = {};
    for (const [ruleId, rule] of [...state].sort(cmpEntries)) {
      const files = {};
      for (const [file, count] of [...rule.files].sort(cmpEntries)) files[file] = count;
      rules[ruleId] = { total: rule.total, files };
    }
    writeFileSync(BASELINE_FILE, `${JSON.stringify({ version: 1, rules }, null, 2)}\n`);
    const totals =
      [...state].map(([id, rule]) => `${id}=${rule.total}`).join(', ') || 'no violations';
    const warning = grew.length > 0 ? ' WARNING: the baseline grew — justify this in the PR.' : '';
    process.stdout.write(`Baseline updated (${totals}).${warning}\n`);
    return;
  }

  printReport(state, baseline, Boolean(args.rule));
}

main();

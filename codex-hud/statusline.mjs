// Status line wrapper: prints claude-hud's output unchanged, then two Codex lines
// in the same layout and colours:
//    [GPT-6.2-Sol ○ low]                       model/effort in effect (config.toml)
//    Usage █░░░░░░░░░ 8% (resets in 3h 55m)    5-hour usage (+ weekly when high)
// Usage and the model list come from cache.json, refreshed in the background by
// fetch-usage.mjs, so rendering never waits on Codex.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EFFORT_SYMBOLS, dir, fetchInProgress, hudTheme, readCache, resolve } from './codex-config.mjs';

const hudEntry = path.join(
  process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'),
  'plugins', 'claude-hud', 'statusline.mjs',
);
const REFRESH_MS = 5 * 60_000; // ask Codex again 5 minutes after the last attempt
const STALE_MS = 30 * 60_000; // mark numbers as old 30 minutes after the last success

const stdin = fs.readFileSync(0);

// 1. claude-hud, unchanged.
const hud = spawnSync(process.execPath, [hudEntry], {
  input: stdin,
  encoding: 'utf8',
  timeout: 10_000,
});
const hudOut = (hud.stdout ?? '').replace(/\n+$/, '');

// 2. Codex.
const cache = readCache();
const now = Date.now();
const lastAttempt = cache?.lastAttemptAt ?? cache?.fetchedAt ?? 0;
if (now - lastAttempt > REFRESH_MS && !fetchInProgress()) {
  spawn(process.execPath, [path.join(dir, 'fetch-usage.mjs')], { detached: true, stdio: 'ignore' }).unref();
}

let cwd;
try {
  const input = JSON.parse(stdin.toString('utf8'));
  cwd = input.workspace?.current_dir ?? input.cwd;
} catch {}

const t = hudTheme();

const until = (resetsAt) => {
  if (!resetsAt) return '';
  let mins = Math.max(0, Math.round((resetsAt * 1000 - now) / 60_000));
  const d = Math.floor(mins / 1440);
  mins -= d * 1440;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
};

// Line 1: model badge, e.g. [GPT-6.2-Sol ○ low].
const sel = resolve(cwd, cache);
const effort = sel.effort ? ` ${EFFORT_SYMBOLS[sel.effort] ? `${EFFORT_SYMBOLS[sel.effort]} ` : ''}${sel.effort}` : '';
const fromProject = sel.modelSource === 'project' || sel.effortSource === 'project';
const modelLine = `${t.model(`[${sel.displayName ?? 'Codex'}${effort}]`)}${fromProject ? t.dim(' (project)') : ''}`;

// Line 2: usage, as claude-hud draws it. The weekly window joins only at or above
// sevenDayThreshold, and then the 5-hour bar is named "5h":
//    Usage 5h █░░░░░░░░░ 8% (resets in 3h 55m) | Weekly ████████░░ 82% (resets in 2d 4h)
// After a failed refresh the last good numbers stay, marked old.
const usedPct = (w) => (typeof w?.usedPercent === 'number' ? Math.round(w.usedPercent) : null);
const windowText = (pct, resetsAt) => {
  const reset = until(resetsAt);
  return `${t.quotaBar(pct)} ${t.quotaPercent(pct)}${reset ? ` (resets in ${reset})` : ''}`;
};

const rl = cache?.rateLimits;
const fiveHour = usedPct(rl?.primary);
const weekly = usedPct(rl?.secondary);
const showWeekly = weekly !== null && (weekly >= t.sevenDayThreshold || fiveHour === null);
let usageLine;
if (fiveHour !== null || showWeekly) {
  const parts = [];
  if (fiveHour !== null) {
    parts.push(`${t.label('Usage')} ${showWeekly ? `${t.label('5h')} ` : ''}${windowText(fiveHour, rl.primary.resetsAt)}`);
  }
  if (showWeekly) {
    const weeklyPart = `${t.label('Weekly')} ${windowText(weekly, rl.secondary.resetsAt)}`;
    parts.push(fiveHour === null ? `${t.label('Usage')} ${weeklyPart}` : weeklyPart);
  }
  usageLine = parts.join(' | ');
  if (rl.rateLimitReachedType) usageLine += t.critical(' limit reached');
  if (now - (cache.fetchedAt ?? 0) > STALE_MS) usageLine += t.dim(' (old)');
} else if (cache?.error) {
  usageLine = t.dim(`Usage unavailable (${cache.error})`);
} else {
  usageLine = t.dim('Usage loading…');
}

process.stdout.write(`${hudOut ? `${hudOut}\n` : ''}${modelLine}\n${usageLine}\n`);

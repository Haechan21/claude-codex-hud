// Shared helpers for the Codex part of the status line and /codex-model:
// paths, the usage cache, which model/effort Codex will use for a directory,
// editing Codex's config.toml, and claude-hud's colours so both blocks match.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const dir = path.dirname(fileURLToPath(import.meta.url));
export const cacheFile = path.join(dir, 'cache.json');
export const lockFile = path.join(dir, 'fetch.lock');
export const FETCH_TIMEOUT_MS = 20_000;
export const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
export const globalConfig = path.join(codexHome, 'config.toml');

export const claudeStateFile = path.join(dir, 'claude-state.json');

// Same symbols as claude-hud's effort badge (src/effort.ts).
export const EFFORT_SYMBOLS = { low: '○', medium: '◔', high: '◑', xhigh: '◕', max: '●' };

// "Opus 5.5 ◑ high" / "GPT-6.2-Sol ○ low"; ultra and unknown levels as plain text.
export function badgeText(name, effort) {
  if (!effort) return name;
  const sym = EFFORT_SYMBOLS[effort];
  return `${name} ${sym ? `${sym} ` : ''}${effort}`;
}

// Time until a unix-seconds timestamp, as claude-hud writes it: 45m, 3h 5m, 6d 22h.
export function untilText(resetsAt, now = Date.now()) {
  if (!resetsAt) return '';
  let mins = Math.max(0, Math.round((resetsAt * 1000 - now) / 60_000));
  const d = Math.floor(mins / 1440);
  mins -= d * 1440;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

export function readCache() {
  try { return JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch { return null; }
}

// ---------------------------------------------------------------------------
// Claude's side, for the Codex footer: what Claude Code last gave its status line.

// Usage is kept from the previous write when this input carries none (Claude Code
// can render before its first API response), and dated separately for "(old)".
export function writeClaudeState(input) {
  const win = (w) => (typeof w?.used_percentage === 'number'
    ? { usedPercent: w.used_percentage, resetsAt: w.resets_at ?? null } : null);
  const model = input.model?.display_name ?? input.model?.id ?? null;
  if (!model) return;
  const now = Date.now();
  const fiveHour = win(input.rate_limits?.five_hour);
  const sevenDay = win(input.rate_limits?.seven_day);
  const prev = (fiveHour || sevenDay) ? null : readClaudeState();
  const state = {
    updatedAt: now,
    model,
    effort: input.effort?.level ?? null,
    fiveHour: prev ? prev.fiveHour ?? null : fiveHour,
    sevenDay: prev ? prev.sevenDay ?? null : sevenDay,
    usageAt: prev ? prev.usageAt ?? prev.updatedAt ?? null : now,
  };
  try {
    const tmp = `${claudeStateFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, claudeStateFile);
  } catch {}
}

export function readClaudeState() {
  try { return JSON.parse(fs.readFileSync(claudeStateFile, 'utf8')); } catch { return null; }
}

// True while a fetch started less than two timeouts ago is still holding the lock.
export function fetchInProgress() {
  try { return Date.now() - fs.statSync(lockFile).mtimeMs < FETCH_TIMEOUT_MS * 2; } catch { return false; }
}

// ---------------------------------------------------------------------------
// Codex config.toml (only the few keys we need; not a full TOML parser)

// Top-level `key = "value"` pairs only (before the first [table]).
export function readTopLevel(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return null; }
  const out = {};
  for (const line of text.split('\n')) {
    if (/^\s*\[/.test(line)) break;
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*["']([^"']*)["']/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

// Set (or with value null, remove) top-level keys, keeping everything else.
// Writes through a temp file so Codex or the ChatGPT app never reads half a file.
export function writeTopLevel(file, updates) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch {}
  const added = Object.entries(updates)
    .filter(([, v]) => v != null)
    .map(([k, v]) => `${k} = ${JSON.stringify(v)}`);
  if (!text && !added.length) return; // nothing to remove from a missing file

  const lines = text ? text.split('\n') : [];
  let firstTable = lines.findIndex((l) => /^\s*\[/.test(l));
  if (firstTable < 0) firstTable = lines.length;
  const head = lines.slice(0, firstTable).filter((l) => {
    const k = l.match(/^\s*([A-Za-z0-9_]+)\s*=/)?.[1];
    return !(k && k in updates);
  });
  let out = [...added, ...head, ...lines.slice(firstTable)].join('\n');
  if (!out.endsWith('\n')) out += '\n';

  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (text) fs.copyFileSync(file, `${file}.bak`);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, out);
  fs.renameSync(tmp, file);
}

// Nearest .codex/config.toml from cwd up to the project root (the first folder
// holding .git), like Codex; never $HOME itself, whose .codex is the global one.
export function findProjectConfig(cwd) {
  if (!cwd) return null;
  const home = os.homedir();
  let d = path.resolve(cwd);
  while (d !== home) {
    const f = path.join(d, '.codex', 'config.toml');
    if (path.join(d, '.codex') !== codexHome && fs.existsSync(f)) return f;
    const parent = path.dirname(d);
    if (parent === d || fs.existsSync(path.join(d, '.git'))) return null;
    d = parent;
  }
  return null;
}

// Folders marked `trust_level = "trusted"` under [projects."<dir>"] in the
// global config. Codex ignores a project's .codex/config.toml unless its
// folder (or a parent) is trusted.
export function trustedDirs() {
  let text;
  try { text = fs.readFileSync(globalConfig, 'utf8'); } catch { return []; }
  const out = [];
  let current = null;
  for (const line of text.split('\n')) {
    const h = line.match(/^\s*\[projects\.(?:"([^"]+)"|'([^']+)')\]\s*$/);
    if (h) { current = h[1] ?? h[2]; continue; }
    if (/^\s*\[/.test(line)) { current = null; continue; }
    if (current && /^\s*trust_level\s*=\s*["']trusted["']/.test(line)) out.push(path.resolve(current));
  }
  return out;
}

export function isTrusted(projectDir) {
  const d = path.resolve(projectDir);
  return trustedDirs().some((t) => d === t || d.startsWith(t + path.sep));
}

// The model and effort Codex will use in cwd, and where each came from:
// { model, effort, displayName, modelSource, effortSource, projectFile, projectIgnored }
export function resolve(cwd, cache = readCache()) {
  const layers = [];
  const proj = findProjectConfig(cwd);
  const projTrusted = proj ? isTrusted(path.dirname(path.dirname(proj))) : false;
  if (proj && projTrusted) layers.push({ name: 'project', values: readTopLevel(proj) ?? {} });
  layers.push({ name: 'global', values: readTopLevel(globalConfig) ?? {} });

  const pick = (key) => {
    for (const l of layers) if (l.values[key]) return { value: l.values[key], source: l.name };
    return null;
  };

  const models = cache?.models ?? [];
  const m = pick('model');
  const model = m?.value ?? models.find((x) => x.isDefault)?.model ?? null;
  const info = models.find((x) => x.model === model);
  const e = pick('model_reasoning_effort');
  const effort = e?.value ?? info?.defaultEffort ?? null;
  return {
    model,
    effort,
    displayName: info?.displayName ?? model,
    modelSource: m?.source ?? (model ? 'account default' : 'unknown'),
    effortSource: e?.source ?? (effort ? 'model default' : 'unknown'),
    projectFile: proj,
    projectIgnored: !!proj && !projTrusted,
  };
}

// ---------------------------------------------------------------------------
// claude-hud look: the same defaults and config.json overrides it uses for the
// model badge, labels and usage bars (src/render/colors.ts, src/render/frame.ts).

const hudConfigFile = path.join(
  process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'),
  'plugins', 'claude-hud', 'config.json',
);

const ANSI_BY_NAME = {
  dim: '\x1b[2m', red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m',
  magenta: '\x1b[35m', cyan: '\x1b[36m', brightBlue: '\x1b[94m', brightMagenta: '\x1b[95m',
};
const RESET = '\x1b[0m';

function ansi(value, fallback) {
  if (typeof value === 'number') return `\x1b[38;5;${value}m`;
  if (typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value)) {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16));
    return `\x1b[38;2;${r};${g};${b}m`;
  }
  return ANSI_BY_NAME[value] ?? ANSI_BY_NAME[fallback];
}

// claude-hud's config.json with the defaults it applies for the settings we mirror.
export function hudSettings() {
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(hudConfigFile, 'utf8')); } catch {}
  const display = cfg.display ?? {};
  return {
    colors: cfg.colors ?? {},
    contextWarningAt: display.contextWarningThreshold ?? 70,
    contextCriticalAt: display.contextCriticalThreshold ?? 85,
    usageWarningAt: display.usageWarningThreshold ?? 75,
    usageCriticalAt: display.usageCriticalThreshold ?? 90,
    sevenDayThreshold: display.sevenDayThreshold ?? 80, // 0 = always show weekly
  };
}

// Which band a usage percentage falls in: 'normal' | 'warning' | 'critical'.
export function usageBand(pct, s = hudSettings()) {
  return pct >= s.usageCriticalAt ? 'critical' : pct >= s.usageWarningAt ? 'warning' : 'normal';
}

export function hudTheme() {
  const s = hudSettings();
  const { colors } = s;
  const paint = (value, fallback) => (text) => `${ansi(value, fallback)}${text}${RESET}`;

  const quotaColor = (pct) => ({
    critical: ansi(colors.critical, 'red'),
    warning: ansi(colors.usageWarning, 'brightMagenta'),
    normal: ansi(colors.usage, 'brightBlue'),
  })[usageBand(pct, s)];

  // claude-hud renders at COLUMNS - 4 and narrows bars below 100 / 60 columns.
  const cols = Number.parseInt(process.env.COLUMNS ?? '', 10);
  const width = cols > 0 ? cols - 4 : null;
  const barWidth = width === null || width >= 100 ? 10 : width >= 60 ? 6 : 4;

  return {
    sevenDayThreshold: s.sevenDayThreshold,
    model: paint(colors.model, 'cyan'),
    label: paint(colors.label, 'dim'),
    dim: paint(undefined, 'dim'),
    critical: paint(colors.critical, 'red'),
    quotaPercent: (pct) => `${quotaColor(pct)}${pct}%${RESET}`,
    quotaBar: (pct) => {
      const p = Math.min(100, Math.max(0, pct));
      const filled = Math.round((p / 100) * barWidth);
      return `${quotaColor(p)}${(colors.barFilled ?? '█').repeat(filled)}`
        + `${ANSI_BY_NAME.dim}${(colors.barEmpty ?? '░').repeat(barWidth - filled)}${RESET}`;
    },
  };
}

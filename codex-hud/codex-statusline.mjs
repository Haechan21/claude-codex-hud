// Codex CLI footer provider: the mirror of statusline.mjs for Codex. It is an MCP
// server over stdio (newline-delimited JSON-RPC) using Codex's experimental
// "Custom status line" (feature tui_extensions_statusline). Codex sends its
// thread snapshot with each resources/read; we answer with a UI tree:
//
//    [GPT-6.2-Sol ◔ medium] │ Project
//    Context ███░░░░░░░ 26% │ Usage █░░░░░░░░░ 8% (resets in 3h 49m)
//    [Opus 5.5 ◔ medium]
//    Usage ██░░░░░░░░ 17% (resets in 4h 18m)
//
// Lines 1-2 come from Codex's snapshot. Lines 3-4 are what Claude Code last gave
// its status line (claude-state.json, written by statusline.mjs), marked "(old)"
// after 30 minutes. Colours and thresholds follow claude-hud's config.json.
import path from 'node:path';
import { badgeText, hudSettings, readClaudeState, untilText } from './codex-config.mjs';

const URI = 'ui://claude-codex-hud/footer';
const TOOL = {
  name: 'statusline',
  title: 'Claude HUD (Codex + Claude)',
  description: 'Show Codex model, context and usage, plus Claude Code model and usage, in the Codex footer.',
  inputSchema: { type: 'object', properties: {} },
  _meta: { 'openai/ui': { entrypoints: [{ type: 'statusline', resourceUri: URI }] } },
};
const CLAUDE_STALE_MS = 30 * 60_000;
const BAR_WIDTH = 10;

// ---------------------------------------------------------------------------
// Rendering

// claude-hud colour setting -> Codex UI colour (named ANSI or #rrggbb). Codex has
// no bright variants or 256-colour indices, so those map to the nearest name.
const NAME_MAP = { brightBlue: 'blue', brightMagenta: 'magenta', dim: 'status-metadata' };
function color(value, fallback) {
  if (typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value)) return value;
  if (typeof value === 'string') return NAME_MAP[value] ?? value;
  return fallback;
}

const text = (s, c) => (c ? { type: 'text', props: { color: c }, children: [s] } : s);
const line = (...children) => ({ type: 'text', children: children.flat(Infinity).filter((x) => x !== null && x !== '') });

function makeTheme(s) {
  const c = s.colors;
  const band = (pct, warnAt, critAt, normal, warning) => (pct >= critAt
    ? color(c.critical, 'red') : pct >= warnAt ? warning : normal);
  return {
    model: color(c.model, 'cyan'),
    project: color(c.project, 'yellow'),
    label: color(c.label, 'status-metadata'),
    dim: 'status-metadata',
    critical: color(c.critical, 'red'),
    usage: (pct) => band(pct, s.usageWarningAt, s.usageCriticalAt,
      color(c.usage, 'blue'), color(c.usageWarning, 'magenta')),
    context: (pct) => band(pct, s.contextWarningAt, s.contextCriticalAt,
      color(c.context, 'green'), color(c.warning, 'yellow')),
  };
}

function bar(pct, col, s) {
  const p = Math.min(100, Math.max(0, pct));
  const filled = Math.round((p / 100) * BAR_WIDTH);
  return [
    text((s.colors.barFilled ?? '█').repeat(filled), col),
    text((s.colors.barEmpty ?? '░').repeat(BAR_WIDTH - filled), 'status-metadata'),
  ];
}

// "<bar> 8% (resets in 3h 49m)"
function windowParts(pct, resetsAt, t, s, now) {
  const p = Math.round(pct);
  const reset = untilText(resetsAt, now);
  return [...bar(p, t.usage(p), s), ' ', text(`${p}%`, t.usage(p)), reset ? ` (resets in ${reset})` : ''];
}

// "Usage 5h <…> | Weekly <…>", weekly only at/above sevenDayThreshold (or when
// there is no 5-hour window), exactly as claude-hud does.
function usageParts(fiveHour, sevenDay, t, s, now) {
  const showWeekly = sevenDay && (sevenDay.usedPercent >= s.sevenDayThreshold || !fiveHour);
  const parts = [];
  if (fiveHour) {
    parts.push([text('Usage', t.label), ' ', showWeekly ? [text('5h', t.label), ' '] : [],
      ...windowParts(fiveHour.usedPercent, fiveHour.resetsAt, t, s, now)]);
  }
  if (showWeekly) {
    parts.push([fiveHour ? [] : [text('Usage', t.label), ' '], text('Weekly', t.label), ' ',
      ...windowParts(sevenDay.usedPercent, sevenDay.resetsAt, t, s, now)]);
  }
  return parts.flatMap((p, i) => (i ? [' | ', ...p.flat()] : p.flat()));
}

function codexLines(state, t, s, now) {
  const thread = state.thread ?? {};
  const model = thread.model ?? {};
  const name = model.display_name || model.id || 'Codex';
  const cwd = thread.workspace?.cwd;

  const first = line(
    text(`[${badgeText(name, model.reasoning_level)}]`, t.model),
    cwd ? [' │ ', text(path.basename(cwd), t.project)] : [],
  );

  const second = [];
  const ctx = thread.usage?.context?.used_percentage;
  if (typeof ctx === 'number') {
    const p = Math.round(ctx);
    second.push(text('Context', t.label), ' ', ...bar(p, t.context(p), s), ' ', text(`${p}%`, t.context(p)));
  }
  const limits = state.account?.rate_limits ?? [];
  const rl = limits.find((l) => l.limit_id === 'codex') ?? limits[0];
  const win = (w) => (typeof w?.used_percent === 'number'
    ? { usedPercent: w.used_percent, resetsAt: w.resets_at } : null);
  const usage = usageParts(win(rl?.primary_limit), win(rl?.secondary_limit), t, s, now);
  if (usage.length) {
    if (second.length) second.push(' │ ');
    second.push(...usage);
  }
  return second.length ? [first, line(second)] : [first];
}

function claudeLines(t, s, now) {
  const c = readClaudeState();
  if (!c?.model) return [line(text('[Claude]', t.model), text(' no data yet (open Claude Code once)', t.dim))];
  const first = line(text(`[${badgeText(c.model, c.effort)}]`, t.model));
  const usage = usageParts(c.fiveHour, c.sevenDay, t, s, now);
  if (!usage.length) return [first];
  const old = now - (c.usageAt ?? c.updatedAt ?? 0) > CLAUDE_STALE_MS ? [text(' (old)', t.dim)] : [];
  return [first, line(usage, old)];
}

function render(state, now = Date.now()) {
  const s = hudSettings();
  const t = makeTheme(s);
  return { type: 'col', props: { gap: 0 }, children: [...codexLines(state, t, s, now), ...claudeLines(t, s, now)] };
}

// ---------------------------------------------------------------------------
// MCP over stdio

function respond(method, params = {}) {
  switch (method) {
    case 'initialize':
      return {
        protocolVersion: '2025-06-18',
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: 'claude-codex-hud', version: '1.0' },
      };
    case 'ping':
      return {};
    case 'tools/list':
      return { tools: [TOOL] };
    case 'tools/call':
      if (params.name !== TOOL.name) throw Object.assign(new Error('Unknown tool name'), { code: -32602 });
      return { content: [{ type: 'text', text: `The statusline resource is ${URI}.` }] };
    case 'resources/list':
      return { resources: [{ name: 'footer', uri: URI, mimeType: 'application/json' }] };
    case 'resources/templates/list':
      return { resourceTemplates: [] };
    case 'resources/read': {
      if (params.uri !== URI) throw Object.assign(new Error('Unknown resource URI'), { code: -32602 });
      const state = params._meta?.['com.openai/codex-statusline-state'] ?? {};
      return { contents: [{ uri: URI, mimeType: 'application/json', text: JSON.stringify(render(state)) }] };
    }
    default:
      throw Object.assign(new Error('Method not found'), { code: -32601 });
  }
}

function handle(lineText) {
  let req;
  try { req = JSON.parse(lineText); } catch {
    return { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } };
  }
  if (!req || typeof req.method !== 'string') {
    return { jsonrpc: '2.0', id: req?.id ?? null, error: { code: -32600, message: 'Invalid request' } };
  }
  if (!('id' in req)) return null; // notification
  try {
    return { jsonrpc: '2.0', id: req.id, result: respond(req.method, req.params) };
  } catch (e) {
    return { jsonrpc: '2.0', id: req.id, error: { code: e.code ?? -32603, message: e.message } };
  }
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const l = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!l) continue;
    const reply = handle(l);
    if (reply) process.stdout.write(`${JSON.stringify(reply)}\n`);
  }
});

// Asks the local Codex app-server for the account's rate limits and model list,
// and caches them in cache.json. Started in the background by statusline.mjs,
// and with --force (ignore a running fetch) by codex-model.mjs.
// A failed fetch keeps the last good numbers and only records the error.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FETCH_TIMEOUT_MS, cacheFile, fetchInProgress, lockFile, readCache } from './codex-config.mjs';

if (!process.argv.includes('--force') && fetchInProgress()) process.exit(0);
fs.writeFileSync(lockFile, String(process.pid));

const codex = [
  process.env.CODEX_BIN,
  path.join(os.homedir(), '.local/bin/codex'),
  '/opt/homebrew/bin/codex',
  '/usr/local/bin/codex',
].find((p) => p && fs.existsSync(p)) ?? 'codex';

const result = {}; // rateLimits, models, error
let answered = 0;
let done = false;
let child;

function finish(error) {
  if (done) return;
  done = true;
  const previous = readCache() ?? {};
  const next = {
    rateLimits: result.rateLimits ?? previous.rateLimits ?? null,
    models: result.models?.length ? result.models : previous.models ?? [],
    error: error ?? result.error ?? null,
    // Only a successful usage read counts as fresh; failures retry after the refresh interval.
    fetchedAt: result.rateLimits ? Date.now() : previous.fetchedAt ?? 0,
    lastAttemptAt: Date.now(),
  };
  try {
    const tmp = `${cacheFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next));
    fs.renameSync(tmp, cacheFile);
  } catch {}
  try { fs.unlinkSync(lockFile); } catch {}
  try { child?.kill(); } catch {}
  process.exit(0);
}

child = spawn(codex, ['app-server'], { stdio: ['pipe', 'pipe', 'ignore'] });
child.on('error', (e) => finish(`spawn: ${e.message}`));
child.on('exit', () => finish('app-server exited'));
setTimeout(() => finish('timeout'), FETCH_TIMEOUT_MS).unref();

const send = (msg) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);
const answer = () => { if (++answered === 2) finish(); };

let buf = '';
child.stdout.on('data', (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.id === 1) {
      send({ method: 'initialized' });
      send({ id: 2, method: 'account/rateLimits/read' });
      send({ id: 3, method: 'model/list', params: {} });
    } else if (msg.id === 2) {
      if (msg.error) result.error = msg.error.message ?? 'rpc error';
      else result.rateLimits = msg.result?.rateLimits ?? null;
      answer();
    } else if (msg.id === 3) {
      result.models = (msg.result?.data ?? msg.result?.models ?? []).map((m) => ({
        model: m.model ?? m.id,
        displayName: m.displayName ?? m.model ?? m.id,
        isDefault: !!m.isDefault,
        efforts: (m.supportedReasoningEfforts ?? []).map((e) => e.reasoningEffort ?? e),
        defaultEffort: m.defaultReasoningEffort ?? null,
      }));
      answer();
    }
  }
});

send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'codex-hud', version: '1.0' } } });

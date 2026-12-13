// Backend for the /codex-model command.
//   node codex-model.mjs show [--cwd DIR]
//   node codex-model.mjs set <model> [effort] [--project] [--cwd DIR]
//   node codex-model.mjs effort <effort> [--project] [--cwd DIR]
//   node codex-model.mjs reset [--project] [--cwd DIR]
// Writes the top-level `model` / `model_reasoning_effort` keys of Codex's
// config.toml: ~/.codex/config.toml, or <cwd>/.codex/config.toml with --project.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import {
  EFFORT_SYMBOLS, dir, globalConfig, readCache, resolve, writeTopLevel,
} from './codex-config.mjs';

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  args.splice(i, 1);
  return true;
};
const opt = (name) => {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};

const project = flag('--project');
const cwd = path.resolve(opt('--cwd') ?? process.cwd());
const [cmd = 'show', ...rest] = args;
const target = project ? path.join(cwd, '.codex', 'config.toml') : globalConfig;

// Make sure the model list is fresh enough to validate against.
let cache = readCache();
if (!cache?.models?.length || Date.now() - cache.fetchedAt > 60 * 60_000) {
  spawnSync(process.execPath, [path.join(dir, 'fetch-usage.mjs'), '--force'], { timeout: 25_000 });
  cache = readCache();
}
const models = cache?.models ?? [];

const fail = (msg) => {
  console.error(`Error: ${msg}`);
  process.exit(1);
};

const findModel = (name) => {
  const n = name.toLowerCase();
  return models.find((m) => m.model.toLowerCase() === n || m.displayName.toLowerCase() === n);
};

const checkEffort = (model, effort) => {
  const info = models.find((m) => m.model === model);
  if (info?.efforts?.length && !info.efforts.includes(effort)) {
    fail(`${info.displayName} supports effort: ${info.efforts.join(', ')} (got "${effort}")`);
  }
};

const show = () => {
  const r = resolve(cwd, cache);
  const sym = (e) => (EFFORT_SYMBOLS[e] ? `${EFFORT_SYMBOLS[e]} ` : '');
  console.log(`Current: ${r.displayName ?? '?'} (${r.model ?? '?'}) — from ${r.modelSource}`);
  console.log(`Effort:  ${r.effort ? sym(r.effort) + r.effort : '?'} — from ${r.effortSource}`);
  console.log(`Global config:  ${globalConfig}`);
  if (r.projectFile) console.log(`Project config: ${r.projectFile}${r.projectIgnored ? ' (IGNORED: folder is not trusted in Codex)' : ''}`);
  if (r.projectIgnored) {
    console.log(`  Codex only reads a project's .codex/config.toml once the folder is trusted.`);
    console.log(`  To trust it, add to ${globalConfig}:`);
    console.log(`    [projects.${JSON.stringify(path.dirname(path.dirname(r.projectFile)))}]`);
    console.log(`    trust_level = "trusted"`);
    console.log(`  (or open Codex in that folder once and accept the trust prompt).`);
  }
  console.log('');
  console.log('Available models:');
  for (const m of models) {
    const mark = m.model === r.model ? '▶' : ' ';
    const def = m.isDefault ? ' (account default)' : '';
    console.log(`${mark} ${m.model.padEnd(16)} ${m.displayName}${def} — efforts: ${m.efforts.join(', ')}; default ${m.defaultEffort}`);
  }
  if (!models.length) console.log('  (could not load the model list from Codex)');
};

const where = project ? `project config (${target})` : `global config (${target})`;

switch (cmd) {
  case 'show':
  case 'list':
    show();
    break;
  case 'set': {
    const [name, effort] = rest;
    if (!name) fail('usage: set <model> [effort] [--project]');
    const info = findModel(name);
    if (!info && models.length) fail(`unknown model "${name}". Run "show" for the list.`);
    const model = info?.model ?? name;
    const updates = { model };
    if (effort) {
      checkEffort(model, effort.toLowerCase());
      updates.model_reasoning_effort = effort.toLowerCase();
    } else if (info?.efforts?.length) {
      // Keep the effort in effect (from any layer) if the new model supports it;
      // otherwise pin the new model's default so Codex isn't left with an invalid one.
      const current = resolve(cwd, cache);
      const explicit = current.effortSource === 'project' || current.effortSource === 'global';
      if (explicit && !info.efforts.includes(current.effort)) {
        updates.model_reasoning_effort = info.defaultEffort;
        console.log(`Note: ${info.displayName} does not support effort "${current.effort}"; using its default "${info.defaultEffort}".`);
      }
    }
    writeTopLevel(target, updates);
    console.log(`Saved to ${where}.`);
    show();
    break;
  }
  case 'effort': {
    const [effort] = rest;
    if (!effort) fail('usage: effort <level> [--project]');
    const r = resolve(cwd, cache);
    checkEffort(r.model, effort.toLowerCase());
    writeTopLevel(target, { model_reasoning_effort: effort.toLowerCase() });
    console.log(`Saved to ${where}.`);
    show();
    break;
  }
  case 'reset':
    writeTopLevel(target, { model: null, model_reasoning_effort: null });
    console.log(`Removed model and effort from ${where}.`);
    show();
    break;
  default:
    fail(`unknown command "${cmd}" (show | set | effort | reset)`);
}

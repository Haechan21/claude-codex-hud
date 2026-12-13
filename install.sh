#!/usr/bin/env bash
# Wires this repo into Claude Code:
#   ~/.claude/codex-hud            -> symlink to ./codex-hud (edits here are live)
#   ~/.claude/skills/codex-model   <- rendered from the template (/codex-model)
#   ~/.claude/settings.json        statusLine -> codex-hud/statusline.mjs
#   claude-hud config.json         keys from ./hud-config.json merged in
#   Codex (if installed)           footer provider: feature flag, MCP server, [tui] selection
# Needs Node.js 22.18+ and the claude-hud plugin (see README). Safe to re-run.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CLAUDE_DIR="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"

# Prefer Homebrew's stable symlink so `brew upgrade node` doesn't break the path.
NODE=""
for n in /opt/homebrew/bin/node /usr/local/bin/node "$(command -v node || true)"; do
  if [ -n "$n" ] && [ -x "$n" ]; then NODE="$n"; break; fi
done
[ -n "$NODE" ] || { echo "Node.js not found. Install it first (e.g. brew install node)." >&2; exit 1; }

[ -f "$CLAUDE_DIR/plugins/claude-hud/statusline.mjs" ] || {
  echo "claude-hud is not set up. Install the plugin and run /hud once (see README)." >&2; exit 1; }

stamp="$(date +%Y%m%d%H%M%S)"

# 1. Scripts: symlink, keeping any existing non-link folder as a backup.
link="$CLAUDE_DIR/codex-hud"
if [ -L "$link" ]; then
  rm "$link"
elif [ -e "$link" ]; then
  mv "$link" "$link.bak.$stamp"
  echo "Moved existing $link to $link.bak.$stamp"
fi
ln -s "$REPO/codex-hud" "$link"
echo "Linked $link -> $REPO/codex-hud"

# 2. /codex-model skill, with this machine's paths.
mkdir -p "$CLAUDE_DIR/skills/codex-model"
sed -e "s#__NODE__#$NODE#g" -e "s#__HOME__/.claude#$CLAUDE_DIR#g" \
  "$REPO/skills/codex-model/SKILL.md.template" > "$CLAUDE_DIR/skills/codex-model/SKILL.md"
echo "Wrote $CLAUDE_DIR/skills/codex-model/SKILL.md"

# 3. statusLine and claude-hud config (JSON edits via Node; backups kept).
"$NODE" - "$CLAUDE_DIR" "$NODE" "$REPO" "$stamp" <<'JS'
const fs = require('fs');
const path = require('path');
const [claudeDir, node, repo, stamp] = process.argv.slice(2);

const edit = (file, fn) => {
  let data = {};
  if (fs.existsSync(file)) {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.copyFileSync(file, `${file}.bak.${stamp}`);
  }
  fn(data);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
  console.log(`Updated ${file}`);
};

// Single-quote for the shell so paths with spaces work.
const sq = (s) => `'${s.replace(/'/g, `'\\''`)}'`;
edit(path.join(claudeDir, 'settings.json'), (s) => {
  s.statusLine = { ...s.statusLine, type: 'command',
    command: `${sq(node)} ${sq(path.join(claudeDir, 'codex-hud', 'statusline.mjs'))}` };
});

const wanted = JSON.parse(fs.readFileSync(path.join(repo, 'hud-config.json'), 'utf8'));
edit(path.join(claudeDir, 'plugins', 'claude-hud', 'config.json'), (c) => {
  for (const [section, values] of Object.entries(wanted)) c[section] = { ...c[section], ...values };
});
JS

# 4. Codex footer (experimental "Custom status line"), if Codex CLI is installed.
CODEX_BIN="$(command -v codex || true)"
if [ -z "$CODEX_BIN" ]; then
  echo "Codex CLI not found: skipped the Codex footer."
else
  CODEX_CONFIG="${CODEX_HOME:-$HOME/.codex}/config.toml"
  [ -f "$CODEX_CONFIG" ] && cp "$CODEX_CONFIG" "$CODEX_CONFIG.bak.$stamp"
  "$CODEX_BIN" features enable tui_extensions_statusline >/dev/null
  "$CODEX_BIN" mcp remove claude-codex-hud >/dev/null 2>&1 || true
  "$CODEX_BIN" mcp add claude-codex-hud -- "$NODE" "$CLAUDE_DIR/codex-hud/codex-statusline.mjs" >/dev/null
  # Select the provider: [tui] status_line_provider = { server, tool }.
  "$NODE" - "$CODEX_CONFIG" <<'JS'
const fs = require('fs');
const file = process.argv[2];
const entry = 'status_line_provider = { server = "claude-codex-hud", tool = "statusline" }';
let text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
const lines = text.split('\n');
const tui = lines.findIndex((l) => /^\s*\[tui\]\s*$/.test(l));
if (tui < 0) {
  text = `${text.replace(/\n*$/, '\n')}\n[tui]\n${entry}\n`;
} else {
  let end = lines.findIndex((l, i) => i > tui && /^\s*\[/.test(l));
  if (end < 0) end = lines.length;
  const body = lines.slice(tui + 1, end).filter((l) => !/^\s*status_line_provider\s*=/.test(l));
  text = [...lines.slice(0, tui + 1), entry, ...body, ...lines.slice(end)].join('\n');
}
fs.writeFileSync(`${file}.tmp`, text);
fs.renameSync(`${file}.tmp`, file);
console.log(`Updated ${file}`);
JS
  echo "Codex footer installed. Restart Codex; if it does not show, pick it in /statusline."
fi

echo "Done. Restart Claude Code (or wait for the next status line refresh)."

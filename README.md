# claude-codex-hud

Personal Claude Code setup: adds a Codex block under [claude-hud](https://github.com/jarrodwatts/claude-hud),
in the same layout and colours, plus a `/codex-model` command to switch Codex's model and effort.

```
[Opus 5.5 ◔ medium] │ Project
Context ███░░░░░░░ 26% │ Usage ██░░░░░░░░ 17% (resets in 4h 18m)
[GPT-6.2-Sol ◔ medium]
Usage █░░░░░░░░░ 8% (resets in 3h 49m)
```

- **Lines 1–2**: claude-hud, unchanged (effort shown via `display.showEffortLevel`).
- **Line 3**: the Codex model and effort in effect for the current folder, read from Codex's
  `config.toml` (project `.codex/config.toml` only when the folder is trusted in Codex, as Codex does).
- **Line 4**: Codex 5-hour usage. The weekly window joins (`| Weekly …`) at or above claude-hud's
  `display.sevenDayThreshold` (default 80%), the same rule claude-hud uses for Claude.

Usage and the model list come from the local `codex app-server` (`account/rateLimits/read`,
`model/list`), cached for 5 minutes in `codex-hud/cache.json` and refreshed in the background,
so the status line never waits on Codex. A failed refresh keeps the last numbers, marked `(old)`.
Colours, thresholds and bar width follow claude-hud's `config.json`.

## Files

| Path | What |
|---|---|
| `codex-hud/statusline.mjs` | Status line command: runs claude-hud, appends the two Codex lines |
| `codex-hud/fetch-usage.mjs` | Background fetch of usage and models from `codex app-server` |
| `codex-hud/codex-config.mjs` | Shared: config.toml read/write, model resolution, claude-hud theme |
| `codex-hud/codex-model.mjs` | Backend of `/codex-model` |
| `skills/codex-model/SKILL.md.template` | The `/codex-model` skill (paths filled in by `install.sh`) |
| `hud-config.json` | claude-hud settings merged into its `config.json` |
| `install.sh` | Wires everything into `~/.claude` |

## Install (new machine)

Prerequisites: Node.js 22.18+ (`brew install node`), Codex CLI logged in (`codex login`).

```bash
# claude-hud and the Codex plugin
claude plugin marketplace add jarrodwatts/claude-hud
claude plugin install claude-hud@claude-hud
claude plugin marketplace add openai/codex-plugin-cc
claude plugin install codex@openai-codex
# then inside Claude Code: /reload-plugins, /hud (sets up claude-hud once)

# this repo
./install.sh
```

`install.sh` symlinks `~/.claude/codex-hud` to this repo's `codex-hud/`, so edits here are live.
It backs up anything it changes. Note: accepting `/hud`'s offer to reinstall the status line
(`--replace`) points it back at plain claude-hud; run `./install.sh` again afterwards.

## `/codex-model`

```
/codex-model                       show current model/effort and the available models
/codex-model gpt-6.1-terra high    set model and effort (global ~/.codex/config.toml)
/codex-model high                  set effort only
/codex-model gpt-6-sol --project   this folder only (.codex/config.toml; folder must be trusted)
/codex-model reset                 back to the account default
```

The global config is shared with Codex CLI and the ChatGPT app's Codex.

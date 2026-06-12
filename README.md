# tudor-pi

[![Node.js](https://img.shields.io/badge/Node.js-20%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![SQLite](https://img.shields.io/badge/SQLite-FTS5%2BVector-003B57?logo=sqlite&logoColor=white)](https://www.sqlite.org/)
[![pi-coding-agent](https://img.shields.io/badge/pi--coding--agent-0.79-7C3AED?logo=data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4=)](https://www.npmjs.com/package/@earendil-works/pi-coding-agent)
[![Telegram](https://img.shields.io/badge/Telegram-Bot_API-26A5E4?logo=telegram&logoColor=white)](https://core.telegram.org/bots)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

> Pi-native multi-agent application. Owns backend, dashboard, memory, SkillFactory, agent fleet, vault, and integrations.

tudor-pi is a standalone application that runs a fleet of pi-coding-agent processes, each with its own session directory, memory, and Telegram channel. The backend owns the full runtime: SQLite state, web dashboard, SkillFactory, dream engine, autonomy layer, and a vault for secret injection. There is no Claude Code, no Anthropic SDK, no channel plugins — pi is the only agent runtime.

## Architecture

```text
tudor-pi/
├── src/
│   ├── pi-agent.ts            # RpcClient wrapper, agentId-keyed pool
│   ├── agent.ts               # Marveen-compatible runAgent() adapter
│   ├── agent-team.ts          # agent fleet orchestration
│   ├── agent-process.ts       # pi process lifecycle
│   ├── agent-worker.ts        # sub-agent isolation
│   ├── web.ts                 # web server entry (port 3420)
│   ├── web/                   # routes, vault, telegram, channels
│   ├── db.ts                  # SQLite + FTS5 + vector hybrid
│   ├── config.ts              # TUDOR_PI_* env flags
│   ├── heartbeat.ts           # background monitor (pi-native, no Claude)
│   ├── memory.ts              # daily digest, decay
│   ├── dream-engine.ts        # consolidation + weekly reflection
│   ├── dream-engine-kanban.ts # reflection → kanban cards
│   ├── kanban.ts              # kanban CRUD
│   ├── telegram.ts            # Telegram polling
│   ├── vault.ts               # encrypted secret storage
│   ├── autonomy.ts            # heartbeat → kanban → notify
│   └── cli/tudor-pi.ts        # operator CLI
├── scripts/
│   ├── setup.ts               # `npm run setup`
│   ├── status.ts              # `npm run status`
│   ├── backup-tudor-pi.sh     # production:backup
│   ├── restore-tudor-pi.sh    # production:restore
│   └── production-readiness.sh
├── web/                       # Marveen-style dashboard (5397 lines CSS)
├── docs/
│   ├── production-hardening.md
│   ├── operator-runbook.md
│   └── deployment.md
└── package.json
```

## Features

- **Multi-agent fleet**: each agent is a separate `pi --mode rpc` process with its own session directory, SOUL.md/CLAUDE.md/AGENTS.md context, and isolated config dir.
- **Telegram channel only** — Slack/Discord channels removed by design.
- **Web dashboard** at http://localhost:3420 with agents, kanban, memories, schedules, autonomy, vault, profiles, tool log, token usage, ideas, and live chat.
- **Memory**: hot/warm/cold/shared tiers, FTS5 + vector hybrid search (RRF fusion), salience decay, nightly daily digest, weekly reflection.
- **Dream engine**: 3 AM consolidation + Sunday weekly reflection, isolated sub-agent (`PI_CODING_AGENT_DIR`), bridges to kanban via suggestion cards.
- **SkillFactory**: SKILL.md format with YAML frontmatter, 3-level progressive disclosure, installed in `~/.pi/agent/skills/` (global) and `.pi/skills/` (project).
- **Kanban**: cards, breakdown via isolated sub-agent, dream engine suggestions, instruction dispatch.
- **Heartbeat**: silent background monitor that proposes kanban cards when something needs attention.
- **Vault**: encrypted secret storage with vault:KEY references instead of plaintext API keys, bound to specific pi-agent targets.
- **Babysitter**: `@a5c-ai/babysitter-pi` for orchestration.
- **MCP**: `pi-mcp-adapter ^2.9.0` reads `.mcp.json` files natively.
- **Operator CLI**: `npm run tudor-pi` (health, summary, production:check, backup, restore:dry-run).
- **Production hardening**: deterministic, secret-safe scripts + docs.

## Install

### Prerequisites

- macOS, Linux, or Windows 10/11 (WSL)
- Node.js `>=20 <24` (pinned in `package.json` `engines`)
- `pi` CLI on `PATH` (install with `npm install -g @earendil-works/pi-coding-agent`)

### Quick start

```bash
git clone https://github.com/jockerojock/tudor-pi.git
cd tudor-pi
./install.sh
```

The installer walks you through:

1. Node.js + `pi` CLI check
2. `npm install` + `npm run build`
3. Telegram bot token (via @BotFather)
4. ElevenLabs TTS (optional)
5. DeepSeek API key (optional, stored in vault)
6. `.env` generation
7. CLAUDE.md customization
8. Background service install (launchd on macOS, systemd on Linux)

## Usage

### Dashboard

Open http://localhost:3420

### Telegram

After setup, send `/chatid` to your bot to discover your chat ID, then set `ALLOWED_CHAT_ID` in `.env`.

### Agents

On the Csapat (Team) page:

- Create new agents (each gets its own pi session dir, SOUL.md, CLAUDE.md, vault bindings)
- Start/stop agents
- View agent status, current task, last interaction
- Edit agent config (model, system prompt, schedules, autonomy level)

### Schedules

- **Schedule**: always reports the result
- **Heartbeat**: silent check, only notifies on important events

### Vault

The vault stores MCP/API keys, tokens, and passwords. Use `vault:KEY_ID` references in `.mcp.json` instead of plaintext values. The dashboard Vault page supports Scan & Import.

### CLI

```bash
npm run tudor-pi -- health                          # GET /api/status
npm run tudor-pi -- summary                         # GET /api/overview
npm run tudor-pi -- production:check                # deterministic checklist
npm run tudor-pi -- backup --home .tudor-pi         # create backup archive
npm run tudor-pi -- restore:dry-run --backupFile X  # validate archive
```

### Production hardening

```bash
npm run production:check         # deterministic checklist
npm run production:backup        # backup .tudor-pi home
npm run production:restore:dry-run -- --backupFile X.tar.gz
```

See `docs/production-hardening.md`, `docs/operator-runbook.md`, `docs/deployment.md`.

## Environment

| Variable | Default | Purpose |
|----------|---------|---------|
| `TUDOR_PI_HOME` | `.tudor-pi` | tudor-pi home dir (state, vault, backups) |
| `TUDOR_PI_API_PORT` | `3420` | web server port |
| `TUDOR_PI_ENV` | `development` | `development` / `production` |
| `TUDOR_PI_AGENT_TIMEOUT_MS` | `600000` | agent process timeout |
| `PI_BIN` | `pi` (PATH) | pi binary path |
| `PI_PROVIDER` | (none) | LLM provider override |
| `PI_MODEL` | (none) | LLM model override |
| `PI_CODING_AGENT_DIR` | `~/.pi/agent` | pi config dir override |
| `TUDOR_PI_VAULT_KEY_PATH` | `.tudor-pi/vault/.vault-key` | vault key file |
| `TUDOR_PI_VAULT_KEY` | (none) | vault key (prefer platform secret) |
| `TUDOR_PI_BACKUP_VAULT_KEY` | `0` | include vault key in backup |
| `TUDOR_PI_RESTORE_I_HAVE_STOPPED_TUDOR` | `0` | required for non-dry-run restore |
| `TUDOR_PI_REAL_PI_TASK_EXECUTION` | `0` | explicit opt-in for real pi execution |
| `TELEGRAM_BOT_TOKEN` | (none) | Telegram bot token |
| `ALLOWED_CHAT_ID` | (none) | restrict bot to one chat |
| `ELEVENLABS_API_KEY` | (none) | TTS (optional) |
| `ELEVENLABS_VOICE_ID` | (none) | TTS voice (optional) |

## License

MIT. See [LICENSE](./LICENSE).

## Acknowledgements

Built on top of [pi-coding-agent](https://www.npmjs.com/package/@earendil-works/pi-coding-agent) and [pi-mcp-adapter](https://www.npmjs.com/package/pi-mcp-adapter).

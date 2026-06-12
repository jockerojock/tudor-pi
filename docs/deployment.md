# tudor-pi deployment guide

tudor-pi is a pi-native standalone application. The backend owns SQLite state, the dashboard, memory, SkillFactory, fleet orchestration, integrations, and vault. Each tudor-pi agent is intended to run as a separate `pi --mode rpc` process with its own session directory.

## Runtime prerequisites

- Node.js `>=20 <24` (pinned in `package.json` `engines`)
- `pi` available on `PATH`, or set `PI_BIN`
- a workspace directory for agent tool execution
- disk encryption or an encrypted home directory for production vault storage
- no plaintext LLM/provider secrets in `.env`, logs, prompts, artifacts, or dashboard HTML

## Environment

Copy `.env.example` and keep secrets out of it:

```bash
cp .env.example .env
```

Important variables:

```text
TUDOR_PI_HOME=.tudor-pi
TUDOR_PI_API_PORT=3420
TUDOR_PI_WORKSPACE_DIR=.
TUDOR_PI_AGENT_TIMEOUT_MS=600000
TUDOR_PI_VAULT_KEY_PATH=.tudor-pi/vault/.vault-key
PI_BIN=pi
PI_PROVIDER=openai
PI_MODEL=gpt-4.1
PI_CODING_AGENT_DIR=.pi/agent
TUDOR_PI_ENV=production
```

For CI or smoke tests, set a test vault key explicitly:

```bash
export TUDOR_PI_VAULT_KEY="$(openssl rand -base64 32)"
```

In production, prefer a protected `.vault-key` file or platform secret injection. Do not commit `TUDOR_PI_VAULT_KEY`.

## Install and verify

```bash
npm ci --ignore-scripts
npm run check
npm test
npm audit --json
```

Expected results:

- TypeScript typecheck passes
- deterministic test suite passes
- no npm audit vulnerabilities
- no lingering tudor-pi server or `pi --mode rpc` processes after tests

## Start the backend

Development:

```bash
npm start
```

Production build first:

```bash
npm run build
node dist/index.js
```

Health check:

```bash
curl http://127.0.0.1:3420/api/status
curl http://127.0.0.1:3420/api/overview
```

## Start a pi agent with vault injection

Create a vault secret through the API or dashboard, then bind it to a tudor-pi agent target:

```bash
curl -X POST http://127.0.0.1:3420/vault/secrets \
  -H 'content-type: application/json' \
  -d '{"label":"OpenAI API key","service":"openai","scope":"global","plaintext":"..."}'

curl -X POST http://127.0.0.1:3420/vault/bindings \
  -H 'content-type: application/json' \
  -d '{"secretId":"openai-api-key","targetType":"pi-agent","targetId":"planner","envName":"OPENAI_API_KEY"}'
```

Start the agent with explicit vault injection:

```bash
curl -X POST http://127.0.0.1:3420/fleet/planner/start \
  -H 'content-type: application/json' \
  -d '{"injectVaultEnv":true}'
```

The runtime env resolver injects only bound secrets into the new pi process environment. tudor-pi records a checksummed `vault_runtime_injections` row and never returns the plaintext through the runtime env API.

## Production hardening

Production hardening is documented in:

- `docs/production-hardening.md`
- `docs/operator-runbook.md`

Use the production helper scripts:

```bash
npm run production:check
npm run production:backup
npm run production:restore:dry-run
```

Operator CLI equivalents are available after build/link or through tsx:

```bash
npx tsx src/cli/tudor-pi.ts production:check
npx tsx src/cli/tudor-pi.ts backup --home "${TUDOR_PI_HOME}" --backupDir /secure/path/backups
npx tsx src/cli/tudor-pi.ts restore:dry-run --home "${TUDOR_PI_HOME}" --backupFile /secure/path/backups/tudor-pi-home-YYYYmmddTHHMMZ.tar.gz
```

The backup script excludes `${TUDOR_PI_HOME}/vault/.vault-key` by default. Restore the vault key separately through Keychain, platform secret injection, or a protected secret store.

## Process supervision

For production, run tudor-pi under a supervisor such as systemd, launchd, Docker, or a small wrapper script.

Minimum systemd checklist:

- working directory is the tudor-pi deployment directory
- environment file does not contain plaintext provider secrets
- `TUDOR_PI_HOME` points to a protected directory
- restart policy is `on-failure`
- logs are rotated
- dashboard/API is behind a local reverse proxy or authenticated edge
- vault key file is `0600`
- workspace directory is isolated per deployment

## Deployment safety checklist

- `pi` is installed and reachable
- `TUDOR_PI_HOME` is writable
- `TUDOR_PI_VAULT_KEY_PATH` parent directory is protected
- no plaintext secrets in `.env`, logs, memory, artifacts, or dashboard output
- deterministic tests pass before enabling real pi execution
- real pi execution remains opt-in through tudor-pi delivery/workflow APIs
- every agent is a separate `pi` process with its own session directory
- review queue and autonomy approvals remain explicit
- unsupported integration channels/providers fail closed

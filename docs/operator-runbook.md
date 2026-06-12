# tudor-pi operator runbook

This runbook is for operators running tudor-pi as a standalone pi-native application.

## 1. Install

```bash
cd /Volumes/EXT1TB/projects/tudor-pi
npm ci --ignore-scripts
npm run check
npm test
npm audit --json
```

Expected:

- TypeScript typecheck passes
- deterministic tests pass
- npm audit reports 0 vulnerabilities
- no lingering tudor-pi server or `pi --mode rpc` processes

## 2. Configure runtime

Copy the example environment and fill operator-controlled values:

```bash
cp .env.example .env
```

Recommended production variables:

```text
TUDOR_PI_HOME=/secure/path/tudor-pi-home
TUDOR_PI_API_PORT=3420
TUDOR_PI_WORKSPACE_DIR=/secure/path/workspace
TUDOR_PI_AGENT_TIMEOUT_MS=600000
TUDOR_PI_VAULT_KEY_PATH=/secure/path/tudor-pi-home/vault/.vault-key
PI_BIN=pi
PI_DEFAULT_MODEL=openai/gpt-4.1
PI_CODING_AGENT_DIR=/secure/path/.pi/agent
```

Do not store plaintext provider secrets in `.env`.

## 3. Prepare vault key

Preferred:

- macOS Keychain
- platform secret injection
- protected secret store

File-based fallback:

```bash
install -m 600 /secure/path/.vault-key "${TUDOR_PI_HOME}/vault/.vault-key"
chmod 700 "${TUDOR_PI_HOME}/vault"
```

## 4. Production readiness check

```bash
npm run production:check
```

The check verifies:

- required production docs exist
- backup and restore scripts parse
- package production helper scripts exist
- `TUDOR_PI_HOME` is usable when provided
- vault key permissions are safe when present
- `TUDOR_PI_REAL_PI_TASK_EXECUTION` is not enabled by accident

## 5. Start tudor-pi

Development:

```bash
npm start
```

Production after build:

```bash
npm run build
node dist/index.js
```

Health checks:

```bash
curl http://127.0.0.1:3420/api/status
curl http://127.0.0.1:3420/api/overview
```

## 6. Create backup

```bash
TUDOR_PI_HOME=/secure/path/tudor-pi-home BACKUP_DIR=/secure/path/backups npm run production:backup
```

Store the archive and manifest in an encrypted backup location.

## 7. Validate restore without changing files

```bash
TUDOR_PI_HOME=/secure/path/tudor-pi-home \
BACKUP_FILE=/secure/path/backups/tudor-pi-home-YYYYmmddTHHMMZ.tar.gz \
npm run production:restore:dry-run
```

## 8. Restore after stopping tudor-pi

Stop tudor-pi and all pi runtime processes first.

```bash
TUDOR_PI_HOME=/secure/path/tudor-pi-home \
BACKUP_FILE=/secure/path/backups/tudor-pi-home-YYYYmmddTHHMMZ.tar.gz \
TUDOR_PI_RESTORE_I_HAVE_STOPPED_TUDOR=1 \
bash scripts/restore-tudor-pi.sh
```

If the vault key is managed separately:

```bash
TUDOR_PI_HOME=/secure/path/tudor-pi-home \
BACKUP_FILE=/secure/path/backups/tudor-pi-home-YYYYmmddTHHMMZ.tar.gz \
TUDOR_PI_RESTORE_I_HAVE_STOPPED_TUDOR=1 \
TUDOR_PI_RESTORE_VAULT_KEY_PATH=/secure/path/.vault-key \
bash scripts/restore-tudor-pi.sh
```

## 9. Start a pi agent with vault injection

Create or import a secret through the tudor-pi API or dashboard. Bind it to a pi-agent target:

```bash
curl -X POST http://127.0.0.1:3420/vault/bindings \
  -H 'content-type: application/json' \
  -d '{"secretId":"SECRET_ID","targetType":"pi-agent","targetId":"planner","envName":"OPENAI_API_KEY"}'
```

Start the agent only after operator approval:

```bash
curl -X POST http://127.0.0.1:3420/fleet/planner/start \
  -H 'content-type: application/json' \
  -d '{"injectVaultEnv":true}'
```

tudor-pi records checksummed runtime injection state and does not return plaintext secrets through normal APIs.

## 10. Enable real pi task execution

Real pi task execution is not enabled by default. Before enabling it:

```bash
npm test
npm run production:check
npm audit --json
```

Then operator approval must explicitly enable the runtime flag for the deployment environment. Do not enable it in CI, smoke tests, or unattended jobs.

## 11. Incident response

If a secret may have leaked:

1. Stop tudor-pi.
2. Stop all pi runtime processes.
3. Rotate the secret.
4. Restore from a known-good backup if needed.
5. Re-run:
   - `npm run check`
   - `npm test`
   - `npm audit --json`
   - `npm run production:check`
6. Re-enable real pi execution only after explicit approval.

## 12. Daily operator checks

```bash
curl http://127.0.0.1:3420/api/status
curl http://127.0.0.1:3420/api/overview
npm run production:check
```

Review:

- failed workflow tasks
- blocked messages
- review queue items
- vault runtime injection audit rows
- integration replay sessions
- fleet health replay rows
- dashboard state replay rows

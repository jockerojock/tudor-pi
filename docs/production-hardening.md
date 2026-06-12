# tudor-pi production hardening guide

tudor-pi is a pi-native standalone application. Production hardening means making the application safe to operate as an owned runtime, not as a pi extension.

## Goals

- tudor-pi owns its backend, dashboard, memory, SkillFactory, agent fleet, vault, and integration state.
- Each agent remains a separate `pi --mode rpc` process with its own session directory.
- Real pi execution is operator-approved and explicit.
- Secrets are never printed by scripts, APIs, dashboards, logs, backups, or replay state.
- Backup and restore are deterministic, operator-controlled, and audit-safe.
- Production readiness is checkable without starting real pi agents.

## Required artifacts

tudor-pi production hardening includes:

- `docs/production-hardening.md`
- `docs/operator-runbook.md`
- `docs/deployment.md`
- `scripts/backup-tudor-pi.sh`
- `scripts/restore-tudor-pi.sh`
- `scripts/production-readiness.sh`
- package scripts:
  - `npm run production:check`
  - `npm run production:backup`
  - `npm run production:restore:dry-run`

## Backup policy

tudor-pi state is SQLite-backed under `TUDOR_PI_HOME`:

```text
${TUDOR_PI_HOME}/store/tudor-pi.db
```

Backups must preserve tudor-pi-owned audit state and operational data. The vault key file is excluded by default:

```text
${TUDOR_PI_HOME}/vault/.vault-key
```

Reason: the vault key is a root secret. It should be restored separately through macOS Keychain, platform secret injection, or an operator-controlled secret store.

Create a backup:

```bash
TUDOR_PI_HOME=/path/to/tudor-pi-home BACKUP_DIR=/path/to/backups npm run production:backup
```

The script writes:

- a `.tar.gz` archive
- a `.manifest.json` checksum manifest

The archive excludes `.vault-key` unless `TUDOR_PI_BACKUP_VAULT_KEY=1` is explicitly set. Prefer not to include the vault key in routine backups.

## Restore policy

Dry-run restore validates the archive and checksum manifest without changing files:

```bash
TUDOR_PI_HOME=/path/to/tudor-pi-home BACKUP_FILE=/path/to/tudor-pi-home-YYYYmmddTHHMMZ.tar.gz npm run production:restore:dry-run
```

Non-dry-run restore requires the operator to confirm tudor-pi is stopped:

```bash
TUDOR_PI_HOME=/path/to/tudor-pi-home \
BACKUP_FILE=/path/to/tudor-pi-home-YYYYmmddTHHMMZ.tar.gz \
TUDOR_PI_RESTORE_I_HAVE_STOPPED_TUDOR=1 \
bash scripts/restore-tudor-pi.sh
```

The restore script:

- verifies the archive can be listed
- verifies manifest checksum when a manifest is available
- moves an existing `TUDOR_PI_HOME` aside before restore
- extracts the backup
- sets `TUDOR_PI_HOME` and `TUDOR_PI_HOME/vault` to `0700`
- sets `.vault-key` to `0600` when present
- never prints secret values

## Vault key policy

Production should use one of:

- macOS Keychain
- platform secret injection
- a protected `.vault-key` file with mode `0600`

Avoid committing or printing `TUDOR_PI_VAULT_KEY`.

If using a file:

```bash
install -m 600 /secure/path/.vault-key "${TUDOR_PI_HOME}/vault/.vault-key"
```

## Real pi execution policy

Real pi execution must remain opt-in. Before enabling real pi execution:

1. Run deterministic tests.
2. Run production readiness checks.
3. Confirm backups are current.
4. Confirm vault key permissions are safe.
5. Confirm every pi agent has its own session directory.
6. Confirm workflow delivery and fleet start APIs are behind an authenticated operator boundary.

Do not set `TUDOR_PI_REAL_PI_TASK_EXECUTION=1` during automated tests, CI smoke checks, or unattended deployment probes.

## Process supervision checklist

Run tudor-pi under a supervisor such as systemd, launchd, Docker, or a controlled wrapper.

Minimum checklist:

- working directory is the tudor-pi deployment directory
- `TUDOR_PI_HOME` points to a protected directory
- `TUDOR_PI_VAULT_KEY_PATH` parent directory is protected
- vault key file is `0600`
- dashboard/API is behind authentication or a trusted reverse proxy
- logs are rotated
- no plaintext secrets are written to logs
- restart policy is explicit
- real pi execution remains disabled until operator approval

## Migration audit checklist

Before production deployment:

```bash
npm run check
npm test
npm audit --json
npm run production:check
curl http://127.0.0.1:3420/api/status
```

Verify:

- `schemaVersion` matches the latest migration
- deterministic tests pass
- audit tables exist
- replay tables exist
- dashboard/API responses do not contain plaintext secrets
- no lingering `pi --mode rpc` processes remain after tests

## Incident response

If a secret may have leaked:

1. Stop tudor-pi and all pi runtime processes.
2. Rotate the affected secret.
3. Restore tudor-pi from a known-good backup if state integrity is uncertain.
4. Review audit tables:
   - `vault_runtime_injections`
   - `vault_audit_replays`
   - `dashboard_state_replays`
   - `workflow_recovery_replays`
   - `integration_replay_sessions`
   - `fleet_health_replays`
5. Re-run deterministic tests and production readiness checks.
6. Re-enable real pi execution only after operator approval.

## Release gate

A tudor-pi production release is allowed only when:

```text
npm run check passes
npm test passes
npm audit --json reports 0 vulnerabilities
npm run production:check passes
backup was created and stored securely
restore dry-run passed
no plaintext secret appears in dashboard/API/test output
no real pi agents are started during deterministic verification
operator explicitly approves real pi execution
```

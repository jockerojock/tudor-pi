#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'USAGE'
Usage:
  BACKUP_DIR=/path/to/backups TUDOR_PI_HOME=/path/to/tudor-pi-home ./scripts/backup-tudor-pi.sh

Environment:
  TUDOR_PI_HOME        tudor-pi home directory. Default: .tudor-pi
  BACKUP_DIR           Directory where the backup archive is written. Default: ${TUDOR_PI_HOME}/backups
  BACKUP_PREFIX        Optional archive prefix. Default: tudor-pi-home
  TUDOR_PI_BACKUP_VAULT_KEY=1
                       Also include vault/.vault-key. Default: excluded for safety.

The backup excludes the vault key file by default because plaintext vault keys must be
managed by macOS Keychain, platform secret injection, or an operator-controlled secret store.
The archive contains tudor-pi-owned SQLite state and audit data only.
USAGE
}

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  usage
  exit 0
fi

TUDOR_PI_HOME_DIR="${TUDOR_PI_HOME:-.tudor-pi}"
BACKUP_DIR="${BACKUP_DIR:-${TUDOR_PI_HOME_DIR}/backups}"
BACKUP_PREFIX="${BACKUP_PREFIX:-tudor-pi-home}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
ARCHIVE_NAME="${BACKUP_PREFIX}-${TIMESTAMP}.tar.gz"
MANIFEST_NAME="${BACKUP_PREFIX}-${TIMESTAMP}.manifest.json"
ARCHIVE_PATH="${BACKUP_DIR}/${ARCHIVE_NAME}"
MANIFEST_PATH="${BACKUP_DIR}/${MANIFEST_NAME}"

if [[ ! -d "${TUDOR_PI_HOME_DIR}" ]]; then
  echo "ERROR: TUDOR_PI_HOME does not exist or is not a directory: ${TUDOR_PI_HOME_DIR}" >&2
  exit 1
fi

mkdir -p "${BACKUP_DIR}"
chmod 700 "${BACKUP_DIR}"

EXCLUDE_ARGS=()
if [[ "${TUDOR_PI_BACKUP_VAULT_KEY:-0}" != "1" ]]; then
  EXCLUDE_ARGS+=(--exclude='./vault/.vault-key')
fi

tar -czf "${ARCHIVE_PATH}" "${EXCLUDE_ARGS[@]}" -C "${TUDOR_PI_HOME_DIR}" .
SHA256="$(sha256sum "${ARCHIVE_PATH}" | awk '{print $1}')"
BYTES="$(stat -f%z "${ARCHIVE_PATH}" 2>/dev/null || stat -c%s "${ARCHIVE_PATH}" 2>/dev/null)"

cat > "${MANIFEST_PATH}" <<EOF
{
  "type": "tudor-pi-production-backup-manifest",
  "createdAt": "${TIMESTAMP}",
  "tudorPiHome": "${TUDOR_PI_HOME_DIR}",
  "archive": "${ARCHIVE_NAME}",
  "sha256": "${SHA256}",
  "bytes": ${BYTES},
  "vaultKeyIncluded": ${TUDOR_PI_BACKUP_VAULT_KEY:-0},
  "excluded": ["${TUDOR_PI_HOME_DIR}/vault/.vault-key"]
}
EOF
chmod 600 "${MANIFEST_PATH}"

cat <<EOF
Backup created:
  archive:  ${ARCHIVE_PATH}
  manifest: ${MANIFEST_PATH}
  sha256:   ${SHA256}

Operator note:
  Store the backup archive and manifest in an encrypted backup location.
  Restore the vault key separately through Keychain, platform secret injection, or a protected secret store.
EOF

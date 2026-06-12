#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'USAGE'
Usage:
  TUDOR_PI_HOME=/path/to/tudor-pi-home BACKUP_FILE=/path/to/backup.tar.gz ./scripts/restore-tudor-pi.sh [--dry-run]

Environment:
  TUDOR_PI_HOME                        Target tudor-pi home directory. Default: .tudor-pi
  BACKUP_FILE                          Backup archive created by backup-tudor-pi.sh
  TUDOR_PI_RESTORE_I_HAVE_STOPPED_TUDOR=1
                                       Required for non-dry-run restore when TUDOR_PI_HOME already exists
  TUDOR_PI_RESTORE_VAULT_KEY_PATH=/path/to/.vault-key
                                       Optional vault key path to restore after archive extraction.
                                       The script only sets permissions; it never prints the key.

Safety:
  Dry-run validates the archive and manifest only.
  Non-dry-run refuses to restore into an existing TUDOR_PI_HOME unless the operator sets
  TUDOR_PI_RESTORE_I_HAVE_STOPPED_TUDOR=1.
  The script does not decrypt, reveal, or print secret values.
USAGE
}

DRY_RUN=0
if [[ "${1:-}" == "--dry-run" ]]; then
  DRY_RUN=1
elif [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  usage
  exit 0
elif [[ $# -gt 0 ]]; then
  usage >&2
  exit 2
fi

TUDOR_PI_HOME_DIR="${TUDOR_PI_HOME:-.tudor-pi}"
BACKUP_FILE="${BACKUP_FILE:-}"
MANIFEST_FILE="${MANIFEST_FILE:-}"
VAULT_KEY_PATH="${TUDOR_PI_RESTORE_VAULT_KEY_PATH:-}"

if [[ -z "${BACKUP_FILE}" ]]; then
  echo "ERROR: BACKUP_FILE is required" >&2
  usage >&2
  exit 2
fi

if [[ ! -f "${BACKUP_FILE}" ]]; then
  echo "ERROR: BACKUP_FILE does not exist: ${BACKUP_FILE}" >&2
  exit 1
fi

if [[ -z "${MANIFEST_FILE}" ]]; then
  CANDIDATE="${BACKUP_FILE%.tar.gz}.manifest.json"
  if [[ -f "${CANDIDATE}" ]]; then
    MANIFEST_FILE="${CANDIDATE}"
  fi
fi

if [[ -n "${MANIFEST_FILE}" && ! -f "${MANIFEST_FILE}" ]]; then
  echo "ERROR: MANIFEST_FILE does not exist: ${MANIFEST_FILE}" >&2
  exit 1
fi

if [[ -n "${MANIFEST_FILE}" ]]; then
  EXPECTED_SHA256="$(sed -n 's/.*"sha256": "\([a-f0-9]\{64\}\)".*/\1/p' "${MANIFEST_FILE}" | head -n 1)"
  if [[ -n "${EXPECTED_SHA256}" ]]; then
    ACTUAL_SHA256="$(sha256sum "${BACKUP_FILE}" | awk '{print $1}')"
    if [[ "${EXPECTED_SHA256}" != "${ACTUAL_SHA256}" ]]; then
      echo "ERROR: backup checksum mismatch" >&2
      echo "  expected: ${EXPECTED_SHA256}" >&2
      echo "  actual:   ${ACTUAL_SHA256}" >&2
      exit 1
    fi
  fi
fi

tar -tzf "${BACKUP_FILE}" >/dev/null

if [[ "${DRY_RUN}" == "1" ]]; then
  echo "Dry-run restore validation passed:"
  echo "  backup:  ${BACKUP_FILE}"
  echo "  manifest: ${MANIFEST_FILE:-not-provided}"
  echo "  target:  ${TUDOR_PI_HOME_DIR}"
  echo "No files were changed."
  exit 0
fi

if [[ -e "${TUDOR_PI_HOME_DIR}" && "${TUDOR_PI_RESTORE_I_HAVE_STOPPED_TUDOR:-0}" != "1" ]]; then
  echo "ERROR: refusing to restore into existing TUDOR_PI_HOME unless the operator confirms tudor-pi is stopped." >&2
  echo "Set TUDOR_PI_RESTORE_I_HAVE_STOPPED_TUDOR=1 after stopping tudor-pi and all pi runtime processes." >&2
  exit 1
fi

mkdir -p "$(dirname "${TUDOR_PI_HOME_DIR}")"
RESTORE_TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
if [[ -e "${TUDOR_PI_HOME_DIR}" ]]; then
  PRE_RESTORE_DIR="${TUDOR_PI_HOME_DIR}.pre-restore-${RESTORE_TIMESTAMP}"
  mv "${TUDOR_PI_HOME_DIR}" "${PRE_RESTORE_DIR}"
  echo "Existing TUDOR_PI_HOME moved to: ${PRE_RESTORE_DIR}"
fi

mkdir -p "${TUDOR_PI_HOME_DIR}"
tar -xzf "${BACKUP_FILE}" -C "${TUDOR_PI_HOME_DIR}"
chmod 700 "${TUDOR_PI_HOME_DIR}"
mkdir -p "${TUDOR_PI_HOME_DIR}/vault"
chmod 700 "${TUDOR_PI_HOME_DIR}/vault"

if [[ -n "${VAULT_KEY_PATH}" ]]; then
  if [[ ! -f "${VAULT_KEY_PATH}" ]]; then
    echo "ERROR: TUDOR_PI_RESTORE_VAULT_KEY_PATH does not exist: ${VAULT_KEY_PATH}" >&2
    exit 1
  fi
  chmod 600 "${VAULT_KEY_PATH}"
fi

if [[ -f "${TUDOR_PI_HOME_DIR}/vault/.vault-key" ]]; then
  chmod 600 "${TUDOR_PI_HOME_DIR}/vault/.vault-key"
fi

cat <<EOF
Restore completed:
  target: ${TUDOR_PI_HOME_DIR}

Operator next steps:
  1. Confirm the vault key is available through Keychain, platform secret injection, or a protected secret store.
  2. Start tudor-pi only after confirming backups and secrets are restored.
  3. Run npm run check, npm test, and /health before enabling real pi execution.
EOF

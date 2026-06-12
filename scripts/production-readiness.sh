#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'USAGE'
Usage:
  TUDOR_PI_HOME=/path/to/tudor-pi-home ./scripts/production-readiness.sh [--json]

Checks production-hardening artifacts and operator-controlled safety gates:
  - required production docs exist
  - backup/restore scripts exist and parse with bash -n
  - package scripts exist
  - TUDOR_PI_HOME is a directory when provided
  - vault key file permissions are safe when provided
  - real pi execution is not enabled through the environment
  - no plaintext TUDOR_PI_VAULT_KEY is recommended in production

The script never prints secret values.
USAGE
}

JSON_OUTPUT=0
if [[ "${1:-}" == "--json" ]]; then
  JSON_OUTPUT=1
elif [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  usage
  exit 0
elif [[ $# -gt 0 ]]; then
  usage >&2
  exit 2
fi

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TUDOR_PI_HOME_DIR="${TUDOR_PI_HOME:-${ROOT_DIR}/.tudor-pi}"
VAULT_KEY_PATH="${TUDOR_PI_VAULT_KEY_PATH:-${TUDOR_PI_HOME_DIR}/vault/.vault-key}"
STATUS="pass"
MESSAGES=()

fail() {
  STATUS="fail"
  MESSAGES+=("FAIL: $*")
}

warn() {
  MESSAGES+=("WARN: $*")
}

pass() {
  MESSAGES+=("PASS: $*")
}

require_file() {
  local path="$1"
  local label="$2"
  if [[ -f "${path}" ]]; then
    pass "${label} exists"
  else
    fail "${label} missing: ${path}"
  fi
}

require_file "${ROOT_DIR}/docs/production-hardening.md" "production hardening guide"
require_file "${ROOT_DIR}/docs/operator-runbook.md" "operator runbook"
require_file "${ROOT_DIR}/docs/deployment.md" "deployment guide"
require_file "${ROOT_DIR}/scripts/backup-tudor-pi.sh" "backup script"
require_file "${ROOT_DIR}/scripts/restore-tudor-pi.sh" "restore script"

if bash -n "${ROOT_DIR}/scripts/backup-tudor-pi.sh" && bash -n "${ROOT_DIR}/scripts/restore-tudor-pi.sh"; then
  pass "backup and restore scripts parse with bash -n"
else
  fail "backup or restore script has bash syntax errors"
fi

if grep -q '"production:check"' "${ROOT_DIR}/package.json" && \
   grep -q '"production:backup"' "${ROOT_DIR}/package.json" && \
   grep -q '"production:restore:dry-run"' "${ROOT_DIR}/package.json"; then
  pass "package.json exposes production helper scripts"
else
  fail "package.json production helper scripts are incomplete"
fi

if [[ -d "${TUDOR_PI_HOME_DIR}" ]]; then
  pass "TUDOR_PI_HOME directory exists: ${TUDOR_PI_HOME_DIR}"
else
  warn "TUDOR_PI_HOME directory does not exist yet: ${TUDOR_PI_HOME_DIR}"
fi

if [[ -e "${VAULT_KEY_PATH}" ]]; then
  MODE="$(stat -f '%Lp' "${VAULT_KEY_PATH}" 2>/dev/null || stat -c '%a' "${VAULT_KEY_PATH}" 2>/dev/null || true)"
  if [[ "${MODE}" == "600" ]]; then
    pass "vault key file permissions are 0600"
  else
    fail "vault key file permissions must be 0600, got: ${MODE:-unknown}"
  fi
else
  warn "vault key file not present at ${VAULT_KEY_PATH}; production should use Keychain or platform secret injection"
fi

if [[ "${TUDOR_PI_REAL_PI_TASK_EXECUTION:-}" == "1" ]]; then
  fail "TUDOR_PI_REAL_PI_TASK_EXECUTION=1 is set; production real-pi execution must be explicitly approved by an operator"
else
  pass "TUDOR_PI_REAL_PI_TASK_EXECUTION is not enabled in this environment"
fi

if [[ -n "${TUDOR_PI_VAULT_KEY:-}" ]]; then
  warn "TUDOR_PI_VAULT_KEY is present in the environment; production should prefer TUDOR_PI_VAULT_KEY_PATH or platform secret injection"
else
  pass "TUDOR_PI_VAULT_KEY is not present in this environment"
fi

if [[ "${JSON_OUTPUT}" == "1" ]]; then
  printf '{"status":"%s","messages":[' "${STATUS}"
  FIRST=1
  for message in "${MESSAGES[@]}"; do
    if [[ "${FIRST}" == "1" ]]; then
      FIRST=0
    else
      printf ','
    fi
    printf '"%s"' "$(printf '%s' "${message}" | sed 's/\\/\\\\/g; s/"/\\"/g')"
  done
  printf ']}\n'
else
  printf 'tudor-pi production readiness: %s\n' "${STATUS}"
  for message in "${MESSAGES[@]}"; do
    printf '%s\n' "${message}"
  done
fi

if [[ "${STATUS}" != "pass" ]]; then
  exit 1
fi

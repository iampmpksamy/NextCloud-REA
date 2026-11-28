#!/usr/bin/env bash
set -euo pipefail

# Idempotent GitHub initialization wrapper for Linux/macOS/WSL.
# Delegates to PowerShell script if pwsh is available, or performs core gh checks.
OWNER="${1:-pmpksamy}"
REPO="${2:-NextCloud-REA}"
FULL_REPO="${OWNER}/${REPO}"

LOGIN="$(gh api user --jq '.login')"
echo "Authenticated GitHub CLI account: ${LOGIN}"
PERMS="$(gh api "repos/${FULL_REPO}" --jq '.permissions.push')"
if [ "${PERMS}" != "true" ]; then
  echo "ERROR: Account '${LOGIN}' does not have push access to ${FULL_REPO}. Run 'gh auth login' as '${OWNER}'." >&2
  exit 1
fi

if command -v pwsh >/dev/null 2>&1; then
  exec pwsh -NoProfile -File "$(dirname "$0")/github-init.ps1" -Owner "${OWNER}" -Repo "${REPO}"
else
  echo "pwsh not installed; run scripts/github-init.ps1 on Windows PowerShell or install PowerShell Core."
  exit 1
fi

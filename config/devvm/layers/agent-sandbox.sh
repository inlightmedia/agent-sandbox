#!/usr/bin/env bash
# devvm custom layer (~/.config/devvm/layers/agent-sandbox.sh)
#
# Installs ONLY `nono` (Linux Landlock per-repo sandbox) into the shared devvm
# Linux guest image so every agent session inside the VM can be kernel-isolated
# to a single repository with ~0 MB RAM overhead.
#
# IMPORTANT:
#   Do NOT install `varlock`, 1Password CLI (`op`), or any cloud vault CLIs/tokens
#   inside this VM layer. All secret resolution and Varlock capabilities run
#   strictly on the HOST behind the custom MCP Capability Gateway (`mcp-gateway/`).

set -euo pipefail

echo "[agent-sandbox layer] Installing nono (Linux Landlock sandbox)..."
if ! command -v nono >/dev/null 2>&1; then
  curl -fsSL https://nono.sh/install.sh | sh
  # Ensure nono is on the system PATH for all users inside the VM
  if [ -x "$HOME/.local/bin/nono" ] && [ ! -e /usr/local/bin/nono ]; then
    sudo install -m 0755 "$HOME/.local/bin/nono" /usr/local/bin/nono
  fi
fi

echo "[agent-sandbox layer] Verifying Linux Landlock kernel support..."
if grep -q landlock /sys/kernel/security/lsm 2>/dev/null; then
  echo "[agent-sandbox layer] Landlock LSM is active in guest kernel."
else
  echo "[agent-sandbox layer] WARNING: Landlock LSM not listed in /sys/kernel/security/lsm."
  echo "                      Check Lima kernel version (Linux 5.13+ required for Landlock)."
fi

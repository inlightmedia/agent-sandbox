# Architecture: 3-Layer Agent Sandbox (`devvm` + `nono` + `varlock`)

This repository implements a defense-in-depth architecture for running **10–15 concurrent AI coding agents** (Claude Code, OpenAI Codex, etc.) on a **24 GB RAM Mac** without exposing production secrets, host files, or unrestricted outbound network access.

---

## Why 3 Layers?

| Layer | Tool | Mechanism | What It Protects Against | RAM Overhead |
| :--- | :--- | :--- | :--- | :--- |
| **1. Outer Shell** | `devvm` (Lima) | 1 shared Linux micro-VM + host proxy | Protects your host (`$HOME`, Keychain, `~/.ssh`, `~/.aws`, browser cookies) and enforces an outbound network allowlist | **10 GiB fixed cap** (shared by all agents) |
| **2. Per-Repo Isolation** | `nono` | Linux Landlock (inside VM) / Seatbelt (macOS) | Prevents an agent working on `repo-a` from reading, modifying, or exfiltrating `repo-b` or other VM paths | **~0 MB** per agent |
| **3. Host Secret Engine** | `varlock` (host-only) | `.env.schema` + 1Password runtime resolution | Eliminates plaintext `.env` files; `varlock` CLI is **never** installed inside the VM | **0 MB** |
| **4. Capability Broker** | `mcp-gateway` (host-only) | Custom MCP server outside the sandbox | Agents cannot access `varlock`, raw credentials, or arbitrary third-party APIs—they can only call predefined, redacted MCP functions | **~40 MB** on host |

---

## Memory Budget on a 24 GB Mac

Running 10–15 separate `devvm` instances (each defaulting to 8 GiB RAM) is impossible on 24 GB RAM. Instead:

- **macOS Host + IDE + Browser**: ~10–14 GB
- **1 Shared `devvm` Linux VM**: **10 GiB RAM cap** (`config/devvm/config.toml`)
  - 10–15 Claude Code / Codex CLI processes (~200–400 MB each) + test runners share this 10 GiB pool.
  - Each agent runs inside its own `nono` Landlock sandbox (`~0 MB` overhead), preserving strict per-repo filesystem isolation without multiplying VM memory overhead.

You can tune `DEVVM_MEMORY_GIB` in `config/sandbox.env` (or `config/sandbox.local.env`) up to `12`–`14` GiB if your host workload is light, or down to `8` GiB if you keep heavy IDEs/browsers open.

---

## Credential & Secret Boundary

The core rule is simple: **no real secrets or vault credentials ever enter the VM.**

1. **Application secrets (Stripe, Postgres, API keys, etc.):**
   - Never stored in `.env` files.
   - Defined in `.env.schema` using Varlock's `forEnv(...)`.
   - Inside the VM, `agent-run` sets `APP_ENV=sandbox` and scrubs vault/cloud env vars. `op` (1Password CLI) is **not** installed inside the VM.
   - On your Mac host, you run `varlock run -- <cmd>` with `APP_ENV=development` (1Password Touch ID) when you actually need real secrets.
2. **Agent / GitHub tokens (Anthropic, OpenAI, GitHub):**
   - Kept on the macOS host and injected at the boundary by `devvm`'s host proxy (configured via `devvm` secrets/allowlist), so the guest VM never holds raw long-lived credentials.
3. **Outbound network traffic:**
   - Governed by `devvm`'s `allowlist` tier (`config/devvm/policy`).
   - Even if an agent is prompt-injected, it cannot `curl` an attacker webhook or exfiltrate source code to arbitrary domains.
   - For fully offline tasks (e.g., running unit tests), pass `--block-net` to `agent-run`.

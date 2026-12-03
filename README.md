# Agent Sandbox (`devvm` + `nono` + `varlock`)

A lightweight, 3-layer security toolkit for running **10–15 concurrent AI coding agents** (Claude Code, OpenAI Codex, etc.) on a **24 GB RAM Mac** without exposing secrets, `.env` files, host credentials, or unrestricted internet access.

```text
Developer Host (macOS / Linux — portable across any dev machine)
│  • Holds real secrets (1Password / Keychain / ~/.ssh / ~/.aws)
│  • Runs `varlock` (host-only) + `mcp-gateway/` (Host-Side MCP Capability Broker)
│      ↳ Exposes ONLY predefined, redacted functions to agents
│      ↳ Executes privileged/third-party calls on the host; credentials never cross boundary
│  • Runs `devvm` host proxy (network allowlist + boundary token injection)
│
└── Single Shared devvm (Linux micro-VM, 10 GiB RAM cap)
    │  • Mounts dedicated ~/agent-workspace/ only
    │  • NO .env files, NO `op` CLI, NO `varlock` CLI, NO raw credentials
    │
    ├── nono (Linux Landlock) → ~/agent-workspace/repo-a  [Claude Code #1] ──┐
    ├── nono (Linux Landlock) → ~/agent-workspace/repo-b  [Claude Code #2] ──┼──▶ Host MCP Gateway
    └── nono (Linux Landlock) → ~/agent-workspace/repo-c  [Codex #3]       ──┘    (predefined tools only)
```

## Quick Start

### 1. Bootstrap your macOS host

Preview first with `--dry-run`, then run the real bootstrap:

```bash
./bin/sandbox-bootstrap --dry-run
./bin/sandbox-bootstrap
```

This installs `devvm`, `nono`, and `varlock`, links `~/.config/devvm/{config.toml,policy,layers/agent-sandbox.sh}`, creates `~/agent-workspace/`, and places read-only helper scripts in `~/agent-workspace/.sandbox-bin/`.

### 2. Add repositories to the dedicated workspace

Clone your repositories into `~/agent-workspace/` (recommended over worktrees—see [docs/git-safety.md](docs/git-safety.md)):

```bash
./bin/sandbox-repo add-clone ~/Documents/repositories/my-api
./bin/sandbox-repo init-varlock my-api   # optional: adds starter .env.schema
./bin/sandbox-repo list
```

### 3. Start the host-side MCP Capability Gateway (optional, recommended)

Run on the **host** (never inside the VM) so agents can call predefined Varlock and third-party functions without ever touching `varlock` or raw credentials:

```bash
./bin/sandbox-mcp                 # standalone (uses ephemeral bearer token)
./bin/sandbox-mcp --with-varlock  # wraps startup in `varlock run` with 1Password on host
```

Add new privileged tools in `mcp-gateway/src/tools/`—see `mcp-gateway/src/tools/privileged-example.js` for the redaction + allowlist pattern.

### 4. Start the single shared `devvm` outer shell

```bash
./bin/sandbox-vm start
```

This boots **one** Linux micro-VM (`10 GiB` RAM, `4 vCPUs`, `allowlist` network) mounted on `~/agent-workspace/`.

### 4. Launch per-repo agents inside `(devvm)`

Open as many terminals into the shared `devvm` as you need (e.g., 10–15 concurrent sessions). In each terminal, launch an agent locked strictly to one repo via `nono` (Linux Landlock):

```bash
# Preview exact Landlock permissions first
.sandbox-bin/agent-run --dry-run my-api claude

# Launch Claude Code locked strictly to ~/agent-workspace/my-api
.sandbox-bin/agent-run my-api claude

# Launch OpenAI Codex locked strictly to ~/agent-workspace/my-frontend
.sandbox-bin/agent-run my-frontend codex

# Fully offline run (blocks all outbound network)
.sandbox-bin/agent-run --block-net my-api claude
```

### 5. Review and pull changes back to your host repo

From your trusted host repo on macOS:

```bash
git -c core.hooksPath=/dev/null fetch ~/agent-workspace/my-api HEAD:agent/work
git diff main..agent/work
```

### 6. Audit your workspace

Run from the host or inside `(devvm)` to verify zero `.env` files, zero leaked vault env vars, hardened `.git/hooks`, and run `varlock scan`:

```bash
./bin/sandbox-audit
```

---

## Repository Layout

- `bin/sandbox-bootstrap` — Installs tools on macOS, links `devvm` configs, initializes `~/agent-workspace/`.
- `bin/sandbox-repo` — Adds/lists/removes isolated clones (or worktrees) in `~/agent-workspace/`.
- `bin/sandbox-vm` — Starts, sizes, checks, and stops the single shared `devvm`.
- `bin/agent-run` — Launches `claude`, `codex`, or `shell` inside a per-repo `nono` Landlock sandbox with `APP_ENV=sandbox` and scrubbed env vars.
- `bin/sandbox-audit` — Audits the workspace for `.env` files, vault credentials, git hooks, and secret leaks (`varlock scan`).
- `bin/sandbox-mcp` — Starts the host-side MCP Capability Gateway (optionally wrapped with `varlock run`).
- `mcp-gateway/` — Portable Node.js MCP server exposing predefined, redacted tools (`varlock_schema_inspect`, `varlock_schema_validate`, `varlock_secret_scan`, and `service_health_check` template).
- `config/sandbox.env` — Configurable workspace path, RAM/CPU/disk limits, network tier, and MCP gateway port (override locally via `config/sandbox.local.env`).
- `config/mcp-policy.json` — Default-deny policy controlling which host MCP capability modules and targets (e.g., allowlisted GitHub repos) are enabled (override locally via `config/mcp-policy.local.json`).
- `config/devvm/` — `config.toml`, outbound network `policy` allowlist, and `layers/agent-sandbox.sh` (installs ONLY `nono` inside the Linux VM).
- `templates/varlock/` — Starter `.env.schema` (`sandbox` mocks inside VM, 1Password Touch ID on host) and `pre-commit` hook.
- `docs/architecture.md` — Deep dive into the security model and 24 GB RAM budget.
- `docs/mcp-capabilities.md` — How the host-side Capability Broker wraps risky CLIs/APIs (`gh`, `varlock`, cloud CLIs) safely.
- `docs/git-safety.md` — Multi-repo `.git/hooks` safety and safe host-side fetching.

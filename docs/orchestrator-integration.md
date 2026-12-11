# Orchestrator Integration Contract (Two-Repo Architecture)

`agent-sandbox` is intentionally a **standalone security & execution substrate** (`devvm` + `nono` + host-only `varlock` + `mcp-gateway`). You can use it directly from your terminal with zero UI or orchestrator dependencies.

External multi-agent control planes—such as the companion **Regent** (`regent`) repository (Monarch → Regent → Short-Lived Ministers)—plug into `agent-sandbox` cleanly through the stable contract below.

---

## Clean Separation of Responsibilities

| Concern | Owned By `agent-sandbox` (This Repo) | Owned By Companion Orchestrator (e.g. `regent`) |
| :--- | :--- | :--- |
| **OS & VM Isolation** | `devvm` outer micro-VM + `nono` Landlock per-repo sandboxes | Never re-implemented; delegates to `agent-sandbox` |
| **Secret & External-CLI Boundary** | Host-only `varlock` + `mcp-gateway` (allowlists, redaction, audit log) | Surfaces `confirm`-tier MCP approvals as Decision Cards |
| **Per-Session Resource Caps** | Linux cgroup RAM caps + shared `pnpm`/`uv`/`cargo` caches | Sets concurrency limits & triggers `reap` when tasks finish |
| **Task & Context Management** | Stateless per-invocation runner | Immutable Verbatim Task Envelopes, Decision Queue, Prime Minister chat |
| **UI / Live PTY Multiplexing** | None (pure CLI + HTTP MCP server) | Web/Desktop UI, `xterm.js` PTY drawer, diff viewer |

---

## Plug-In Interface for External Orchestrators

Any orchestrator can treat `agent-sandbox` as its drop-in **Execution Backend** using four clean touchpoints:

1. **Workspace Provisioning (Host):**
   - `bin/sandbox-repo add-clone <source> <name>` — Creates an isolated, hook-hardened clone inside `$AGENT_WORKSPACE`.
   - `bin/sandbox-repo list` — Discovers available workspace repositories and `.env` cleanliness.
2. **Sandboxed Agent Spawning (Inside `devvm`, over PTY):**
   - `agent-run [--block-net] <repo> <claude|codex|antigravity|shell> [-- <args>...]`
   - The orchestrator spawns this command inside a PTY (locally via Lima SSH into the shared `devvm`).
   - `agent-sandbox` guarantees: `nono` Landlock confinement to `<repo>`, `APP_ENV=sandbox`, scrubbed secret env vars, `.env` refusal, and per-session RAM cgroup cap.
3. **Host-Side Capability Broker (`mcp-gateway`):**
   - Runs on `http://127.0.0.1:7337/mcp` on the host, configured via `config/mcp-policy.json` (or `config/mcp-policy.local.json`).
   - Future v2 addition: per-repo scoped HMAC session tokens (`sandbox token --repo <repo>`) and an optional approval webhook/callback so the orchestrator UI can approve/deny `confirm`-tier MCP tool calls in real time.
4. **Safe Host Sync & Audit (Host):**
   - `bin/sandbox-audit` — Verifies zero `.env` files and zero forbidden external CLIs inside the VM.
   - Safe fetch back to host repos via `git -c core.hooksPath=/dev/null fetch $AGENT_WORKSPACE/<repo> HEAD:<branch>`.

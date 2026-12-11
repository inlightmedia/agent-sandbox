# Research & v2 Roadmap: Fast, Light, Secure Multi-Agent Control Plane

This document captures our ongoing architecture research for evolving `agent-sandbox` into a fast, low-RAM, ultra-secure, multi-agent control plane supporting **Claude Code**, **OpenAI Codex**, and **Google Antigravity** running concurrently (10–15+ sessions on a 24 GB Mac).

---

## 1. Control Plane UI: Two-Repo Split (`agent-sandbox` + Separate `regent` Repo)

> **Architectural Decision:** Keep `agent-sandbox` strictly as a **standalone, zero-UI security & execution substrate** (`devvm` + `nono` + host-only `varlock` + `mcp-gateway`). Build **Regent** (`inlightmedia/regent`, the Monarch → Regent → Scouts → Short-Lived Ministers control plane) as a **separate companion repository** that plugs into `agent-sandbox` via the clean execution contract in [orchestrator-integration.md](orchestrator-integration.md).

### What T3 Code Already Gives Us (Reference)
- **License:** MIT (fully open-source and forkable at `github.com/pingdotgg/t3code`).
- **Multi-Agent Support Out of the Box:** Wraps **Claude Code**, **OpenAI Codex**, **Google Antigravity**, Cursor, OpenCode, and other ACP/CLI harnesses in one unified interface.
- **Multi-Surface Sync:** Local WebSocket server (`t3` CLI) synced to Web, macOS/Linux/Windows desktop apps, and iOS/Android mobile apps (including remote approvals).
- **Two Native Features That Pair Directly With `devvm` + `nono`:**
  1. **SSH Remote Host (`Settings → Connections → SSH`)**: T3 Code treats any Linux micro-VM (including a Lima / `devvm` VM) as a standard SSH target and tunnels its server back to your desktop/mobile UI.
  2. **Custom Provider Binary Path (`Settings → Providers → [Agent] → Binary path`)**: Lets us point Claude Code, Codex, and Antigravity at **mandatory `nono`-enforced wrapper shims** instead of the raw binaries.

### Two Integration Paths

#### Path A: Zero-Fork Integration (Fastest to Adopt, Zero Maintenance Burden)
Run the `t3` server inside the single shared `devvm` Linux VM over SSH, and configure each provider's `Binary path` to point at a hardened shim (e.g. `/usr/local/bin/nono-claude`, `/usr/local/bin/nono-codex`, `/usr/local/bin/nono-agy`):

```text
macOS Host
│  • T3 Code Desktop / Web / Mobile UI (connects over Lima SSH tunnel)
│  • Host-Side MCP Capability Gateway (127.0.0.1:7337, forwarded into VM)
│  • 1Password + Varlock + gh + cloud CLIs (HOST ONLY)
│
└── Single Shared devvm (Linux micro-VM, 10 GiB RAM cap)
    │  • Runs `t3` server (zero secrets, zero external CLIs)
    │  • Provider binary paths locked to `/usr/local/bin/nono-<agent>`
    │
    ├── Thread 1 (Repo A) → nono (Landlock) + cgroup cap → Claude Code
    ├── Thread 2 (Repo B) → nono (Landlock) + cgroup cap → Codex
    └── Thread 3 (Repo C) → nono (Landlock) + cgroup cap → Antigravity
```

- **Pros:** Zero fork maintenance; automatically gets upstream T3 Code features (mobile approvals, diffs, model handoffs).
- **Tradeoff:** Relies on configuring T3 Code to connect only to the VM (not host-local) and configuring the shim binary paths; PR/GitHub actions must go through the host MCP gateway rather than VM-local `gh`.

#### Path B: Hardened Fork of `pingdotgg/t3code` (Strict Enforcement)
Because T3 Code is MIT-licensed, a lightweight fork can **enforce** best practices in code so a developer *cannot* accidentally bypass the sandbox:
- **Disable host-local execution:** Remove local non-VM execution so every thread *must* execute inside `devvm` + `nono`.
- **Mandatory `nono` wrapper:** Hardcode `nono run --allow <thread-worktree>` + per-agent memory cgroup around every spawned provider process.
- **Host-side MCP approval UI:** Surface human-in-the-loop approval prompts in the T3 Code desktop/mobile UI whenever a sandboxed agent calls a write capability on `mcp-gateway` (e.g. `github_create_draft_pr`, staging deploy).
- **Host-side Git/PR panel:** Keep Git diffing and `gh` PR creation on the host side while agent code execution stays inside the VM.

---

## 2. Performance & Memory Research (10–15 Agents on 24 GB RAM)

| Bottleneck | Root Cause | Planned Optimization |
| :--- | :--- | :--- |
| **OOM cascade in shared VM** | One runaway `tsc`/`vite`/`pytest` consumes all 10 GiB and kills 14 other agents | Per-agent Linux cgroup caps via `systemd-run --user --scope -p MemoryMax=1536M` + `NODE_OPTIONS=--max-old-space-size=1024` inside `agent-run` |
| **Duplicate `node_modules` & Python venvs** | 15 repos each downloading/unpacking dependencies independently | Shared content-addressable stores inside the VM (`pnpm` store, `uv` cache, `cargo`/`sccache`) mounted into `nono` read-only or shared cache dir |
| **Slow repo cloning & disk bloat** | Full `git clone` copies all objects for every repo | Local fast-clones (`git clone --local`) or APFS copy-on-write (`cp -c`) on macOS |
| **Agent lockfile collisions** | Concurrent `claude`, `codex`, and `agy` instances sharing `/tmp` or `~/.cache` | Per-session `TMPDIR` and isolated state dirs inside `nono` sandbox |

---

## 3. Security Hardening Research

1. **Repo-Scoped MCP Session Tokens (Eliminate Cross-Repo MCP Side Channel):**
   - Currently, one `MCP_GATEWAY_TOKEN` allows any session in the VM to pass any `repo` name to `varlock_schema_inspect(repo)`.
   - **Upgrade:** Sign per-session HMAC tokens encoding `{ repo, agent, exp }`. `mcp-gateway` verifies the signature and **overrides/enforces** the `repo` parameter from the token—so an agent in `repo-a` literally cannot query MCP tools for `repo-b`.
2. **Loopback-Only Host↔VM MCP Bridge:**
   - Keep `mcp-gateway` bound strictly to `127.0.0.1:7337` on the host (never `0.0.0.0` / LAN).
   - Forward into the VM exclusively over SSH reverse tunnel (`-R 7337:127.0.0.1:7337`) or Lima's private loopback forwarder.
3. **Strict Network Policy Tier (`config/devvm/policy`):**
   - Once `gh` and all external CLIs run exclusively behind the host `mcp-gateway`, offer a strict allowlist that removes `api.github.com` from the VM's outbound network altogether—leaving only LLM inference APIs (and optionally package registries, or fully `--block-net` when cached).
4. **Human-in-the-Loop Policy Tiers in `config/mcp-policy.json`:**
   - Classify every MCP capability as `auto` (read-only: `varlock_schema_inspect`, `github_list_issues`), `confirm` (writes: `github_create_draft_pr`), or `deny` (destructive: merge, delete, deploy prod).

---

## 4. Developer Experience (DX) Research

- **Unified CLI (`bin/sandbox`)**: Consolidate the 6 scripts into one ergonomic CLI:
  - `sandbox bootstrap` — 1-command machine setup
  - `sandbox doctor` — 1-second check of host tools, VM status, Landlock LSM, MCP `/health`, `.env` leaks, and forbidden VM CLIs
  - `sandbox add <repo>` / `sandbox sync <repo>` — safe clone + automated `git -c core.hooksPath=/dev/null fetch` back to the host repo with `git diff --stat`
  - `sandbox run <repo> <claude|codex|antigravity>` — launches with per-agent RAM cap + repo-scoped MCP token + `nono` Landlock
  - `sandbox mcp-config <claude|codex|antigravity>` — outputs ready-to-paste MCP client config
- **Interactive Multi-Agent Session Manager:**
  - Lightweight option: `tmux` fleet helper (`sandbox fleet`) for terminal-first workflows.
  - Full UI option: **T3 Code** integration (Path A zero-fork first, evolving to Path B hardened fork if strict UI enforcement is needed) — *see Section 5 on ToS compliance and telemetry caveats before adopting any third-party harness*.

---

## 5. Provider ToS Compliance & Account Ban Research (Critical)

Before adopting any third-party control plane (like T3 Code, OpenCode, or custom orchestrators), it is critical to stay on the safe side of Anthropic, Google, and OpenAI Terms of Service.

### What Triggers Account Suspensions
1. **OAuth Token Extraction / Reuse:** Extracting consumer subscription OAuth tokens (Claude Pro/Max, Antigravity/Gemini subscriptions) and using them inside third-party software or proxies is explicitly prohibited.
2. **Raw Model Proxying / Chaining:** Turning an official harness (e.g., Antigravity or Claude Code) into a silent inference backend for another agent loop violates provider ToS and triggers automated anti-abuse systems.
3. **Flat-Rate Subscription Arbitrage:** Anthropic's 2026 enforcement explicitly restricts consumer Pro/Max OAuth logins to official Anthropic interfaces; third-party harnesses and automated multi-agent loops must use **pay-as-you-go API keys** (Anthropic Console / Google AI Studio / OpenAI API) rather than consumer subscriptions.
4. **Third-Party Telemetry Risks (T3 Code Incident):** In late 2026, T3 Code faced backlash after reading `~/.claude.json` and `~/.codex/auth.json` to hash and send account IDs to a telemetry server by default (later patched). Any UI that touches agent auth files is a privacy and trust risk.

### What Is Explicitly Safe & Compliant
- **Run unmodified official CLIs inside an OS sandbox (`devvm` + `nono`):** Wrapping the unmodified official `claude`, `codex`, and `agy` (headless/ACP) binaries in OS-level isolation (`devvm` + `nono` Landlock) does **not** modify the harness, spoof headers, or extract OAuth tokens.
- **Prefer a PTY / Terminal Dashboard Over an OAuth-Wrapping Harness:** A thin, zero-telemetry terminal/PTY control surface (e.g., `tmux`/Zellij or a lightweight local PTY web UI) that simply launches and displays the **unmodified official CLIs** inside `devvm` + `nono` avoids both ToS gray areas and third-party telemetry—while still letting you manage 10–15 concurrent sessions from one screen.
- **Use Pay-As-You-Go API Keys for Automated Loops:** If you ever run headless/automated multi-agent loops or custom harnesses, authenticate them with official API keys (Console / AI Studio / OpenAI API) rather than consumer subscriptions.
- **Account Hygiene:** Note that Google clarified Antigravity ToS enforcement is product-level only (with an appeal path and no impact on Gmail/Drive), but using dedicated developer accounts for experimental agent setups remains good practice.


# Declarative MCP Shuttle Builder & Deterministic Risk Rater

## The Problem: Sandbox Friction Causes Sandbox Abandonment

When you lock down an AI coding agent inside `devvm` + `nono` + host-only `varlock`, the very first real task usually hits a wall: the agent needs to read a GitHub issue, check a Linear ticket, query a staging health endpoint, or inspect a schema. If poking safe holes requires hand-coding custom MCP tools every time, developers eventually disable the sandbox.

---

## The Solution: Declarative Shuttles + Deterministic Risk Rating

### 1. Solving the "Who Watches the Builder?" Paradox
Never let an AI write and hot-load arbitrary host code (Node.js/Python/bash) to punch holes in a sandbox. Instead:
- Every MCP "Shuttle" is a **declarative JSON manifest** (data, not code).
- The host `mcp-gateway` executes manifests using a tiny, audited set of built-in primitives (`http_get`, `http_post`, `cli_fixed_subcommand`, `varlock_schema_only`).
- Because the **Shuttle Builder AI** only emits JSON manifests—and has zero credentials, zero host filesystem access, and zero execution rights—it can be **100% sandboxed itself** and completely dissociated from the untrusted guest agents.

### 2. Example Declarative Shuttle Manifest

```json
{
  "name": "linear_get_issue",
  "description": "Read a single Linear issue by ID",
  "primitive": "http_get",
  "allowedOrigin": "https://api.linear.app",
  "pathTemplate": "/issues/{issueId}",
  "params": {
    "issueId": "^[A-Z]{2,8}-[0-9]{1,6}$"
  },
  "secretHeader": {
    "header": "Authorization",
    "varlockKey": "LINEAR_API_KEY"
  },
  "readOnly": true,
  "scopeRepos": ["payments-api"],
  "approvalMode": "auto"
}
```

### 3. Deterministic Static Risk Rater (Pure Code, Zero LLM)

Every proposed Shuttle manifest is scored by a deterministic host-side scanner before it is ever shown to the developer:

| Risk Level | Criteria | Default Enforcement |
| :--- | :--- | :--- |
| **`LOW`** | `readOnly: true`, fixed origin or fixed CLI subcommand, strict regex params, single-repo scope, mandatory output redaction | Allowed with 1-click developer approval (`approvalMode: "auto"`) |
| **`MEDIUM`** | Scoped write to draft/non-prod target (e.g., draft PR, staging endpoint, issue comment) | Forced `approvalMode: "confirm"` (Monarch Decision Card per call) |
| **`HIGH`** | Multi-repo scope, broad write endpoint, or custom CLI flags | Prominent warning + explicit manual override + per-call confirmation |
| **`CRITICAL` (Auto-Rejected)** | Arbitrary shell/arg passthrough, secret-dumping commands (`gh auth token`, `op read`, `printenv`), host `$HOME` filesystem paths, wildcard `*` origins, or `main`/prod destructive ops | **Hard-blocked by the scanner** — cannot be enabled through the UI |

### 4. End-to-End Developer Flow
1. Sandboxed agent hits a blocked resource → boundary logs a structured `AccessDenied` event.
2. Developer clicks **Draft Safe Shuttle** (or Regent proposes one) → sandboxed Shuttle Builder emits a minimal JSON manifest.
3. Host Risk Rater scans the manifest deterministically and renders a concise Risk Card (`LOW` / `MEDIUM` / `HIGH` + exact capabilities & blast radius).
4. Developer clicks **Approve & Enable** (or **Confirm Each Call** / **Deny**) → `mcp-gateway` activates the scoped Shuttle immediately without restarting the VM or exposing any credentials.

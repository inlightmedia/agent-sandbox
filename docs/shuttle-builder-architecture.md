# The Sentry: Declarative MCP Shuttle Builder, Surface-Area Mapper & Policy Hierarchy

> **Role in the Court:** **The Sentry** stands at the doorway of the sandbox, inspecting every API, CLI, and MCP surface area, stripping out unsafe capabilities, and enforcing `Structural Floor > Remote Org Policy > Local Policy` before anything crosses the boundary.

## The Problem: Sandbox Friction vs. Agent Capability Discovery

Locking an AI agent inside `devvm` + `nono` + host-only `varlock` creates two competing tensions:
1. **Too strict / one-off poking:** If nothing is exposed, agents don't even know what capabilities exist and constantly hit walls until developers disable the sandbox.
2. **Too loose:** Exposing raw CLIs (`gh`, `aws`, `stripe`) or arbitrary upstream MCP servers hands prompt-injected agents destructive or secret-leaking powers.

---

## 1. Whole-Resource Surface-Area Mapping

Instead of wiring one tool call at a time in the dark, point the **Shuttle Builder** at a target resource:
- An **OpenAPI / Swagger spec** (e.g., Linear, Stripe, internal REST APIs)
- A **CLI surface** (e.g., `gh`, `kubectl`, `wrangler`)
- An **upstream MCP server's `tools/list` schema**

The sandboxed Shuttle Builder inspects the full schema and generates a **Declarative Capability Landscape** (pure JSON manifests—never arbitrary executable host code), evaluated by a **2-Layer Risk Pipeline** (zero fragile regex heuristics!):

1. **Layer 1 — Deterministic Structural Floor (`mcp-gateway/src/shuttles/structural-floor.js`):** Enforces hard mechanical invariants only (audited primitive, no raw shell/arg passthrough, no wildcard `*` origins, no `$HOME` paths, anchored parameter regexes, mandatory output redaction).
2. **Layer 2 — Multi-Label Decisions API Classifier (`mcp-gateway/src/shuttles/classifier.js`):** Classifies each operation across **3 orthogonal axes** (`action`, `data`, `scope`) with confidence scores. Those exact labels **are** the UI explanation (no thinking model needed!). Any operation with confidence `< 0.75` is flagged `needsLazyExplain: true` so a generative model is invoked **lazily only on ambiguous edge cases or on demand**.

| Risk Level | Default Posture | Examples | Enforcement |
| :--- | :--- | :--- | :--- |
| **`LOW`** | **Checked (Enabled)** · `auto` | `gh issue list`, `gh pr view`, `GET /issues/{id}`, `varlock_schema_inspect` | Runs automatically with output secret redaction |
| **`MEDIUM`** | **Opt-in** · `confirm` | `gh pr create --draft`, `POST /comments`, staging health check | Requires Monarch confirmation card per call |
| **`HIGH`** | **Unchecked** · explicit risk acceptance | Production writes, broad multi-repo mutations, role/config edits | Developer must explicitly check + accept risk; forced `confirm` |
| **`CRITICAL`** | **Locked / Hard-Blocked** | `gh auth token`, `gh repo delete`, `op read`, `printenv`, raw shell `exec`, `*` wildcards | Auto-rejected by static rater; cannot be enabled via UI |

### Developer Review Experience
- You see the entire proposed surface area of the tool on one screen with plain-English risk explanations.
- Click **Approve Recommended Shape**, or uncheck/check individual operations to declare your **Local Tool Policy** (`config/policies/<tool>.local.json`).
- Approved operations are immediately advertised to sandboxed agents via `mcp-gateway`'s `tools/list`, so agents know exactly what safe capabilities they can reach for.
- If an agent later requests an unchecked operation, it triggers a clean 1-click access request rather than a dead end.

---

## 2. Two-Tier Policy Hierarchy: Remote Org Policy > Local Policy

To support teams and companies, `mcp-gateway` evaluates policies in strict top-down precedence:

```text
1. Remote Org Policy (signed HTTPS / Git URL, cached locally)
   ├── hardDeny[]      → Company blacklist. CANNOT be overridden locally.
   ├── forceConfirm[]  → Org allows only with Monarch confirmation per call.
   └── orgDefaults{}   → Pre-approved safe baseline shapes for instant onboarding.
           │
           ▼
2. Local Developer Policy (config/policies/*.local.json)
   ├── Can further restrict (uncheck) any org-allowed tool.
   └── Can enable non-blacklisted MEDIUM/HIGH tools with explicit risk acceptance.
           │
           ▼
3. Built-in Gateway Floor (non-negotiable)
   └── Output secret redaction + zero raw shell passthrough + per-task/repo HMAC tokens.
```

### Example Remote Org Policy (`org-policy.json`)

```json
{
  "version": "1.0",
  "org": "acme-engineering",
  "hardDeny": [
    "github:repo_delete",
    "github:auth_token",
    "aws:iam_*",
    "postgres:prod_write"
  ],
  "forceConfirm": [
    "github:create_draft_pr",
    "deploy:staging"
  ],
  "orgDefaults": {
    "github": ["issue_list", "pr_view", "pr_checks"],
    "varlock": ["schema_inspect", "secret_scan", "schema_validate"]
  }
}
```

---

## 3. Solving the "Who Watches the Builder?" Paradox

- The Shuttle Builder AI **never writes executable host code** and **never sees host credentials**.
- It is 100% sandboxed and outputs only **declarative JSON Shuttle manifests** bound to audited built-in host primitives (`http_get`, `http_post`, `cli_fixed_subcommand`, `varlock_schema_only`).
- Every manifest passes through the **Deterministic Static Risk Rater** (pure code, zero LLM), **Remote Org Policy check**, and **Monarch sign-off** before `mcp-gateway` activates it.

# The Courier: Declarative MCP Shuttle Builder, Surface-Area Mapper & Policy Hierarchy

> **Role in the Court:** **The Courier** carries approved goods back and forth across the sandbox wall—inspecting every API, CLI, and MCP surface area, stripping out unsafe baggage, and enforcing `Structural Floor > Remote Org Policy > Local Policy` before anything crosses the boundary.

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
   ├── monitor[]       → Allowed, but tagged `high_scrutiny` and streamed to the org
   │                     security telemetry pipeline (SIEM / webhook) for review.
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

### Standalone Port Control Console & Security Telemetry Loop
- **Standalone App (`./bin/port-control`):** **Port Control** runs independently on its own host-only port (`http://127.0.0.1:7338`), completely segregated from Regent and all AI agents—both for individual developers authoring local policies and for company security teams mapping APIs/CLIs/MCPs to publish versioned Remote Org Policies.
- **Data-Driven Policy Feedback Loop:** Every `ALLOW`, `MONITOR`, `CONFIRM`, and `HARD_DENY` event emits a secret-redacted structured telemetry record (`{ timestamp, org, repo, agent, shuttle, riskAxes, severity, posture, outcome }`) to a pluggable sink (local JSONL, HTTPS webhook, or SIEM), letting security teams observe real high-risk agent tool usage and refine policies from actual data.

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

## 3. Hard Trust Boundary: Monarch ↔ Courier Trusted Path

**The Courier lives inside `agent-sandbox` (not inside Regent) and holds higher authority than Regent and every other AI persona.**

- **Total Segregation:** Regent, Scouts, Ministers, The Inquisitor, and The Steward have **zero** access to The Courier's policy/admin endpoints and **cannot** instruct, bias, or modify what crosses the sandbox boundary.
- **Direct Monarch ↔ Courier Channel:** When a Minister hits a blocked tool/API, Regent may note that it is blocked, **but Regent never renders or proxies Courier approval decisions**. Instead, the Monarch interacts directly with The Courier (either via Courier's standalone local UI or an isolated Courier panel in Regent wired directly to `agent-sandbox`'s host-only Courier endpoint):
  1. The Courier blocks the unapproved call and surfaces the raw, factual block event directly to the Monarch.
  2. The Monarch clicks **Map Least-Risk Profile** → The Courier runs the Structural Floor + Multi-Label Decisions API and presents the scored surface-area checklist.
  3. The Monarch approves or customizes the profile directly with The Courier → the sandboxed agent can now use *only* that approved surface area.
- **Declarative Only:** The Shuttle Builder never writes executable host code and never sees host credentials—it outputs only declarative JSON manifests executed by audited host primitives.

---

## 4. Future Roadmap: Ingress & Egress Content Scanning

Because The Courier carries everything crossing in and out of the sandbox, future milestones will add:
- **Ingress Scanning:** Prompt-injection detection on incoming third-party data (GitHub issues, PR comments, external API responses) before it enters the sandbox.
- **Egress Scanning:** Deep inspection of outbound commands and payloads for high-risk data, PII, or credential exfiltration before anything leaves the sandbox.

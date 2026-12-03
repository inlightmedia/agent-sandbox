# Host-Side MCP Capability Broker Design

## Core Principle: Zero-Privilege VM, Narrow Host Capabilities

Anything that touches the outside world—third-party APIs, cloud accounts, GitHub, secrets managers, deployment targets, databases—**does not belong inside the VM**.

Instead:
1. **Inside the `devvm` / `nono` sandbox:** Only language runtimes, compilers, linters, test runners, and the coding agent. **No** `gh`, `aws`, `gcloud`, `kubectl`, `terraform`, `wrangler`, `stripe`, `varlock`, `op`, or API tokens.
2. **Outside the sandbox (on the host):** `mcp-gateway/` holds the credentials (via `varlock run` + 1Password on the host) and exposes **only predefined, narrow, auditable functions** to sandboxed agents.

---

## Rules for Adding New Capability Modules

When wrapping any third-party CLI or API in `mcp-gateway/src/tools/`:

1. **Never build a raw CLI passthrough** (e.g., never expose `run_gh(args)` or `run_aws(args)`).
   - A prompt-injected agent could pass `gh auth token`, `gh repo delete`, or `aws iam create-access-key`.
   - Instead, expose narrow functions with fixed subcommands (`github_list_issues`, `github_get_pr_checks`, `github_create_draft_pr`).
2. **Always use `execFile`, never `exec` / shell strings**, and validate every parameter with `zod` regexes/enums.
3. **Default-deny via `config/mcp-policy.json`** (override locally in gitignored `config/mcp-policy.local.json`).
   - Every capability module and every target (repo, org, environment, cluster) must be explicitly allowlisted.
   - Keep destructive/write actions disabled by default (`allowDraftPrCreate: false`).
4. **Always redact output** with `redactOutput(text, [knownSecrets...])` before returning across the host → VM boundary.
5. **Always log to the host audit log** (`audit({ tool, ...args })`) so you have an append-only record at `~/.local/state/agent-sandbox/mcp-audit.jsonl`.

---

## Example: Enabling GitHub Capabilities Locally

Copy `config/mcp-policy.json` to `config/mcp-policy.local.json` (gitignored) and allowlist only the repos you want agents to interact with:

```json
{
  "auditLogPath": "~/.local/state/agent-sandbox/mcp-audit.jsonl",
  "modules": {
    "varlock": {
      "enabled": true
    },
    "github": {
      "enabled": true,
      "allowedRepos": ["my-org/my-api"],
      "allowDraftPrCreate": true
    },
    "serviceHealth": {
      "enabled": false,
      "allowedEnvironments": ["staging"]
    }
  }
}
```

Then start the gateway on your host:

```bash
./bin/sandbox-mcp --with-varlock
```

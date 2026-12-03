import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DEFAULT_POLICY = {
  auditLogPath: "~/.local/state/agent-sandbox/mcp-audit.jsonl",
  modules: {
    varlock: { enabled: true },
    github: { enabled: false, allowedRepos: [], allowDraftPrCreate: false },
    serviceHealth: { enabled: false, allowedEnvironments: ["staging"] },
  },
};

function expandHome(p) {
  if (!p) return p;
  return p.startsWith("~/") ? path.join(os.homedir(), p.slice(2)) : p;
}

export function loadPolicy(policyPath) {
  if (!policyPath || !fs.existsSync(policyPath)) {
    return structuredClone(DEFAULT_POLICY);
  }
  const raw = JSON.parse(fs.readFileSync(policyPath, "utf8"));
  return {
    auditLogPath: raw.auditLogPath || DEFAULT_POLICY.auditLogPath,
    modules: {
      varlock: { ...DEFAULT_POLICY.modules.varlock, ...(raw.modules?.varlock || {}) },
      github: { ...DEFAULT_POLICY.modules.github, ...(raw.modules?.github || {}) },
      serviceHealth: {
        ...DEFAULT_POLICY.modules.serviceHealth,
        ...(raw.modules?.serviceHealth || {}),
      },
    },
  };
}

/**
 * Append a structured audit event on the host for every MCP tool invocation.
 */
export function createAuditLogger(policy) {
  const logFile = expandHome(policy.auditLogPath);

  return function logAudit(event) {
    try {
      fs.mkdirSync(path.dirname(logFile), { recursive: true });
      const record = {
        timestamp: new Date().toISOString(),
        ...event,
      };
      fs.appendFileSync(logFile, `${JSON.stringify(record)}\n`, { mode: 0o600 });
    } catch (err) {
      console.error(`[mcp-gateway] Failed to write audit log: ${err.message}`);
    }
  };
}

/**
 * Assert that a target (e.g. "owner/repo") is explicitly listed in an allowlist.
 */
export function assertAllowlisted(value, allowlist, label) {
  if (!Array.isArray(allowlist) || allowlist.length === 0) {
    throw new Error(`Denied: no ${label} allowlist is configured in config/mcp-policy.json.`);
  }
  if (!allowlist.includes(value)) {
    throw new Error(`Denied: ${label} "${value}" is not in the configured allowlist.`);
  }
}

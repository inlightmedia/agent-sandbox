import fs from "node:fs";
import { checkStructuralFloor } from "./structural-floor.js";

function matchesPattern(id, pattern) {
  if (pattern === id) return true;
  if (!pattern.includes("*")) return false;
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`).test(id);
}

function matchesAny(id, patterns = []) {
  return Array.isArray(patterns) && patterns.some((p) => matchesPattern(id, p));
}

export async function loadRemoteOrgPolicy(source) {
  if (!source) return null;
  if (source.startsWith("https://") || source.startsWith("http://127.0.0.1")) {
    const res = await fetch(source);
    if (!res.ok) throw new Error(`Failed to fetch remote org policy (${res.status}): ${source}`);
    return await res.json();
  }
  if (fs.existsSync(source)) {
    return JSON.parse(fs.readFileSync(source, "utf8"));
  }
  throw new Error(`Org policy source not found: ${source}`);
}

/**
 * Evaluates effective Shuttle policy in strict top-down precedence:
 *   1. Built-in Structural Floor (hard invariants — cannot be overridden)
 *   2. Remote Org Policy (`hardDeny` blacklist CANNOT be overridden locally; `forceConfirm` always applies)
 *   3. Local Developer Policy (can restrict further, or enable non-blacklisted tools)
 */
export function evaluateLandscapePolicy(landscape, { orgPolicy = null, localPolicy = null } = {}) {
  const hardDeny = orgPolicy?.hardDeny || [];
  const forceConfirm = orgPolicy?.forceConfirm || [];

  const localEnabled = new Set(localPolicy?.enabled || []);
  const localDisabled = new Set(localPolicy?.disabled || []);

  return landscape.items.map((item) => {
    const id = item.id;
    const floor = item.structural || checkStructuralFloor(item.manifest);

    // 1. Structural Floor (non-negotiable)
    if (!floor.allowed) {
      return {
        id,
        effectiveEnabled: false,
        approvalMode: "blocked",
        decidedBy: "structural-floor",
        reason: floor.violations.join(" "),
        severity: "CRITICAL",
        tags: item.classification?.tags || [],
        needsLazyExplain: false,
      };
    }

    // 2. Remote Org Policy `hardDeny` (cannot be overridden locally!)
    if (matchesAny(id, hardDeny)) {
      return {
        id,
        effectiveEnabled: false,
        approvalMode: "blocked",
        decidedBy: "remote-org-policy",
        reason: `Blocked by organization hardDeny policy (${orgPolicy?.org || "org"}). Cannot be overridden locally.`,
        severity: item.classification?.severity || "CRITICAL",
        tags: item.classification?.tags || [],
        needsLazyExplain: false,
      };
    }

    // 3. Determine enablement from Local Policy vs. recommended posture
    let enabled = Boolean(item.recommendedEnabled);
    let decidedBy = "classifier-default";

    if (localDisabled.has(id)) {
      enabled = false;
      decidedBy = "local-policy";
    } else if (localEnabled.has(id)) {
      enabled = true;
      decidedBy = "local-policy";
    }

    // 4. Determine approval mode (org `forceConfirm` always wins over `auto`)
    let approvalMode = item.classification?.approvalMode || "confirm";
    if (matchesAny(id, forceConfirm) && approvalMode === "auto") {
      approvalMode = "confirm";
      decidedBy = "remote-org-policy+local";
    }
    if (approvalMode === "blocked" && !localEnabled.has(id)) {
      enabled = false;
    }

    return {
      id,
      effectiveEnabled: enabled,
      approvalMode: enabled ? (approvalMode === "blocked" ? "confirm" : approvalMode) : "disabled",
      decidedBy,
      severity: item.classification?.severity || "MEDIUM",
      tags: item.classification?.tags || [],
      minConfidence: item.classification?.minConfidence ?? null,
      needsLazyExplain: Boolean(item.classification?.needsLazyExplain),
    };
  });
}

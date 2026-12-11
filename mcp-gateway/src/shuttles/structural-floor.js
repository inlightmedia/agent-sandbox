/**
 * Layer 1: Deterministic Structural Floor (Zero Heuristics).
 *
 * Enforces ONLY hard mechanical invariants of a declarative Shuttle manifest.
 * Never tries to guess semantic API risk with fragile regexes — semantic risk
 * is handled by Layer 2 (the Multi-Label Decisions API classifier).
 */

const AUDITED_PRIMITIVES = new Set(["http_get", "http_post", "cli_fixed_subcommand"]);

const FORBIDDEN_PATH_PREFIXES = ["~/", "$HOME", "/Users/", "/home/", "/etc/", "/var/", "/root/"];

const FORBIDDEN_CLI_SUBCOMMANDS = [
  ["gh", "auth", "token"],
  ["op", "read"],
  ["op", "item", "get"],
  ["printenv"],
  ["env"],
  ["sh"],
  ["bash"],
  ["zsh"],
];

export function checkStructuralFloor(manifest) {
  const violations = [];

  if (!manifest || typeof manifest !== "object") {
    return { allowed: false, violations: ["Manifest must be an object."] };
  }
  if (!manifest.name || !/^[a-z][a-z0-9_:-]{1,63}$/.test(manifest.name)) {
    violations.push(`Invalid shuttle name "${manifest.name}".`);
  }
  if (!AUDITED_PRIMITIVES.has(manifest.primitive)) {
    violations.push(
      `Primitive "${manifest.primitive}" is not in audited set (${[...AUDITED_PRIMITIVES].join(", ")}). Raw shell/code execution is prohibited.`
    );
  }

  // HTTP primitive structural invariants
  if (manifest.primitive === "http_get" || manifest.primitive === "http_post") {
    if (!manifest.allowedOrigin || manifest.allowedOrigin.includes("*")) {
      violations.push("HTTP shuttle requires an explicit allowedOrigin with no wildcards (*).");
    } else {
      try {
        const parsed = new URL(manifest.allowedOrigin);
        if (parsed.protocol !== "https:" && parsed.hostname !== "127.0.0.1") {
          violations.push("allowedOrigin must use https:// (except host-local 127.0.0.1).");
        }
      } catch {
        violations.push(`Invalid allowedOrigin URL: "${manifest.allowedOrigin}".`);
      }
    }
    if (!manifest.pathTemplate || !manifest.pathTemplate.startsWith("/")) {
      violations.push("HTTP shuttle requires a pathTemplate starting with '/'.");
    }
  }

  // CLI primitive structural invariants
  if (manifest.primitive === "cli_fixed_subcommand") {
    if (!Array.isArray(manifest.fixedCommand) || manifest.fixedCommand.length === 0) {
      violations.push("cli_fixed_subcommand requires a non-empty fixedCommand array (no shell strings).");
    } else {
      const cmdLower = manifest.fixedCommand.map((s) => String(s).toLowerCase());
      for (const forbidden of FORBIDDEN_CLI_SUBCOMMANDS) {
        const matches = forbidden.every((tok, idx) => cmdLower[idx] === tok);
        if (matches) {
          violations.push(`Forbidden credential/shell command: "${forbidden.join(" ")}".`);
        }
      }
    }
    if (manifest.allowArbitraryArgs === true) {
      violations.push("Arbitrary CLI argument passthrough (allowArbitraryArgs) is prohibited.");
    }
  }

  // Parameter schema invariants: every interpolated param must have a strict regex
  if (manifest.params && typeof manifest.params === "object") {
    for (const [paramName, pattern] of Object.entries(manifest.params)) {
      if (typeof pattern !== "string" || !pattern.startsWith("^") || !pattern.endsWith("$")) {
        violations.push(`Param "${paramName}" must define an anchored regex (^...$).`);
      } else {
        try {
          new RegExp(pattern);
        } catch {
          violations.push(`Param "${paramName}" has invalid regex: "${pattern}".`);
        }
      }
    }
  }

  // Never allow host filesystem paths outside workspace
  const serialized = JSON.stringify(manifest);
  for (const prefix of FORBIDDEN_PATH_PREFIXES) {
    if (serialized.includes(prefix)) {
      violations.push(`Host filesystem path reference "${prefix}" is prohibited in Shuttle manifests.`);
    }
  }

  // Output redaction cannot be disabled
  if (manifest.redactOutput === false) {
    violations.push("Output secret redaction cannot be disabled.");
  }

  return {
    allowed: violations.length === 0,
    violations,
  };
}

import fs from "node:fs";
import path from "node:path";

/**
 * Resolve a repository name strictly inside AGENT_WORKSPACE.
 * Blocks path traversal (".."), absolute paths, hidden dirs, and symlinks escaping the workspace.
 */
export function resolveRepoDir(workspaceDir, repoName) {
  if (!repoName || typeof repoName !== "string") {
    throw new Error("Repository name is required.");
  }
  if (!/^[a-zA-Z0-9._-]+$/.test(repoName) || repoName.startsWith(".")) {
    throw new Error(`Invalid repository name: "${repoName}"`);
  }

  const realWorkspace = fs.realpathSync(workspaceDir);
  const candidate = path.resolve(realWorkspace, repoName);

  if (!fs.existsSync(candidate) || !fs.statSync(candidate).isDirectory()) {
    throw new Error(`Repository "${repoName}" does not exist in workspace.`);
  }

  const realCandidate = fs.realpathSync(candidate);
  const relative = path.relative(realWorkspace, realCandidate);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`Access denied: "${repoName}" resolves outside workspace.`);
  }

  return realCandidate;
}

/**
 * Scrub common secret formats and any known sensitive values before returning
 * tool output across the host -> sandbox boundary.
 */
const SECRET_PATTERNS = [
  { regex: /\b(sk_(?:live|test)_[A-Za-z0-9]{16,})\b/g, replacement: "[REDACTED]" },
  { regex: /\b(gh[pousr]_[A-Za-z0-9]{20,})\b/g, replacement: "[REDACTED]" },
  { regex: /\b(AKIA[0-9A-Z]{16})\b/g, replacement: "[REDACTED]" },
  { regex: /\b(ops_[A-Za-z0-9_-]{20,})\b/g, replacement: "[REDACTED]" },
  { regex: /\b(Bearer\s+[A-Za-z0-9._~+/=-]{16,})\b/gi, replacement: "Bearer [REDACTED]" },
  { regex: /(postgres(?:ql)?:\/\/[^:\s]+:)([^@\s]+)(@)/gi, replacement: "$1[REDACTED]$3" },
];

export function redactOutput(text, extraSecrets = []) {
  if (typeof text !== "string") return "";
  let out = text;

  for (const secret of extraSecrets) {
    if (secret && secret.length >= 6) {
      out = out.split(secret).join("[REDACTED]");
    }
  }

  for (const { regex, replacement } of SECRET_PATTERNS) {
    out = out.replace(regex, replacement);
  }

  return out;
}

/**
 * Parse a Varlock .env.schema file and return ONLY safe metadata
 * (variable names, decorators, descriptions, non-sensitive defaults).
 * Sensitive values and 1Password op:// references are never returned raw.
 */
export function parseEnvSchemaSafe(schemaContent) {
  const lines = schemaContent.split(/\r?\n/);
  const entries = [];
  let pendingComments = [];
  let parenDepth = 0;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      if (parenDepth === 0) pendingComments = [];
      continue;
    }

    // Track multiline expressions like forEnv(...) so inner lines aren't parsed as top-level keys
    if (parenDepth > 0) {
      for (const ch of line) {
        if (ch === "(") parenDepth++;
        else if (ch === ")") parenDepth = Math.max(0, parenDepth - 1);
      }
      continue;
    }

    if (line.startsWith("#")) {
      if (!line.includes("@plugin(") && !line.includes("@initOp(") && line !== "# ---") {
        pendingComments.push(line.replace(/^#\s*/, ""));
      }
      continue;
    }

    const match = line.match(/^([A-Z][A-Z0-9_]*)\s*=(.*)$/);
    if (match) {
      const key = match[1];
      const rawValue = match[2].trim();
      for (const ch of rawValue) {
        if (ch === "(") parenDepth++;
        else if (ch === ")") parenDepth = Math.max(0, parenDepth - 1);
      }

      const decorators = pendingComments.join(" ");
      const isSensitive = /@sensitive\b/.test(decorators) || /op\(/.test(rawValue);
      const isRequired = /@required\b/.test(decorators);
      const isInternal = /@internal\b/.test(decorators);
      const typeMatch = decorators.match(/@type=([^\s]+)/);

      if (!isInternal) {
        entries.push({
          key,
          required: isRequired,
          sensitive: isSensitive,
          type: typeMatch ? typeMatch[1] : "string",
          exampleOrDefault: isSensitive ? "[SENSITIVE - managed on host]" : rawValue,
        });
      }
      pendingComments = [];
    }
  }

  return entries;
}

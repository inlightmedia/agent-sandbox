import crypto from "node:crypto";

/**
 * Per-task, per-repo, per-tool HMAC-signed capability tokens with expiration and revocation.
 *
 * Prevents cross-repo side channels (an agent in repo-a cannot call MCP tools for repo-b)
 * and ensures tokens are immediately invalidated when a Minister exits or is reaped.
 */
export class ScopedTokenAuthority {
  constructor(signingKey = crypto.randomBytes(32).toString("hex")) {
    this.signingKey = signingKey;
    this.revokedJtis = new Set();
    this.revokedTasks = new Set();
  }

  issue({ taskId, repo, allowedTools = ["varlock_schema_inspect"], ttlSeconds = 3600 }) {
    if (!taskId || !repo) {
      throw new Error("Both taskId and repo are required to issue a scoped MCP token.");
    }
    const payload = {
      jti: crypto.randomBytes(8).toString("hex"),
      taskId,
      repo,
      allowedTools,
      exp: Math.floor(Date.now() / 1000) + ttlSeconds,
    };
    const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
    const sig = crypto.createHmac("sha256", this.signingKey).update(encoded).digest("base64url");
    return { token: `${encoded}.${sig}`, claims: payload };
  }

  verify(token) {
    if (!token || typeof token !== "string" || !token.includes(".")) {
      throw new Error("Invalid token format.");
    }
    const [encoded, sig] = token.split(".");
    const expectedSig = crypto
      .createHmac("sha256", this.signingKey)
      .update(encoded)
      .digest("base64url");

    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      throw new Error("Invalid token signature.");
    }

    const claims = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (claims.exp < Math.floor(Date.now() / 1000)) {
      throw new Error("Token expired.");
    }
    if (this.revokedJtis.has(claims.jti) || this.revokedTasks.has(claims.taskId)) {
      throw new Error("Token revoked.");
    }
    return claims;
  }

  assertAuthorized(claims, { tool, repo }) {
    if (!Array.isArray(claims.allowedTools) || !claims.allowedTools.includes(tool)) {
      throw new Error(`Denied: tool "${tool}" is not allowed for task "${claims.taskId}".`);
    }
    if (repo && claims.repo !== repo) {
      throw new Error(
        `Denied: token for task "${claims.taskId}" is scoped to repo "${claims.repo}", not "${repo}".`
      );
    }
  }

  revokeTask(taskId) {
    this.revokedTasks.add(taskId);
  }

  revokeJti(jti) {
    this.revokedJtis.add(jti);
  }
}

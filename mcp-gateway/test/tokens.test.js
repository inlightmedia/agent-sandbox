import assert from "node:assert/strict";
import test from "node:test";
import { ScopedTokenAuthority } from "../src/tokens.js";

test("ScopedTokenAuthority enforces repo, tool, and task revocation", () => {
  const auth = new ScopedTokenAuthority("test-host-signing-key");
  const { token, claims } = auth.issue({
    taskId: "task-001",
    repo: "payments-api",
    allowedTools: ["varlock_schema_inspect"],
    ttlSeconds: 60,
  });

  const verified = auth.verify(token);
  assert.equal(verified.taskId, "task-001");
  assert.equal(verified.repo, "payments-api");

  // Authorized repo + tool succeeds
  assert.doesNotThrow(() =>
    auth.assertAuthorized(verified, { tool: "varlock_schema_inspect", repo: "payments-api" })
  );

  // Cross-repo access MUST fail
  assert.throws(
    () => auth.assertAuthorized(verified, { tool: "varlock_schema_inspect", repo: "other-repo" }),
    /scoped to repo "payments-api"/
  );

  // Unauthorized tool MUST fail
  assert.throws(
    () => auth.assertAuthorized(verified, { tool: "varlock_secret_scan", repo: "payments-api" }),
    /not allowed/
  );

  // After task exits / is reaped, revocation MUST invalidate the token immediately
  auth.revokeTask(claims.taskId);
  assert.throws(() => auth.verify(token), /revoked/i);
});

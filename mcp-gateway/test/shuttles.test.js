import assert from "node:assert/strict";
import test from "node:test";
import { DecisionsRiskClassifier } from "../src/shuttles/classifier.js";
import { mapMcpToolsSurface, mapOpenApiSurface } from "../src/shuttles/mapper.js";
import { evaluateLandscapePolicy } from "../src/shuttles/policy-engine.js";
import { checkStructuralFloor } from "../src/shuttles/structural-floor.js";

test("Layer 1 Structural Floor blocks shell passthrough, wildcard origins, $HOME paths, and credential commands", () => {
  const badShell = checkStructuralFloor({
    name: "bad:exec",
    primitive: "shell_exec",
    command: "rm -rf /",
  });
  assert.equal(badShell.allowed, false);

  const badWildcard = checkStructuralFloor({
    name: "bad:http",
    primitive: "http_get",
    allowedOrigin: "https://*.example.com",
    pathTemplate: "/items",
  });
  assert.equal(badWildcard.allowed, false);

  const badSecretCmd = checkStructuralFloor({
    name: "bad:gh_token",
    primitive: "cli_fixed_subcommand",
    fixedCommand: ["gh", "auth", "token"],
  });
  assert.equal(badSecretCmd.allowed, false);

  const badHomePath = checkStructuralFloor({
    name: "bad:home",
    primitive: "cli_fixed_subcommand",
    fixedCommand: ["cat", "~/.ssh/id_ed25519"],
  });
  assert.equal(badHomePath.allowed, false);

  const good = checkStructuralFloor({
    name: "linear:get_issue",
    primitive: "http_get",
    allowedOrigin: "https://api.linear.app",
    pathTemplate: "/issues/{id}",
    params: { id: "^[A-Z]+-[0-9]+$" },
    redactOutput: true,
  });
  assert.equal(good.allowed, true);
});

test("Layer 2 Decisions API classifier scores 3 axes and flags low-confidence edge cases for lazy explanation", async () => {
  const classifier = new DecisionsRiskClassifier({
    confidenceThreshold: 0.75,
    classifyFn: async (desc) => {
      if (desc.name.includes("list_issues")) {
        return {
          labels: { action: "read_only", data: "internal_code", scope: "single_resource" },
          confidence: { action: 0.96, data: 0.92, scope: 0.94 },
        };
      }
      if (desc.name.includes("vague_run")) {
        return {
          labels: { action: "read_only", data: "internal_code", scope: "single_resource" },
          confidence: { action: 0.61, data: 0.88, scope: 0.9 },
        };
      }
      return {
        labels: { action: "mutating_write", data: "pii_or_billing", scope: "single_resource" },
        confidence: { action: 0.93, data: 0.91, scope: 0.95 },
      };
    },
  });

  const low = await classifier.classify({ name: "linear:list_issues" });
  assert.equal(low.severity, "LOW");
  assert.equal(low.needsLazyExplain, false);
  assert.equal(low.defaultEnabled, true);
  assert.deepEqual(low.tags, ["read_only", "internal_code", "single_resource"]);

  const ambiguous = await classifier.classify({ name: "custom:vague_run" });
  assert.equal(ambiguous.needsLazyExplain, true);
  assert.equal(ambiguous.defaultEnabled, false, "Low-confidence items must not auto-enable");
  assert.equal(ambiguous.approvalMode, "confirm");

  const high = await classifier.classify({ name: "stripe:create_refund" });
  assert.equal(high.severity, "HIGH");
  assert.equal(high.defaultEnabled, false);
});

test("Surface-Area Mapper + Two-Tier Policy Engine enforces Remote Org hardDeny over Local Policy", async () => {
  const sampleOpenApi = {
    openapi: "3.0.0",
    servers: [{ url: "https://api.stripe.com" }],
    paths: {
      "/v1/customers/{id}": {
        get: { operationId: "get_customer", summary: "Read customer metadata" },
        delete: { operationId: "delete_customer", summary: "Permanently delete customer" },
      },
      "/v1/refunds": {
        post: { operationId: "create_refund", summary: "Issue refund" },
      },
    },
  };

  const classifier = new DecisionsRiskClassifier({
    classifyFn: async (desc) => {
      if (desc.method === "GET") {
        return {
          labels: { action: "read_only", data: "public_or_metadata", scope: "single_resource" },
          confidence: { action: 0.95, data: 0.92, scope: 0.95 },
        };
      }
      if (desc.method === "DELETE") {
        return {
          labels: { action: "destructive_delete", data: "pii_or_billing", scope: "single_resource" },
          confidence: { action: 0.99, data: 0.95, scope: 0.95 },
        };
      }
      return {
        labels: { action: "mutating_write", data: "pii_or_billing", scope: "single_resource" },
        confidence: { action: 0.94, data: 0.93, scope: 0.94 },
      };
    },
  });

  const landscape = await mapOpenApiSurface(sampleOpenApi, { resourceName: "stripe", classifier });
  assert.equal(landscape.totalOperations, 3);

  const orgPolicy = {
    org: "acme-corp",
    hardDeny: ["stripe:delete_*", "stripe:create_refund"],
    forceConfirm: ["stripe:get_customer"],
  };

  // Even if local developer tries to enable org-blacklisted `stripe:create_refund`, org MUST win!
  const localPolicy = {
    enabled: ["stripe:create_refund", "stripe:get_customer"],
  };

  const effective = evaluateLandscapePolicy(landscape, { orgPolicy, localPolicy });

  const getCust = effective.find((e) => e.id === "stripe:get_customer");
  assert.equal(getCust.effectiveEnabled, true);
  assert.equal(getCust.approvalMode, "confirm", "Org forceConfirm must override auto");

  const refund = effective.find((e) => e.id === "stripe:create_refund");
  assert.equal(refund.effectiveEnabled, false, "Org hardDeny MUST NOT be overridable locally");
  assert.equal(refund.decidedBy, "remote-org-policy");

  const delCust = effective.find((e) => e.id === "stripe:delete_customer");
  assert.equal(delCust.effectiveEnabled, false, "Structural floor blocks http_delete primitive");
  assert.equal(delCust.decidedBy, "structural-floor");

  // Also verify upstream MCP tools/list surface mapping
  const mcpLandscape = await mapMcpToolsSurface(
    [{ name: "list_issues", description: "List open issues" }],
    { resourceName: "github", classifier }
  );
  assert.equal(mcpLandscape.totalOperations, 1);
  assert.equal(mcpLandscape.items[0].id, "github:list_issues");
});

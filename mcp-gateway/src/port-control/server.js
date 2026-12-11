#!/usr/bin/env node
/**
 * Port Control — Standalone Policy & Surface-Area Console for The Courier.
 *
 * Runs strictly on the developer's HOST (default http://127.0.0.1:7338),
 * completely segregated from Regent and all untrusted guest agents.
 * Allows the Monarch (or an org security team) to map OpenAPI / MCP surfaces,
 * inspect 3-axis Decisions API risk chips, enforce Remote Org Policy > Local Policy,
 * and export declarative policies for `mcp-gateway`.
 */

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DecisionsRiskClassifier } from "../shuttles/classifier.js";
import { mapMcpToolsSurface, mapOpenApiSurface } from "../shuttles/mapper.js";
import { evaluateLandscapePolicy } from "../shuttles/policy-engine.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INDEX_HTML_PATH = path.join(__dirname, "index.html");

const SAMPLE_ORG_POLICY = {
  org: "acme-engineering",
  hardDeny: ["stripe:delete_*", "github:repo_delete", "github:auth_token"],
  forceConfirm: ["stripe:create_refund", "github:create_draft_pr"],
  monitor: ["stripe:list_charges", "github:pr_checks"],
};

const SAMPLE_RESOURCES = {
  stripe: {
    kind: "openapi",
    resourceName: "stripe",
    spec: {
      openapi: "3.0.0",
      servers: [{ url: "https://api.stripe.com" }],
      paths: {
        "/v1/customers/{id}": {
          get: { operationId: "get_customer", summary: "Read customer metadata" },
          delete: { operationId: "delete_customer", summary: "Permanently delete customer" },
        },
        "/v1/charges": {
          get: { operationId: "list_charges", summary: "List recent billing charges" },
        },
        "/v1/refunds": {
          post: { operationId: "create_refund", summary: "Issue a customer refund" },
        },
        "/v1/jobs/run": {
          post: { operationId: "vague_run_job", summary: "Execute custom background job" },
        },
      },
    },
  },
  github: {
    kind: "mcp",
    resourceName: "github",
    spec: [
      { name: "issue_list", description: "List open issues in an allowlisted repository" },
      { name: "pr_view", description: "Read pull request diff and metadata" },
      { name: "pr_checks", description: "Inspect CI check rollup status" },
      { name: "create_draft_pr", description: "Open a new draft pull request" },
      { name: "repo_delete", description: "Permanently delete a GitHub repository" },
      { name: "auth_token", description: "Print active GitHub authentication token" },
    ],
  },
};

// Local classifier adapter simulating a Multi-Label Decisions API when DECISIONS_API_URL is unset
const defaultClassifier = new DecisionsRiskClassifier({
  confidenceThreshold: 0.75,
  classifyFn: async (desc) => {
    const id = desc.name.toLowerCase();
    if (id.includes("auth_token")) {
      return {
        labels: { action: "read_only", data: "secrets_or_credentials", scope: "multi_resource" },
        confidence: { action: 0.99, data: 0.99, scope: 0.97 },
        source: "decisions-api-sim",
      };
    }
    if (id.includes("delete")) {
      return {
        labels: { action: "destructive_delete", data: "pii_or_billing", scope: "single_resource" },
        confidence: { action: 0.99, data: 0.95, scope: 0.96 },
        source: "decisions-api-sim",
      };
    }
    if (id.includes("vague_run")) {
      return {
        labels: { action: "mutating_write", data: "internal_code", scope: "single_resource" },
        confidence: { action: 0.62, data: 0.71, scope: 0.68 },
        source: "decisions-api-sim",
      };
    }
    if (id.includes("refund")) {
      return {
        labels: { action: "mutating_write", data: "pii_or_billing", scope: "single_resource" },
        confidence: { action: 0.96, data: 0.95, scope: 0.94 },
        source: "decisions-api-sim",
      };
    }
    if (id.includes("draft_pr")) {
      return {
        labels: { action: "reversible_write", data: "internal_code", scope: "single_resource" },
        confidence: { action: 0.95, data: 0.94, scope: 0.95 },
        source: "decisions-api-sim",
      };
    }
    if (id.includes("charges")) {
      return {
        labels: { action: "read_only", data: "pii_or_billing", scope: "multi_resource" },
        confidence: { action: 0.93, data: 0.91, scope: 0.9 },
        source: "decisions-api-sim",
      };
    }
    return {
      labels: { action: "read_only", data: "internal_code", scope: "single_resource" },
      confidence: { action: 0.97, data: 0.94, scope: 0.95 },
      source: "decisions-api-sim",
    };
  },
});

function readJson(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
  });
}

function sendJson(res, status, payload) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

export function startPortControl({ port = 7338, host = "127.0.0.1" } = {}) {
  let orgPolicyEnabled = true;
  const localPolicy = { enabled: [], disabled: [] };
  const telemetry = [
    {
      timestamp: new Date(Date.now() - 180_000).toISOString(),
      repo: "payments-api",
      shuttle: "stripe:list_charges",
      posture: "MONITOR",
      severity: "MEDIUM",
      outcome: "ALLOWED (high_scrutiny logged)",
    },
    {
      timestamp: new Date(Date.now() - 90_000).toISOString(),
      repo: "payments-api",
      shuttle: "github:auth_token",
      posture: "HARD_DENY",
      severity: "CRITICAL",
      outcome: "BLOCKED (org policy)",
    },
    {
      timestamp: new Date(Date.now() - 35_000).toISOString(),
      repo: "infra-cli",
      shuttle: "github:pr_checks",
      posture: "MONITOR",
      severity: "LOW",
      outcome: "ALLOWED (high_scrutiny logged)",
    },
  ];

  async function computeAllResources() {
    const orgPolicy = orgPolicyEnabled ? SAMPLE_ORG_POLICY : null;
    const out = {};
    for (const [key, r] of Object.entries(SAMPLE_RESOURCES)) {
      const landscape =
        r.kind === "openapi"
          ? await mapOpenApiSurface(r.spec, { resourceName: r.resourceName, classifier: defaultClassifier })
          : await mapMcpToolsSurface(r.spec, { resourceName: r.resourceName, classifier: defaultClassifier });

      const effective = evaluateLandscapePolicy(landscape, { orgPolicy, localPolicy }).map((op) => ({
        ...op,
        monitored: Boolean(orgPolicy?.monitor?.includes(op.id)),
      }));
      out[key] = {
        resource: r.resourceName,
        kind: r.kind,
        operations: effective,
      };
    }
    return out;
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", `http://${host}:${port}`);
      if (req.method === "GET" && url.pathname === "/") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(fs.readFileSync(INDEX_HTML_PATH, "utf8"));
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/state") {
        const resources = await computeAllResources();
        sendJson(res, 200, {
          orgPolicyEnabled,
          orgPolicy: SAMPLE_ORG_POLICY,
          localPolicy,
          resources,
          telemetry,
        });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/org-policy/toggle") {
        orgPolicyEnabled = !orgPolicyEnabled;
        sendJson(res, 200, { orgPolicyEnabled });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/local-policy/toggle") {
        const body = await readJson(req);
        const { id, enable } = body;
        localPolicy.enabled = localPolicy.enabled.filter((x) => x !== id);
        localPolicy.disabled = localPolicy.disabled.filter((x) => x !== id);
        if (enable) localPolicy.enabled.push(id);
        else localPolicy.disabled.push(id);
        sendJson(res, 200, { localPolicy });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/map-custom") {
        const body = await readJson(req);
        const name = (body.resourceName || "custom").toLowerCase().replace(/[^a-z0-9_-]/g, "");
        const parsed = typeof body.spec === "string" ? JSON.parse(body.spec) : body.spec;
        const kind = parsed.openapi || parsed.paths ? "openapi" : "mcp";
        SAMPLE_RESOURCES[name] = {
          kind,
          resourceName: name,
          spec: kind === "openapi" ? parsed : Array.isArray(parsed) ? parsed : parsed.tools || [],
        };
        sendJson(res, 201, { resource: name, kind });
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      sendJson(res, 400, { error: err.message });
    }
  });

  return new Promise((resolve) => {
    server.listen(port, host, () => {
      console.log(`[port-control] Listening on http://${host}:${port} (Trusted Path — host only)`);
      resolve(server);
    });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const portArgIdx = process.argv.indexOf("--port");
  const port = portArgIdx > -1 ? Number(process.argv[portArgIdx + 1]) : 7338;
  startPortControl({ port });
}

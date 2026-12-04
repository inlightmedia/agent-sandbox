#!/usr/bin/env node
/**
 * Host-side MCP Capability Gateway
 *
 * Runs OUTSIDE the devvm/nono sandbox (on the developer's host machine).
 * Acts as the single capability broker between untrusted agents inside the VM
 * and any external-world CLI, credential, or third-party API on the host.
 *
 * Modules are governed by config/mcp-policy.json (default-deny):
 *   - varlock:       scoped schema inspection, validation, and leak scanning
 *   - github:        allowlisted, narrow `gh` actions (opt-in, never raw passthrough)
 *   - serviceHealth: example privileged HTTP check (opt-in)
 *
 * Transports:
 *   - HTTP (Streamable HTTP on 127.0.0.1:<port>/mcp) for agents inside devvm
 *     (protected by a required per-session bearer token: MCP_GATEWAY_TOKEN).
 *   - stdio (--stdio) for local testing or direct host MCP clients.
 */

import crypto from "node:crypto";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createAuditLogger, loadPolicy } from "./policy.js";
import { ScopedTokenAuthority } from "./tokens.js";
import { registerGithubTools } from "./tools/github.js";
import { registerPrivilegedExampleTools } from "./tools/privileged-example.js";
import { registerVarlockTools } from "./tools/varlock.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultPolicyPath = path.resolve(__dirname, "../../config/mcp-policy.json");

const workspaceDir = process.env.AGENT_WORKSPACE || path.join(os.homedir(), "agent-workspace");
const policyPath = process.env.MCP_POLICY_PATH || defaultPolicyPath;
const host = process.env.MCP_GATEWAY_HOST || "127.0.0.1";
const port = Number(process.env.MCP_GATEWAY_PORT || 7337);
const useStdio = process.argv.includes("--stdio");

const policy = loadPolicy(policyPath);
const audit = createAuditLogger(policy);
const tokenAuthority = new ScopedTokenAuthority(process.env.MCP_SIGNING_KEY);

function buildServer(tokenClaims = null) {
  const server = new McpServer({
    name: "sandbox-mcp-gateway",
    version: "0.3.0",
  });

  const authorize = (tool, repo) => {
    if (tokenClaims) {
      tokenAuthority.assertAuthorized(tokenClaims, { tool, repo });
    }
  };

  if (policy.modules.varlock.enabled) {
    registerVarlockTools(server, { workspaceDir, audit, authorize });
  }
  if (policy.modules.github.enabled) {
    registerGithubTools(server, { githubPolicy: policy.modules.github, audit, authorize });
  }
  if (policy.modules.serviceHealth.enabled) {
    registerPrivilegedExampleTools(server, { audit, authorize });
  }

  return server;
}

function enabledModuleNames() {
  return Object.entries(policy.modules)
    .filter(([, cfg]) => cfg.enabled)
    .map(([name]) => name);
}

async function startStdio() {
  const server = buildServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(
    `[mcp-gateway] Running on stdio (workspace=${workspaceDir}, modules=${enabledModuleNames().join(",")})`
  );
}

async function startHttp() {
  const adminToken = process.env.MCP_ADMIN_TOKEN || crypto.randomBytes(24).toString("hex");
  const expectedAdminAuth = `Bearer ${adminToken}`;

  function isAdmin(req) {
    const authHeader = req.headers.authorization || "";
    const a = Buffer.from(authHeader);
    const b = Buffer.from(expectedAdminAuth);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  function readJson(req) {
    return new Promise((resolve, reject) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        try {
          resolve(raw ? JSON.parse(raw) : {});
        } catch {
          reject(new Error("Invalid JSON"));
        }
      });
    });
  }

  const httpServer = http.createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, modules: enabledModuleNames() }));
      return;
    }

    // Host-only admin endpoints for issuing & revoking per-task/per-repo scoped tokens
    if (req.method === "POST" && req.url === "/admin/tokens") {
      if (!isAdmin(req)) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Admin unauthorized" }));
        return;
      }
      try {
        const body = await readJson(req);
        const issued = tokenAuthority.issue(body);
        audit({ event: "token_issued", taskId: issued.claims.taskId, repo: issued.claims.repo, allowedTools: issued.claims.allowedTools });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(issued));
      } catch (err) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    if (req.method === "POST" && req.url === "/admin/revoke") {
      if (!isAdmin(req)) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Admin unauthorized" }));
        return;
      }
      const body = await readJson(req);
      if (body.taskId) tokenAuthority.revokeTask(body.taskId);
      if (body.jti) tokenAuthority.revokeJti(body.jti);
      audit({ event: "token_revoked", taskId: body.taskId || null, jti: body.jti || null });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ revoked: true }));
      return;
    }

    if (req.url !== "/mcp") {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Not found" }));
      return;
    }

    const authHeader = req.headers.authorization || "";
    const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
    let claims;
    try {
      claims = tokenAuthority.verify(bearer);
    } catch (err) {
      audit({ event: "unauthorized_request", reason: err.message, remoteAddress: req.socket.remoteAddress });
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: err.message }));
      return;
    }

    const server = buildServer(claims);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });

    res.on("close", () => {
      transport.close();
      server.close();
    });

    await server.connect(transport);
    await transport.handleRequest(req, res);
  });

  httpServer.listen(port, host, () => {
    console.log(`[mcp-gateway] Listening on http://${host}:${port}/mcp`);
    console.log(`[mcp-gateway] Workspace: ${workspaceDir}`);
    console.log(`[mcp-gateway] Policy:    ${policyPath}`);
    console.log(`[mcp-gateway] Modules:   ${enabledModuleNames().join(", ") || "(none)"}`);
    if (!process.env.MCP_ADMIN_TOKEN) {
      console.log(`[mcp-gateway] Ephemeral admin token (for /admin/tokens & /admin/revoke): ${adminToken}`);
    }
  });
}

if (useStdio) {
  startStdio().catch((err) => {
    console.error(err);
    process.exit(1);
  });
} else {
  startHttp().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

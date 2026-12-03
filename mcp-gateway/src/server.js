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

function buildServer() {
  const server = new McpServer({
    name: "sandbox-mcp-gateway",
    version: "0.2.0",
  });

  if (policy.modules.varlock.enabled) {
    registerVarlockTools(server, { workspaceDir, audit });
  }
  if (policy.modules.github.enabled) {
    registerGithubTools(server, { githubPolicy: policy.modules.github, audit });
  }
  if (policy.modules.serviceHealth.enabled) {
    registerPrivilegedExampleTools(server, { audit });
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
  const token = process.env.MCP_GATEWAY_TOKEN || crypto.randomBytes(24).toString("hex");
  const expectedAuth = `Bearer ${token}`;

  const httpServer = http.createServer(async (req, res) => {
    if (req.url !== "/mcp") {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Not found" }));
      return;
    }

    const authHeader = req.headers.authorization || "";
    const a = Buffer.from(authHeader);
    const b = Buffer.from(expectedAuth);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      audit({ event: "unauthorized_request", remoteAddress: req.socket.remoteAddress });
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }

    const server = buildServer();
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
    if (!process.env.MCP_GATEWAY_TOKEN) {
      console.log(`[mcp-gateway] Ephemeral session token: ${token}`);
      console.log(`[mcp-gateway] Pass this token in your sandboxed MCP client Authorization header.`);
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

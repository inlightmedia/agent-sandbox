import { z } from "zod";
import { redactOutput } from "../security.js";

/**
 * Example template for exposing a host-side privileged action to sandboxed agents.
 *
 * Pattern:
 *   1. Real credentials stay ONLY on the host (injected into this MCP server process
 *      via `varlock run -- node src/server.js`, backed by 1Password / host vault).
 *   2. The agent inside the VM can ONLY call the predefined function below with
 *      strictly validated arguments (allowlisted endpoints/actions).
 *   3. The host executes the request, redacts any sensitive tokens, and returns
 *      only the minimal safe summary to the agent.
 */
export function registerPrivilegedExampleTools(server, { audit = () => {} } = {}) {
  const ALLOWED_HEALTH_URLS = {
    staging: process.env.STAGING_HEALTH_URL || "",
  };

  server.tool(
    "service_health_check",
    "Check the health status of an allowlisted environment (e.g. staging) using host-side credentials. Credentials are never exposed to the agent.",
    {
      environment: z.enum(["staging"]).describe("Allowlisted target environment"),
    },
    async ({ environment }) => {
      audit({ tool: "service_health_check", environment });
      const targetUrl = ALLOWED_HEALTH_URLS[environment];
      const apiToken = process.env.STAGING_HEALTH_TOKEN || "";

      if (!targetUrl) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  environment,
                  configured: false,
                  message:
                    "STAGING_HEALTH_URL is not configured on the host MCP gateway. Set it via Varlock on the host to enable this tool.",
                },
                null,
                2
              ),
            },
          ],
        };
      }

      const headers = apiToken ? { Authorization: `Bearer ${apiToken}` } : {};
      const res = await fetch(targetUrl, { method: "GET", headers });
      const body = redactOutput(await res.text(), [apiToken]);

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                environment,
                status: res.status,
                ok: res.ok,
                bodyPreview: body.slice(0, 500),
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );
}

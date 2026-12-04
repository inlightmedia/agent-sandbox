import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { parseEnvSchemaSafe, redactOutput, resolveRepoDir } from "../security.js";

const execFileAsync = promisify(execFile);

/**
 * Registers tightly scoped Varlock capability tools on the host MCP server.
 *
 * Agents inside the VM do NOT have the `varlock` binary or vault credentials.
 * They can only invoke these predefined, read-only/redacted functions.
 */
export function registerVarlockTools(server, { workspaceDir, audit = () => {}, authorize = () => {} }) {
  // 1. Inspect .env.schema metadata (never returns secret values)
  server.tool(
    "varlock_schema_inspect",
    "Inspect a repository's .env.schema to see variable names, types, and required/sensitive flags. Never exposes secret values.",
    {
      repo: z.string().describe("Repository folder name inside the agent workspace"),
    },
    async ({ repo }) => {
      authorize("varlock_schema_inspect", repo);
      audit({ tool: "varlock_schema_inspect", repo });
      const repoDir = resolveRepoDir(workspaceDir, repo);
      const schemaPath = path.join(repoDir, ".env.schema");

      if (!fs.existsSync(schemaPath)) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({ repo, hasSchema: false, variables: [] }, null, 2),
            },
          ],
        };
      }

      const content = fs.readFileSync(schemaPath, "utf8");
      const variables = parseEnvSchemaSafe(content);

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ repo, hasSchema: true, variables }, null, 2),
          },
        ],
      };
    }
  );

  // 2. Run `varlock scan` on the host against a workspace repo and return redacted output
  server.tool(
    "varlock_secret_scan",
    "Scan a workspace repository for accidentally hardcoded secrets using host-side `varlock scan`.",
    {
      repo: z.string().describe("Repository folder name inside the agent workspace"),
    },
    async ({ repo }) => {
      authorize("varlock_secret_scan", repo);
      audit({ tool: "varlock_secret_scan", repo });
      const repoDir = resolveRepoDir(workspaceDir, repo);

      try {
        const { stdout, stderr } = await execFileAsync("varlock", ["scan"], {
          cwd: repoDir,
          timeout: 30_000,
          env: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
          },
        });
        const output = redactOutput(`${stdout}\n${stderr}`.trim());
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({ repo, status: "clean", output }, null, 2),
            },
          ],
        };
      } catch (err) {
        const output = redactOutput(`${err.stdout || ""}\n${err.stderr || err.message}`.trim());
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify({ repo, status: "findings_or_error", output }, null, 2),
            },
          ],
        };
      }
    }
  );

  // 3. Validate .env.schema in sandbox mode without printing any resolved values
  server.tool(
    "varlock_schema_validate",
    "Validate that a repository's .env.schema parses cleanly under APP_ENV=sandbox. Never returns resolved secret values.",
    {
      repo: z.string().describe("Repository folder name inside the agent workspace"),
    },
    async ({ repo }) => {
      authorize("varlock_schema_validate", repo);
      audit({ tool: "varlock_schema_validate", repo });
      const repoDir = resolveRepoDir(workspaceDir, repo);

      try {
        await execFileAsync("varlock", ["load"], {
          cwd: repoDir,
          timeout: 20_000,
          env: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
            APP_ENV: "sandbox",
          },
        });
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                { repo, valid: true, message: ".env.schema validated cleanly (values withheld)." },
                null,
                2
              ),
            },
          ],
        };
      } catch (err) {
        const output = redactOutput(`${err.stderr || err.message}`.trim());
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify({ repo, valid: false, error: output }, null, 2),
            },
          ],
        };
      }
    }
  );
}

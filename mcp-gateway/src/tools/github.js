import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import { assertAllowlisted } from "../policy.js";
import { redactOutput } from "../security.js";

const execFileAsync = promisify(execFile);

const REPO_SLUG_REGEX = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const BRANCH_REGEX = /^[A-Za-z0-9._/-]+$/;

/**
 * Safe host-side wrapper for the GitHub CLI (`gh`).
 *
 * Security rules demonstrated here:
 *   - NEVER expose a generic `run_gh(args)` passthrough (prevents `gh auth token`,
 *     `gh repo delete`, `gh secret set`, etc.).
 *   - Every tool executes a fixed subcommand via `execFile` (no shell).
 *   - Every call is checked against `policy.modules.github.allowedRepos`.
 *   - Write actions (like opening a draft PR) are disabled by default and opt-in.
 *   - All outputs are redacted and every invocation is written to the host audit log.
 */
export function registerGithubTools(server, { githubPolicy, audit }) {
  const allowedRepos = githubPolicy.allowedRepos || [];

  server.tool(
    "github_list_issues",
    "List open GitHub issues for an allowlisted owner/repo using host-side `gh` credentials.",
    {
      repo: z.string().regex(REPO_SLUG_REGEX, "Expected owner/repo format"),
      limit: z.number().int().min(1).max(30).default(10),
    },
    async ({ repo, limit }) => {
      assertAllowlisted(repo, allowedRepos, "GitHub repository");
      audit({ tool: "github_list_issues", repo, limit });

      const { stdout } = await execFileAsync(
        "gh",
        [
          "issue",
          "list",
          "--repo",
          repo,
          "--state",
          "open",
          "--limit",
          String(limit),
          "--json",
          "number,title,labels,url,updatedAt",
        ],
        { timeout: 20_000 }
      );

      return {
        content: [{ type: "text", text: redactOutput(stdout) }],
      };
    }
  );

  server.tool(
    "github_get_pr_checks",
    "Read CI check statuses for a specific pull request in an allowlisted owner/repo.",
    {
      repo: z.string().regex(REPO_SLUG_REGEX, "Expected owner/repo format"),
      prNumber: z.number().int().positive(),
    },
    async ({ repo, prNumber }) => {
      assertAllowlisted(repo, allowedRepos, "GitHub repository");
      audit({ tool: "github_get_pr_checks", repo, prNumber });

      const { stdout } = await execFileAsync(
        "gh",
        [
          "pr",
          "view",
          String(prNumber),
          "--repo",
          repo,
          "--json",
          "number,title,state,isDraft,statusCheckRollup",
        ],
        { timeout: 20_000 }
      );

      return {
        content: [{ type: "text", text: redactOutput(stdout) }],
      };
    }
  );

  if (githubPolicy.allowDraftPrCreate) {
    server.tool(
      "github_create_draft_pr",
      "Create a DRAFT pull request in an allowlisted owner/repo (never merges or modifies main).",
      {
        repo: z.string().regex(REPO_SLUG_REGEX, "Expected owner/repo format"),
        base: z.string().regex(BRANCH_REGEX),
        head: z.string().regex(BRANCH_REGEX),
        title: z.string().min(3).max(120),
        body: z.string().max(4000).default(""),
      },
      async ({ repo, base, head, title, body }) => {
        assertAllowlisted(repo, allowedRepos, "GitHub repository");
        if (head === base || head === "main" || head === "master") {
          throw new Error(`Denied: head branch "${head}" is not permitted for draft PR creation.`);
        }
        audit({ tool: "github_create_draft_pr", repo, base, head, title });

        const { stdout } = await execFileAsync(
          "gh",
          [
            "pr",
            "create",
            "--draft",
            "--repo",
            repo,
            "--base",
            base,
            "--head",
            head,
            "--title",
            title,
            "--body",
            body,
          ],
          { timeout: 20_000 }
        );

        return {
          content: [{ type: "text", text: redactOutput(stdout.trim()) }],
        };
      }
    );
  }
}

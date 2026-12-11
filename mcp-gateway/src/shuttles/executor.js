import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { redactOutput } from "../security.js";
import { checkStructuralFloor } from "./structural-floor.js";

const execFileAsync = promisify(execFile);

/**
 * Executes an approved declarative Shuttle manifest using ONLY audited built-in
 * host primitives, anchored regex parameter validation, host-only secret injection,
 * and mandatory output redaction.
 */
export async function executeDeclarativeShuttle(manifest, params = {}, { audit = () => {} } = {}) {
  const floor = checkStructuralFloor(manifest);
  if (!floor.allowed) {
    throw new Error(`Refused by Structural Floor: ${floor.violations.join(" ")}`);
  }

  // Validate all params against their anchored regexes
  const validated = {};
  for (const [key, pattern] of Object.entries(manifest.params || {})) {
    const val = String(params[key] ?? "");
    if (!new RegExp(pattern).test(val)) {
      throw new Error(`Invalid parameter "${key}": failed constraint ${pattern}`);
    }
    validated[key] = val;
  }

  audit({ event: "shuttle_exec", shuttle: manifest.name, primitive: manifest.primitive });

  if (manifest.primitive === "http_get" || manifest.primitive === "http_post") {
    let resolvedPath = manifest.pathTemplate;
    for (const [k, v] of Object.entries(validated)) {
      resolvedPath = resolvedPath.replaceAll(`{${k}}`, encodeURIComponent(v));
    }
    const targetUrl = new URL(resolvedPath, manifest.allowedOrigin);
    if (targetUrl.origin !== new URL(manifest.allowedOrigin).origin) {
      throw new Error("Blocked: resolved URL escaped allowedOrigin.");
    }

    const headers = { accept: "application/json" };
    const secretsToRedact = [];
    if (manifest.secretHeader?.header && manifest.secretHeader?.varlockKey) {
      const secretVal = process.env[manifest.secretHeader.varlockKey] || "";
      if (secretVal) {
        const prefix = manifest.secretHeader.prefix || "";
        headers[manifest.secretHeader.header] = `${prefix}${secretVal}`;
        secretsToRedact.push(secretVal);
      }
    }

    const res = await fetch(targetUrl, {
      method: manifest.primitive === "http_get" ? "GET" : "POST",
      headers,
      body: manifest.primitive === "http_post" && params.body ? JSON.stringify(params.body) : undefined,
    });
    const text = redactOutput(await res.text(), secretsToRedact);
    return { status: res.status, ok: res.ok, body: text };
  }

  if (manifest.primitive === "cli_fixed_subcommand") {
    const [bin, ...fixedArgs] = manifest.fixedCommand;
    const interpolatedArgs = fixedArgs.map((arg) => {
      let out = arg;
      for (const [k, v] of Object.entries(validated)) {
        out = out.replaceAll(`{${k}}`, v);
      }
      return out;
    });
    const { stdout } = await execFileAsync(bin, interpolatedArgs, { timeout: 20_000 });
    return { ok: true, body: redactOutput(stdout) };
  }

  throw new Error(`Unsupported primitive: ${manifest.primitive}`);
}

import { DecisionsRiskClassifier } from "./classifier.js";
import { checkStructuralFloor } from "./structural-floor.js";

function slugify(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
}

/**
 * Map an entire OpenAPI 3.x specification into a reviewable Capability Landscape.
 */
export async function mapOpenApiSurface(spec, { resourceName, classifier = new DecisionsRiskClassifier() }) {
  const serverUrl = spec.servers?.[0]?.url || "";
  let allowedOrigin = "";
  try {
    allowedOrigin = new URL(serverUrl).origin;
  } catch {
    allowedOrigin = serverUrl;
  }

  const items = [];
  const paths = spec.paths || {};

  for (const [pathTemplate, methodsObj] of Object.entries(paths)) {
    for (const [rawMethod, op] of Object.entries(methodsObj || {})) {
      const method = rawMethod.toUpperCase();
      if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method)) continue;

      const opId = op.operationId || `${method.toLowerCase()}_${slugify(pathTemplate)}`;
      const shuttleName = `${slugify(resourceName)}:${slugify(opId)}`;

      // Extract path params into anchored regex constraints
      const params = {};
      const paramMatches = [...pathTemplate.matchAll(/\{([^}]+)\}/g)];
      for (const m of paramMatches) {
        params[m[1]] = "^[A-Za-z0-9._-]{1,64}$";
      }

      const primitive =
        method === "GET" ? "http_get" : method === "POST" ? "http_post" : `http_${method.toLowerCase()}`;

      const manifest = {
        name: shuttleName,
        description: op.summary || op.description || `${method} ${pathTemplate}`,
        primitive,
        allowedOrigin,
        pathTemplate,
        params,
        redactOutput: true,
      };

      const structural = checkStructuralFloor(manifest);
      const classification = await classifier.classify({
        resource: resourceName,
        name: shuttleName,
        method,
        path: pathTemplate,
        summary: op.summary || "",
        description: op.description || "",
      });

      items.push({
        id: shuttleName,
        manifest,
        structural,
        classification,
        recommendedEnabled: structural.allowed && classification.defaultEnabled,
      });
    }
  }

  return {
    resource: resourceName,
    kind: "openapi",
    allowedOrigin,
    totalOperations: items.length,
    items,
  };
}

/**
 * Map an upstream MCP server's `tools/list` array into a reviewable Capability Landscape.
 */
export async function mapMcpToolsSurface(toolsList, { resourceName, classifier = new DecisionsRiskClassifier() }) {
  const items = [];

  for (const tool of toolsList || []) {
    const shuttleName = `${slugify(resourceName)}:${slugify(tool.name)}`;
    const manifest = {
      name: shuttleName,
      description: tool.description || tool.name,
      primitive: "cli_fixed_subcommand",
      fixedCommand: ["mcp-upstream", resourceName, tool.name],
      redactOutput: true,
    };

    const structural = checkStructuralFloor(manifest);
    const classification = await classifier.classify({
      resource: resourceName,
      name: shuttleName,
      description: tool.description || "",
      inputSchema: tool.inputSchema || {},
    });

    items.push({
      id: shuttleName,
      manifest,
      structural,
      classification,
      recommendedEnabled: structural.allowed && classification.defaultEnabled,
    });
  }

  return {
    resource: resourceName,
    kind: "mcp-upstream",
    totalOperations: items.length,
    items,
  };
}

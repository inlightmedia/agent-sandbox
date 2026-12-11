/**
 * Layer 2: Multi-Label Decisions API Semantic Risk Classifier.
 *
 * Uses a fast, cheap Decisions API (e.g. Google Gemini Decisions API or OpenAI
 * classifier endpoint) to classify each endpoint/tool across 3 orthogonal axes:
 *   - action: read_only | reversible_write | mutating_write | destructive_delete
 *   - data:   public_or_metadata | internal_code | pii_or_billing | secrets_or_credentials
 *   - scope:  single_resource | multi_resource | prod_infra
 *
 * Zero free-text generation is required: the 3 classified labels ARE the UI rationale.
 * If min(confidence) < confidenceThreshold (default 0.75), sets `needsLazyExplain: true`
 * so a thinking/fast LLM is invoked ONLY on ambiguous edge cases or on demand.
 */

export const RISK_AXES = {
  action: ["read_only", "reversible_write", "mutating_write", "destructive_delete"],
  data: ["public_or_metadata", "internal_code", "pii_or_billing", "secrets_or_credentials"],
  scope: ["single_resource", "multi_resource", "prod_infra"],
};

export function deriveSeverity({ action, data, scope }) {
  if (data === "secrets_or_credentials" || action === "destructive_delete") {
    return "CRITICAL";
  }
  if (
    scope === "prod_infra" ||
    (action === "mutating_write" && (data === "pii_or_billing" || scope === "multi_resource"))
  ) {
    return "HIGH";
  }
  if (action === "mutating_write" || action === "reversible_write" || data === "pii_or_billing") {
    return "MEDIUM";
  }
  return "LOW";
}

export function defaultPostureForSeverity(severity) {
  switch (severity) {
    case "LOW":
      return { defaultEnabled: true, approvalMode: "auto" };
    case "MEDIUM":
      return { defaultEnabled: false, approvalMode: "confirm" };
    case "HIGH":
      return { defaultEnabled: false, approvalMode: "confirm" };
    case "CRITICAL":
    default:
      return { defaultEnabled: false, approvalMode: "blocked" };
  }
}

/**
 * Pluggable Decisions API HTTP client.
 * Point `endpoint` at your configured Decisions API (Gemini Decisions API / OpenAI classifier)
 * or pass a custom `classifyFn` adapter (e.g. for local/offline tests).
 */
export class DecisionsRiskClassifier {
  constructor({ endpoint = null, apiKey = null, confidenceThreshold = 0.75, classifyFn = null } = {}) {
    this.endpoint = endpoint || process.env.DECISIONS_API_URL || null;
    this.apiKey = apiKey || process.env.DECISIONS_API_KEY || null;
    this.confidenceThreshold = confidenceThreshold;
    this.classifyFn = classifyFn;
  }

  async classify(descriptor) {
    let raw;

    if (this.classifyFn) {
      raw = await this.classifyFn(descriptor, RISK_AXES);
    } else if (this.endpoint) {
      const headers = { "content-type": "application/json" };
      if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`;

      const res = await fetch(this.endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify({
          input: descriptor,
          axes: RISK_AXES,
        }),
      });
      if (!res.ok) {
        throw new Error(`Decisions API returned HTTP ${res.status}`);
      }
      raw = await res.json();
    } else {
      // Unconfigured fallback: mark low-confidence so the developer/lazy-explainer reviews it
      raw = {
        labels: {
          action: descriptor.method === "GET" ? "read_only" : "mutating_write",
          data: "internal_code",
          scope: "single_resource",
        },
        confidence: { action: 0.55, data: 0.55, scope: 0.55 },
        source: "unconfigured-fallback",
      };
    }

    const labels = raw.labels;
    const confidence = raw.confidence || { action: 0, data: 0, scope: 0 };
    const minConfidence = Math.min(
      Number(confidence.action ?? 0),
      Number(confidence.data ?? 0),
      Number(confidence.scope ?? 0)
    );

    const severity = deriveSeverity(labels);
    const posture = defaultPostureForSeverity(severity);
    const needsLazyExplain = minConfidence < this.confidenceThreshold;

    return {
      severity,
      labels,
      tags: [labels.action, labels.data, labels.scope],
      confidence,
      minConfidence: Number(minConfidence.toFixed(2)),
      needsLazyExplain,
      defaultEnabled: needsLazyExplain ? false : posture.defaultEnabled,
      approvalMode: needsLazyExplain && posture.approvalMode === "auto" ? "confirm" : posture.approvalMode,
      source: raw.source || (this.endpoint ? "decisions-api" : "custom-adapter"),
    };
  }
}

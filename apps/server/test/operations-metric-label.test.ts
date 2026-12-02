import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { humanizeMetric } from "../src/operations/metric-label.js";

describe("humanizeMetric", () => {
  const cases: [string, string][] = [
    ["cost_billed", "Cost billed"],
    ["tls_days_to_expiry", "TLS days to expiry"],
    ["ci_failures", "CI failures"],
    ["ai_cost", "AI cost"],
    ["mrr", "MRR"],
    ["api_p95_latency", "API P95 latency"],
    ["p50_response", "P50 response"],
    ["responses_5xx", "Responses 5xx"],
    ["http_4xx_rate", "HTTP 4xx rate"],
    ["cpu_url_checks", "CPU URL checks"],
    ["visits", "Visits"],
    ["hosting_vm", "Hosting VM"],
    ["__cost__billed__", "Cost billed"],
    ["Net revenue", "Net revenue"],
    ["netRevenue", "netRevenue"],
    ["page-views", "page-views"],
    ["", ""],
    ["___", "___"],
  ];
  for (const [raw, expected] of cases) it(`turns "${raw}" into "${expected}"`, () => assert.equal(humanizeMetric(raw), expected));
});

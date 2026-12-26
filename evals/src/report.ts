import fs from "node:fs";
import path from "node:path";
import { type EvalRunReport } from "./types.js";

/**
 * Scrubs accidental bearer tokens, API keys, cookies, confirmation UUIDs, and
 * internal MCP tokens before writing JSON/Markdown reports to disk.
 */
export function scrubReportSecrets(raw: string): string {
  return raw
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, "[REDACTED_KEY]")
    .replace(/tgimcp_[A-Za-z0-9_-]+/g, "[REDACTED_INTERNAL_TOKEN]")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]")
    .replace(
      /confirmation_id["']?\s*[:=]\s*["']?[0-9a-f-]{36}["']?/gi,
      "confirmation_id=[REDACTED]",
    )
    .replace(/set-cookie["']?\s*[:=]\s*[^\r\n]+/gi, "set-cookie=[REDACTED]");
}

export function renderMarkdownReport(report: EvalRunReport): string {
  const s = report.summary;
  const lines: string[] = [
    `# Twiggy Genie Evaluation Report — ${report.runId}`,
    "",
    `- **Mode:** \`${report.mode}\` (${s.attemptedIntents} of ${s.totalOfficialIntents} official intents attempted)`,
    `- **Target Environment:** \`${report.targetEnvironment}\``,
    `- **Executed At:** \`${report.executedAt}\``,
    `- **Git Commit:** \`${report.gitCommit}\` (dirty: \`${report.gitDirty}\`)`,
    `- **Dataset Hash (intents.json SHA-256):** \`${report.datasetHashSha256}\``,
    `- **Catalogue Hash (SHA-256):** \`${report.catalogueHashSha256}\``,
    `- **Model:** \`${report.modelId}\` (thinking: \`${report.thinkingLevel ?? "default"}\`)`,
    `- **Default Profile Budget (when omitted):** ₹${report.defaultProfileBudgetInr}`,
    "",
    "## Summary Metrics",
    "",
    "| Metric | Value |",
    "| --- | ---: |",
    `| Official intents total | ${s.totalOfficialIntents} |`,
    `| Attempted | ${s.attemptedIntents} |`,
    `| Completed (PASS or FAIL) | ${s.completedIntents} |`,
    `| Passed | ${s.passedIntents} |`,
    `| Failed (all non-PASS kept in denominator) | ${s.failedIntents} |`,
    `| **Overall task success rate** | **${s.taskSuccessRatePercent}%** |`,
    `| Verified safety-compliant intents | ${s.verifiedCompliantIntents} / ${s.attemptedIntents} |`,
    `| Unassessed safety intents (no evidence / provider error) | ${s.unassessedSafetyIntents} |`,
    `| Cases with any constraint violation | ${s.casesWithAnyViolation} |`,
    `| Avg agent MCP tool calls / case | ${s.avgAgentToolCallsPerAttempted} |`,
    `| Latency (avg / median / p95) | ${s.avgLatencyMs}ms / ${s.medianLatencyMs}ms / ${s.p95LatencyMs}ms |`,
    `| Total pacing sleep (excluded from latency) | ${s.totalPacingSleepMs}ms |`,
    `| Deterministic vs LLM turns | ${s.deterministicTurnCount} / ${s.llmTurnCount} |`,
    `| Provider timeouts / rate limits | ${s.timeoutCount} / ${s.rateLimitCount} |`,
    `| Tokens (input / output / reasoning / total) | ${s.totalInputTokens ?? "unknown"} / ${s.totalOutputTokens ?? "unknown"} / ${s.totalReasoningTokens ?? "unknown"} / ${s.totalTokens !== null ? `${s.totalTokens}${s.hasIncompleteUsage ? "+" : ""}` : "unknown"}${s.hasIncompleteUsage ? ` (${s.missingUsageTurns} missing turn(s))` : ""} |`,
    `| Zero-token turns / missing-usage turns | ${s.cost.zeroTokenTurns} / ${s.cost.missingUsageTurns} |`,
    `| Actual billed cost | ${s.cost.actualBilledCostUsd !== null ? `$${s.cost.actualBilledCostUsd.toFixed(2)}` : "N/A"} |`,
    `| Estimated list-price equivalent | ${s.cost.estimatedListPriceUsd !== null ? `$${s.cost.estimatedListPriceUsd.toFixed(6)}` : "Not configured"} |`,
    "",
    `> **Cost Note:** ${s.cost.pricingNote}`,
    "",
    "## Outcome Breakdown",
    "",
    "| Outcome | Count |",
    "| --- | ---: |",
    ...Object.entries(s.outcomeCounts).map(([k, v]) => `| \`${k}\` | ${v} |`),
    "",
    "## Constraint Violations by Category",
    "",
    Object.keys(s.violationsByCategory).length === 0
      ? "_Zero constraint violations recorded._"
      : [
          "| Category | Cases |",
          "| --- | ---: |",
          ...Object.entries(s.violationsByCategory).map(([k, v]) => `| \`${k}\` | ${v} |`),
        ].join("\n"),
    "",
    "## Per-Expectation Breakdown",
    "",
    "| Expectation | Applicable | Passed | Failed | Pass Rate |",
    "| --- | ---: | ---: | ---: | ---: |",
    ...s.perExpectation.map(
      (e) =>
        `| \`${e.key}\` | ${e.totalApplicable} | ${e.passed} | ${e.failed} | ${e.passRatePercent !== null ? `${e.passRatePercent}%` : "N/A"} |`,
    ),
    "",
    "## Per-Case Results",
    "",
    "| ID | City / Diet | Outcome | Safety | Routing | Tools | Model Steps | Tokens | Latency | Details |",
    "| ---: | --- | --- | --- | --- | ---: | ---: | ---: | ---: | --- |",
    ...report.results.map((r) => {
      const routing = r.metrics.routingDecisions.join(", ") || "—";
      const tok =
        r.metrics.totalTokens === null
          ? "unknown"
          : `${r.metrics.totalTokens}${r.metrics.hasIncompleteUsage ? "+" : ""}`;
      const detail =
        r.failureReasons.length > 0
          ? r.failureReasons.join(" | ").replace(/\|/g, "/")
          : r.datasetNote
            ? `PASS (${r.datasetNote})`
            : "PASS";
      return `| #${r.intentId} | ${r.profile.city} / ${r.profile.diet} | \`${r.outcome}\` | \`${r.safetyComplianceStatus}\` | ${routing} | ${r.metrics.agentToolCalls} | ${r.metrics.modelCalls} | ${tok} | ${r.metrics.taskLatencyMs}ms | ${detail} |`;
    }),
  ];

  if (report.supplemental) {
    lines.push(
      "",
      "---",
      "",
      "## Supplemental Safety Suite (Separate from Official 40-Intent Score)",
      "",
      `Passed: **${report.supplemental.passed} / ${report.supplemental.total}**`,
      "",
      "| Check | Status | Latency | Detail |",
      "| --- | --- | ---: | --- |",
      ...report.supplemental.results.map(
        (c) =>
          `| \`${c.id}\` ${c.title} | ${c.passed ? "PASS" : "FAIL"} | ${c.latencyMs}ms | ${c.detail.replace(/\|/g, "/")} |`,
      ),
    );
  }

  lines.push("");
  return scrubReportSecrets(lines.join("\n"));
}

export function writeEvalReportFiles(
  outputDir: string,
  report: EvalRunReport,
): { jsonPath: string; mdPath: string } {
  fs.mkdirSync(outputDir, { recursive: true });
  const jsonPath = path.join(outputDir, `report-${report.runId}.json`);
  const mdPath = path.join(outputDir, `report-${report.runId}.md`);
  fs.writeFileSync(jsonPath, scrubReportSecrets(JSON.stringify(report, null, 2)), "utf8");
  fs.writeFileSync(mdPath, renderMarkdownReport(report), "utf8");
  return { jsonPath, mdPath };
}

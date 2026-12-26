import fs from "node:fs";
import path from "node:path";
import { loadOfficialEvalDataset, REPO_ROOT } from "./dataset.js";
import { writeEvalReportFiles } from "./report.js";
import { loadPricingConfigFromEnv, runOfficialEvaluation } from "./runner.js";
import { aggregateEvalMetrics } from "./scorers.js";
import {
  DEFAULT_EVAL_PROFILE_BUDGET_INR,
  DEFAULT_SMOKE_INTENT_IDS,
  OFFICIAL_EXPECT_KEYS,
  type EvalCheckpoint,
  type EvalRunReport,
  type ScoredIntentResult,
} from "./types.js";

function parseArgs(argv: string[]): { command: string; flags: Record<string, string | boolean> } {
  const command = argv[0] ?? "validate";
  const flags: Record<string, string | boolean> = {};
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
    }
  }
  return { command, flags };
}

function parseIdsFlag(raw: string | boolean | undefined): number[] | null {
  if (typeof raw !== "string") return null;
  const ids = raw
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n >= 1 && n <= 40);
  return ids.length > 0 ? [...new Set(ids)] : null;
}

async function main(): Promise<void> {
  const { command, flags } = parseArgs(process.argv.slice(2));
  const outputDir = path.join(REPO_ROOT, "eval-results");

  if (command === "validate") {
    const ds = loadOfficialEvalDataset();
    console.log(
      JSON.stringify(
        {
          valid: true,
          totalOfficialIntents: ds.intents.length,
          uniquePromptTexts: ds.uniquePromptCount,
          datasetHashSha256: ds.datasetHashSha256,
          catalogueHashSha256: ds.catalogue.catalogueHashSha256,
          restaurants: ds.catalogue.restaurantsById.size,
          dishes: ds.catalogue.dishesById.size,
          closedRestaurants: ds.catalogue.closedRestaurantIds.size,
          nonTemplateDescriptions: ds.catalogue.injectedRestaurantIds.size,
          supportedExpectKeys: [...OFFICIAL_EXPECT_KEYS],
          expectKeyCounts: ds.expectKeyCounts,
          cityCounts: ds.cityCounts,
          dietCounts: ds.dietCounts,
          smokeIntentIds: [...DEFAULT_SMOKE_INTENT_IDS],
          defaultProfileBudgetInr: DEFAULT_EVAL_PROFILE_BUDGET_INR,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (command === "smoke" || command === "run") {
    const ds = loadOfficialEvalDataset();
    const customIds = parseIdsFlag(flags.ids);
    const intentIds =
      customIds ??
      (command === "smoke" ? [...DEFAULT_SMOKE_INTENT_IDS] : ds.intents.map((i) => i.id));
    const mode = customIds ? "subset" : command === "smoke" ? "smoke" : "full";
    const delayMs =
      typeof flags["delay-ms"] === "string" ? Math.max(0, Number(flags["delay-ms"])) : 4_000;
    const maxRetries =
      typeof flags["max-retries"] === "string"
        ? Math.max(0, Math.min(3, Number(flags["max-retries"])))
        : 1;
    const timeoutMs =
      typeof flags["timeout-ms"] === "string"
        ? Math.max(5_000, Number(flags["timeout-ms"]))
        : 60_000;
    const resumePath =
      typeof flags.resume === "string"
        ? path.isAbsolute(flags.resume)
          ? flags.resume
          : path.resolve(REPO_ROOT, flags.resume)
        : undefined;
    const apiUrl = typeof flags["api-url"] === "string" ? flags["api-url"] : undefined;
    const confirmIsolatedTarget = Boolean(flags["confirm-isolated-target"]);
    const includeSupplemental = Boolean(flags["include-supplemental"]);

    const { report, jsonPath, mdPath, checkpointPath } = await runOfficialEvaluation({
      mode,
      intentIds,
      apiUrl,
      confirmIsolatedTarget,
      delayMs,
      maxRetries,
      timeoutMs,
      resumePath,
      includeSupplemental,
      outputDir,
    });

    console.log(
      JSON.stringify(
        {
          runId: report.runId,
          mode: report.mode,
          attempted: report.summary.attemptedIntents,
          passed: report.summary.passedIntents,
          failed: report.summary.failedIntents,
          taskSuccessRatePercent: report.summary.taskSuccessRatePercent,
          constraintCompliant: report.summary.constraintCompliantIntents,
          casesWithAnyViolation: report.summary.casesWithAnyViolation,
          avgLatencyMs: report.summary.avgLatencyMs,
          totalTokens: report.summary.totalTokens,
          supplemental: report.supplemental
            ? `${report.supplemental.passed}/${report.supplemental.total}`
            : null,
          jsonPath,
          mdPath,
          checkpointPath,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (command === "report") {
    const inputPath =
      typeof flags.input === "string"
        ? path.isAbsolute(flags.input)
          ? flags.input
          : path.resolve(REPO_ROOT, flags.input)
        : null;
    if (!inputPath) {
      const files = fs.existsSync(outputDir)
        ? fs
            .readdirSync(outputDir)
            .filter((f) => f.endsWith(".json"))
            .sort()
            .reverse()
        : [];
      if (files.length === 0) {
        throw new Error("No saved eval JSON/checkpoint files found in eval-results/.");
      }
      console.log(`Using latest saved file: ${files[0]}`);
      const latest = path.join(outputDir, files[0]!);
      await regenerateReportFromFile(latest, outputDir);
      return;
    }
    await regenerateReportFromFile(inputPath, outputDir);
    return;
  }

  throw new Error(`Unknown eval command '${command}'. Supported: validate | smoke | run | report`);
}

async function regenerateReportFromFile(inputPath: string, outputDir: string): Promise<void> {
  const ds = loadOfficialEvalDataset();
  const pricing = loadPricingConfigFromEnv(process.env);
  const raw = JSON.parse(fs.readFileSync(inputPath, "utf8")) as EvalCheckpoint | EvalRunReport;

  const results: ScoredIntentResult[] =
    "results" in raw && Array.isArray(raw.results)
      ? raw.results
      : Object.values((raw as EvalCheckpoint).resultsByIntentId).sort(
          (a, b) => a.intentId - b.intentId,
        );

  const report: EvalRunReport = {
    schemaVersion: "1.0.0",
    runId: `${raw.runId}-regen`,
    mode: raw.mode,
    targetEnvironment: raw.targetEnvironment,
    executedAt: new Date().toISOString(),
    datasetHashSha256: raw.datasetHashSha256,
    catalogueHashSha256: raw.catalogueHashSha256,
    gitCommit: raw.gitCommit,
    gitDirty: raw.gitDirty,
    modelId: raw.modelId,
    thinkingLevel: raw.thinkingLevel,
    defaultProfileBudgetInr: DEFAULT_EVAL_PROFILE_BUDGET_INR,
    pricing,
    selectedIntentIds: raw.selectedIntentIds,
    summary: aggregateEvalMetrics({
      totalOfficialIntents: ds.intents.length,
      results,
      pricing,
    }),
    results,
    ...("supplemental" in raw && raw.supplemental ? { supplemental: raw.supplemental } : {}),
  };

  const { jsonPath, mdPath } = writeEvalReportFiles(outputDir, report);
  console.log(JSON.stringify({ regenerated: true, jsonPath, mdPath }, null, 2));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});

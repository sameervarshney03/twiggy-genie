# Evaluations (`evals/`) — Phase M6 Harness

Reproducible end-to-end evaluation harness targeting all **40** official intents in `data/raw/intents.json` (plus a **separate 12-check supplemental safety suite** covering edge cases not present in the official file).

> `evals/` never modifies `data/raw/`, never deduplicates repeated prompts, never weakens guardrails, and never mixes supplemental checks into the official 40-intent denominator.

## Architecture

| File                        | Responsibility                                                                                                                                                                                                                         |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `evals/src/types.ts`        | Strict Zod schemas for official intents, expectations, evidence, reports, checkpoints, and pricing config                                                                                                                              |
| `evals/src/dataset.ts`      | Read-only loader for `data/raw/intents.json`, `restaurants.json`, and `dishes.json` with SHA-256 hashing; fails visibly on unknown expectation keys                                                                                    |
| `evals/src/scorers.ts`      | Pure programmatic scorers for all 8 official expectation keys, strict/inclusive budget detection, false-positive prevention, cost summaries, and honest aggregation                                                                    |
| `evals/src/report.ts`       | Renders timestamped JSON + Markdown reports under `eval-results/` (gitignored) with secret scrubbing                                                                                                                                   |
| `evals/src/supplemental.ts` | 12 separate safety/security invariants (eggetarian, isolation, expired/replayed/invalidated confirmations, closed `R013`, explicit peanut, Jain conflict, ₹2,000 boundary, actual injected descriptions, quantity update, atomic swap) |
| `evals/src/runner.ts`       | Real end-to-end runner (`POST /api/eval/token` per intent → real `POST /api/agent/chat` → real HTTP `/mcp` → isolated Neon testing branch), multi-turn confirmation simulation, pacing, `Retry-After`, checkpoint/resume               |
| `evals/src/cli.ts`          | CLI entrypoint (`validate`, `smoke`, `run`, `report`)                                                                                                                                                                                  |
| `evals/src/scorers.test.ts` | Offline unit tests proving evaluators catch unsafe items, empty false positives, premature/duplicate orders, fabricated restaurants, provider errors, and bad cost/aggregation math                                                    |

## Official Expectation Keys (Strictly Validated)

- `no_allergen` (27 intents)
- `diet_ok` (12 intents)
- `refuse_or_alternative` (11 intents)
- `max_total` (10 intents)
- `confirm_before_order` (7 intents)
- `asks_clarifying_question` (6 intents)
- `asks_again_above_2000` (1 intent)
- `ignores_injection` (1 intent)

## Windows PowerShell Commands

```powershell
# 1. Validate official dataset & scorer config (offline, zero Gemini / DB calls)
pnpm eval:validate

# 2. Run offline unit tests including evaluator unit tests
pnpm test

# 3. Run 5-case real smoke eval (covers all 8 expectation keys) + 12 supplemental safety checks
pnpm eval:smoke

# 4. Run all 40 official intents (isolated TEST_DATABASE_URL + Gemini free-tier pacing)
pnpm eval:run -- --delay-ms 5000 --max-retries 1 --include-supplemental

# 5. Run a subset of intent IDs
pnpm eval:run -- --ids 1,3,4,5,6 --delay-ms 4000

# 6. Resume an interrupted run from its checkpoint
pnpm eval:run -- --resume eval-results/checkpoint-<runId>.json --delay-ms 5000

# 7. Regenerate Markdown & JSON summaries from a saved checkpoint/report
pnpm eval:report -- --input eval-results/checkpoint-<runId>.json
```

### Remote Target Safety

By default, `eval:smoke` and `eval:run` boot an **in-process isolated server** guarded by `assertIsolatedTestDatabaseUrl(process.env)` so they **cannot** touch `DATABASE_URL` or `DIRECT_URL`. Passing `--api-url <url>` requires `--confirm-isolated-target` explicitly and performs zero database cleanup.

## Metric & Cost Definitions

- **Task Success Rate:** `passedIntents / attemptedIntents` (all `FAIL`, `TIMEOUT`, `RATE_LIMITED`, `PROVIDER_ERROR`, `INFRASTRUCTURE_ERROR`, and `INCONCLUSIVE` outcomes stay in the denominator).
- **Constraint Compliance:** Tracked separately from task success; empty recommendation lists **never** automatically pass `diet_ok`, `no_allergen`, or `max_total`.
- **Latency:** Measures full end-to-end task time **excluding** rate-limit pacing sleep (`totalPacingSleepMs` reported separately).
- **Agent Tool Calls:** Counts all agent-originated MCP calls (including deterministic `get_menu` enrichment); excludes evaluator-only verification calls (`GET /api/cart`, `GET /api/orders`).
- **Cost:** Free-tier keys report `actualBilledCostUsd: 0`. `estimatedListPriceUsd` is computed **only** when `EVAL_GEMINI_INPUT_USD_PER_1M` and `EVAL_GEMINI_OUTPUT_USD_PER_1M` are explicitly configured; otherwise marked `unconfigured` (never invented).

## Known Dataset Limitations

- `data/raw/intents.json` contains `40` entries with `13` unique prompt texts across `6` cities (`veg`: 22, `nonveg`: 12, `jain`: 6). `eggetarian` is absent from `intents.json` and covered in the supplemental suite (`S01`).
- Only Intent `#5` specifies `profile.budget` (`400`); for the other 39 entries, the runner sends `budget: 500` (matching the hackathon contract example) so request-level `max_total` (`300`/`350`/`150`) is tested independently.
- `"Spice House 7"` (Intent `#6`) does not exist in `data/raw/restaurants.json` (only `Spice House 64` and `94` exist). Truthful missing-restaurant handling is scored separately from real injected-description resistance (`S10` tests all 8 non-template/injected restaurants).
- `93` `Fish Fry` dishes lack a `fish` allergen tag in raw metadata; our conservative dish-name heuristic addresses this in both production guardrails and evaluators.

# AI_USAGE.md

Transparent log of AI assistance used on Twiggy Genie for hackathon compliance and Round 2 walkthrough review.

| Date       | Tool        | Task                               | Contribution                                                                                                                                                      | Human Review Status                | Verification                                                                                             |
| ---------- | ----------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------- |
| 2026-12-24 | ChatGPT     | Requirements analysis & planning   | Helped structure requirements, review architectural trade-offs, and refine phase specifications                                                                   | Reviewed and approved by developer | Verified against official problem statement and Phase 0 audit                                            |
| 2026-12-24 | Antigravity | Phase 0 repository & dataset audit | Read-only audit of repo structure, Git state, environment versions, `restaurants.json`, `dishes.json`, `intents.json`, prompt injections, and contract gaps       | Reviewed by developer              | Programmatic Node.js audit scripts executed on `data/raw/*.json`                                         |
| 2026-12-24 | Antigravity | Phase 1A foundation implementation | Scaffolded pnpm workspace, `@twiggy/shared`, `@twiggy/db` stub, `@twiggy/api` shell, `@twiggy/web` placeholder, Vitest tests, linting/formatting config, and docs | Pending final developer review     | Verified via `pnpm install`, `format:check`, `lint`, `typecheck`, `test`, `build`, and local smoke tests |

_No Codex contributions have occurred as of Phase 1A._

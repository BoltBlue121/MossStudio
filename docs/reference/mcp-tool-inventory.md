---
status: current
last-verified: 2026-12-23
code: apps/desktop/src/shared/capabilities/, apps/desktop/src/main/mcp/server.ts, apps/desktop/test/main/mcp/profiles.test.ts
---

# MCP Tool Inventory

Tool counts below come from the canonical MCP projection with all optional capability flags enabled. The `studio.ask` pack is excluded for every profile, matching the server. Prefixes are counted from canonical tool names; `other` includes tools whose prefix is outside the listed groups.

| Profile | Total | studio | library | models | system | remote | image | bot | other |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| compact | 81 | 44 | 4 | 10 | 14 | 6 | 0 | 3 | 0 |
| moss-standard | 71 | 37 | 4 | 10 | 14 | 6 | 0 | 0 | 0 |
| moss-layout | 78 | 44 | 4 | 10 | 14 | 6 | 0 | 0 | 0 |
| atomic | 106 | 49 | 4 | 10 | 14 | 6 | 1 | 3 | 19 |
| full | 106 | 49 | 4 | 10 | 14 | 6 | 1 | 3 | 19 |
| proposal-only | 42 | 9 | 3 | 5 | 12 | 4 | 0 | 1 | 8 |
| bot-only | 3 | 0 | 0 | 0 | 0 | 0 | 0 | 3 | 0 |

The profile test recomputes these counts from the registry. It checks unique canonical names, complete prefix accounting, broad count ranges and the exact three-tool `bot-only` contract.

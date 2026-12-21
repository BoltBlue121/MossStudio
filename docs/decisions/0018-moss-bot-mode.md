---
status: proposed
date: 2026-12-21
amends: ADR-0016
---

# ADR-0018: Moss Bot unified notebook mode powered by omp RPC

Moss Bot adds an opt-in conversation-first workspace (`/moss-bot`) integrated directly inside the Studio shell (`/studio`), powered by an isolated `omp --mode rpc` (protocol 2) runtime in Electron main. It amends ADR-0016 by adding `'moss-bot'` as a second, independently gated caller of `MainCapabilityDispatcher` while keeping 创作, 助手 and 协同 unchanged.

## Context and problem statement

The node board on 创作 (`/studio`) exposes cards, wires and parameter panels for fine-grained control, while its built-in 助手 (`apps/desktop/src/main/services/ai.ts`) is a four-round HTTP loop limited to 13 board actions. Some creators prefer an open-notebook workspace where one continuous partner stream sits beside the same infinite canvas, enriched with interactive sticky notes, a persistent top bookmark rail, tiered creative memory, progressive skills and background delegation, without duplicating the board or sacrificing ADR-0016's authorization boundaries.

## Decision drivers

- Zero impact when off: while `Settings.mossBotEnabled` is false, `/moss-bot` is hidden, no Moss Bot IPC calls fire, every `moss-bot:*` IPC channel returns `E_FEATURE_OFF`, and no `omp` process starts.
- Independent authorization from 外部 Agent: enabling Moss Bot must not open MCP, 协同 or external-agent IPC; disabling 外部 Agent must not clear Moss Bot approvals, and vice versa.
- Locked-down agent sandbox: `omp` must not bypass MossStudio path rules or approvals via native `bash`, `write`, `edit`, arbitrary file reads, host `~/.omp` configs or inherited environment variables.
- Single shared board without cross-layer occlusion: native cards and sticky notes share one world coordinate space and stacking context, with bidirectional non-overlapping placement so stickies and generated artwork never obscure each other.
- Isolated self-upgrade process: everyday operations (including passwordless remote host onboarding and allowlisted non-secret settings under mandatory single-use approvals) run in `th_main`; destructive Bot self-evolution mutations (memory rewrites/deletes, skill management, custom template deletion) run strictly inside an on-demand, isolated `th_maintenance` `omp` process.
- Flexible model binding and LAN isolation: reuse providers in 设置 › 语言模型 (defaulting to 助手和漫画 or picking a dedicated provider) without writing keys to disk, and emit sequence-numbered events (`streamId`, `seq`, channel `event:moss-bot`) excluded from the LAN relay.

## Considered options

1. Extend the built-in 助手 (`apps/desktop/src/main/services/ai.ts`) inside `/studio`.
2. Embed Moss Bot inside the 协同 (`agentHub`) sidebar and share `externalAgentsEnabled`.
3. Add an opt-in Bot mode hosted inside Studio with a shared board, top persistent bookmark rail, zero-modal Left Sidebar panels, right Bot chat cabin, independent `'moss-bot'` capability source, and isolated main-process `omp --mode rpc` runtime.

## Decision outcome

Chosen option: 3. Option 1 crowds the node board and changes the documented 助手; option 2 couples Moss Bot to external-agent permissions and a narrow multi-session sidebar.

### Architecture implemented on this branch

1. **Contracts, paths and authorization isolation.** Shared contracts (`apps/desktop/src/shared/mossBot.ts`), off-by-default settings fields (`mossBotEnabled`, `mossBotProviderId`, `mossBotOmpPath`), `moss-bot:*` / `event:moss-bot` channels, `<dataRoot>/moss-bot/` paths (`paths.ts`), LAN relay exclusion (`backend.ts`), independent `'moss-bot'` caller scoping (`MainCapabilityDispatcher`, `agentPaths.ts`, `gallery.ts`, `imageEdit.ts`, `builtinHandlers.ts`), fail-closed `approvalQueue.resolve` with explicit `allowedSources`, and per-scope `ApprovalDock` / `GlobalApprovalOverlay` isolation.
2. **Board, bookmark, template and state stores.** Serialized atomic persistence (`boardStore.ts`, `bookmarkStore.ts`, `templateStore.ts`, `stateStore.ts`), corrupt-file quarantine, cross-layer obstacle avoidance against native project canvases, and monotonic process-local event replay (`streamId`, `seq`).
3. **Tiered memory and progressive skill stores.** `memoryStore.ts` (L2 project-isolated summary/topics/lessons under `moss-bot/memory/projects/<projectId>/`, L3 global profile/topics, L4 hit-tracked lessons with stopword/boundary weighted recall, sentinel neutralization, Windows reserved-name validation, and cache-stable `<memory_sync>` turn deltas) and `skillStore.ts` (built-in MOSS/Bot playbooks, isolated custom Markdown skills, and provenance-tracked distilled draft skills).
4. **Strict `omp` RPC protocol 2 client and isolated model bridge.** `ompRpcClient.ts` (protocol 2 negotiation, bounded NDJSON framing, secret redaction, `cancelled: true` UI replies, live `set_thinking_level` / `get_session_stats` / `compact` telemetry commands, full process-tree termination) and `modelBridge.ts` (isolated probing, `cliLaunch` Windows shim support, fail-closed dedicated provider binding, credential-free per-signature `models.yml`, lockdown flags).
5. **Modular capability, ops and permission-mode bridge.** `capabilityBridge.ts` exposing enabled `MainCapabilityDispatcher` actions (`loadMode: 'essential'`), four main-process permission modes (`readonly`, `plan`, `confirm`, `auto`), hard split between `th_main`, `worker` and `th_maintenance` manifests, secret-safe SSH host onboarding, autonomous bare-SSH provisioning with approval-target host snapshots, and pure-SSH remote catalog bundle execution.
6. **Session lifecycle and IPC wiring.** `service.ts` (single-flight thread ownership, `turnBoardId` pinning, DeepSeek pre-tool dot-stub filter, serialized live thinking-level sync, bounded async workers, serialized `th_maintenance` lifecycle, structured `<attached_context>` injection for board/sticky/bookmark references, `before-quit` teardown) plus Zod schemas and `moss-bot:*` IPC handlers (`ipc.ts`).
7. **Unified Studio board and Bot UI.** Unified `<Board />` z-order extensions, `display: contents` `MossBotBoardLayer.tsx`, bidirectional `extraOccupied` placement helpers (`boardLayout.ts`, `runs.ts`, `canvases.ts`, `nodes.ts`), `StickyCard.tsx`, `MossBotChat.tsx`, `MossBotContextTray.tsx`, `MossBotTopBookmarks.tsx`, Left Sidebar panels (`MossBotHostPanel.tsx`, `MossBotModelPanel.tsx`, `MossBotMemoryPanel.tsx`, `MossBotSkillPanel.tsx`, `MossBotTemplatePanel.tsx`, `MossBotConsolePanel.tsx`, `MossBotStickyInspector.tsx`, `MossBotBookmarkItemPanel.tsx`), and `useMossBotWorkspace.tsx` wired into `StudioPage.tsx` with 设置 › 功能 › Moss Bot toggle.

### Deferred

Remote control plane (device pairing, revocable sessions, WebSocket `last_seq` replay, thumbnail-first media) and non-SSH direct HTTP/Tailscale GPU workers are deferred beyond local Moss Bot.

### Open design questions

- **Dual-track project tier: toolset packs, board ownership & OMP cache-safe context bridging (intentionally preserved for next milestone).** Moss Bot already preserves a dedicated L2 project memory tier (`moss-bot/memory/projects/<projectId>/{summary.md, topics/, lessons.jsonl}`), project-scoped board persistence (`proj-<projectId>`), and `MossBotThread.projectKey`, while currently keeping one shared warm `omp` Concierge session (`th_main`) with `--no-context-files --no-tools` and injecting project deltas via `<memory_sync>`. The planned dual-track project architecture to build on this foundation covers:
  1. **Track 1 — Functional toolset packs & cache-safe project binding**: Classify all Moss Bot host tools into modular functional packs (e.g. `core` always-on basics, `studio` image generation/layout/upscale, `manga` comic serialization, `compute` models/LoRAs/remote SSH/training, `review` critique/presets). Selecting tool packs happens at **project creation** and defaults to locked/immutable thereafter so the `omp` system + `essential` tool prefix stays 100% prompt-cache hit. Whenever a user explicitly modifies a project's tool packs later, changes must follow `omp` prefix-cache semantics—injecting deltas at the tail of context (or via `omp` `discoverable` tool loading / `<tool_pack_sync>`) rather than mutating the cached prefix, or explicitly opting into a fresh session/compaction boundary.
  2. **Track 2 — Project-owned boards & resources**: Every saved board (`proj-<projectId>`, and future multi-board project library akin to `资料库 › 画板/记忆/知识库`) belongs explicitly to a concrete project alongside its L2 memory and locked toolset manifest.
  3. **OMP session / native project context linkage (TBD)**: Decide whether each Studio project maps to its own per-project `omp` `--session-dir` / Concierge thread (`projectKey = projectId`) and optional controlled project context file, or stays on a continuous cross-project partner thread with `<memory_sync>` + per-project workers, and define compaction/cache boundaries across project switches.

### Consequences

- Good: 创作, 助手 and 协同 remain unchanged when `mossBotEnabled` is false; external-agent IPC can only list and resolve `'external-agent'` approvals; disabling Moss Bot stops all `omp` children and drops only Moss Bot approvals.
- Good: Normal-mode capabilities, approvals, path checks, z-order and single-step undo stay in one shared registry and board.
- Bad: Running Moss Bot requires an `omp` binary on the host; when missing, the interface shows a setup notice.
- Bad: Hosting Bot mode inside `/studio` keeps a single mounted workspace whose Bot hooks stay inert while `mossBotEnabled` is false.

## More information

- [ADR-0016: External Agents use MossStudio over MCP through a capability registry](0016-external-agents-over-mcp.md)
- [ADR-0017: Register Studio nodes and workbench actions in source](0017-studio-tool-hub-and-node-registry.md)
- [External agents reference](/docs/reference/external-agents.md)

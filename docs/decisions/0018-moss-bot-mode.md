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
- Flexible model binding and LAN isolation: reuse providers in 设置 › 语言模型 (defaulting to 助手和漫画 or picking a dedicated provider) without writing keys to disk, and emit sequence-numbered events (`streamId`, `seq`) excluded from the LAN relay.

## Considered options

1. Extend the built-in 助手 (`apps/desktop/src/main/services/ai.ts`) inside `/studio`.
2. Embed Moss Bot inside the 协同 (`agentHub`) sidebar and share `externalAgentsEnabled`.
3. Add an opt-in Bot mode hosted inside Studio with a shared board, top persistent bookmark rail, auto-opening zero-modal Left Sidebar inspector, right Bot chat cabin, independent `'moss-bot'` capability source, and isolated main-process `omp --mode rpc` runtime.

## Decision outcome

Chosen option: 3. Option 1 crowds the node board and changes the documented 助手; option 2 couples Moss Bot to external-agent permissions and a narrow multi-session sidebar.

### Implemented in slice 1

- Shared contracts (`apps/desktop/src/shared/mossBot.ts`), off-by-default settings fields (`mossBotEnabled`, `mossBotProviderId`, `mossBotOmpPath`), and `moss-bot:*` / `moss-bot:event` channel definitions.
- Isolated `<dataRoot>/moss-bot/` path helpers (`apps/desktop/src/main/lib/paths.ts`) and LAN relay exclusion for `Events.mossBotEvent` (`apps/desktop/src/main/services/backend.ts`).
- Independent `'moss-bot'` caller source across `MainCapabilityDispatcher`, `agentPaths.ts`, `gallery.ts`, `imageEdit.ts`, `builtinHandlers.ts` (including blocking `system.window.focus` with `E_WINDOW_FOCUS_BLOCKED`), and `approvalQueue.ts`.
- Per-scope inline and global approval dock isolation in `ApprovalDock.tsx`, `GlobalApprovalOverlay.tsx`, and `collabClient.ts`. No visible Bot route or toggle is exposed yet.

### Planned

Delivered as sequential, non-stacked PRs (each at most 800 source lines per `.github/scripts/pr-size.sh`, branching from the newly merged `main`, with no dead UI exposed before slice 9):

1. **Slice 1 (this PR): Foundation, contracts, ADR-0018 and capability authorization.** Landed above.
2. **Slice 2: Board, bookmark, template and state stores.** Add serialized atomic persistence (`boardStore.ts`, `bookmarkStore.ts`, `templateStore.ts`, `stateStore.ts`), cross-layer project canvas obstacle avoidance (`nextStickySpot`, `findFreeSpotNear`), corrupt-file quarantine, and monotonic process-local event log (`streamId`, `seq`).
3. **Slice 3: Tiered memory and progressive skill stores.** Add `memoryStore.ts` (L2 project-isolated topics/lessons, L3 global profile/topics, L4 lessons, sentinel neutralization, Windows reserved-name validation) and `skillStore.ts` (built-in MOSS/Bot playbooks, isolated custom Markdown skills, provenance-verified distilled draft skills).
4. **Slice 4: Strict `omp` RPC protocol 2 client and isolated model bridge.** Add `ompRpcClient.ts` (NDJSON protocol 2 negotiation, bounded framing, secret redaction, `cancelled: true` UI replies, full process-tree termination) and `modelBridge.ts` (isolated probing, `cliLaunch` Windows shim support, fail-closed dedicated provider binding, credential-free `models.yml`, lockdown flags).
5. **Slice 5: Modular capability, ops and permission-mode bridge.** Add `capabilityBridge.ts` exposing enabled `MainCapabilityDispatcher` actions (`loadMode: 'essential'`), four main-process permission modes (`readonly`, `plan`, `confirm`, `auto`), hard split between `th_main` / `worker` / `th_maintenance` manifests, secret-safe SSH host onboarding, and approval-target host snapshots.
6. **Slice 6: Session lifecycle, worker admission and IPC wiring.** Add `service.ts` (single-flight thread ownership, `turnBoardId` pinning, DeepSeek pre-tool dot-stub filter, bounded async workers, serialized `th_maintenance` lifecycle, `before-quit` teardown) plus `mossBot*` Zod schemas and `moss-bot:*` IPC handlers.
7. **Slice 7: Shared board layering and sticky card UI.** Add unified `<Board />` z-order extensions, `display: contents` `MossBotBoardLayer.tsx`, bidirectional `extraOccupied` placement helpers (`boardLayout.ts`, `runs.ts`, `canvases.ts`, `nodes.ts`), `StickyCard.tsx`, `boardMath.ts`, `stickyMeta.ts`, and `regionParser.ts`.
8. **Slice 8: Chat, bookmarks and floating Left Sidebar panels.** Add `MossBotChat.tsx`, `MossBotTopBookmarks.tsx`, `MossBotHostPanel.tsx`, `MossBotModelPanel.tsx`, `MossBotMemoryPanel.tsx`, `MossBotSkillPanel.tsx`, `MossBotTemplatePanel.tsx`, `MossBotConsolePanel.tsx`, and sticky/bookmark inspectors.
9. **Slice 9: Studio mode integration, opt-in toggle and E2E.** Add `useMossBotWorkspace.tsx`, `StudioPage.tsx` unified `/studio` and `/moss-bot` routing, `Settings` › `功能` › `Moss Bot` opt-in toggle, mock backend scenario, and full `mossBot.e2e.ts` coverage with light and dark `audit.browser.js` verification.

### Consequences

- Good: 创作, 助手 and 协同 remain unchanged; disabling Moss Bot stops all `omp` children and drops Moss Bot approvals without affecting external Agents.
- Good: Normal-mode capabilities, approvals, path checks, z-order and single-step undo stay in one shared registry and board.
- Bad: Running Moss Bot requires an `omp` binary on the host; when missing, the screen shows a clear setup notice.
- Bad: Hosting Bot mode inside `/studio` keeps a single mounted workspace whose Bot hooks stay inert while `mossBotEnabled` is false.

## More information

- [ADR-0016: External Agents use MossStudio over MCP through a capability registry](0016-external-agents-over-mcp.md)
- [ADR-0017: Register Studio nodes and workbench actions in source](0017-studio-tool-hub-and-node-registry.md)
- [External agents reference](/docs/reference/external-agents.md)

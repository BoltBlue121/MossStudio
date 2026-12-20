---
status: proposed
date: 2026-12-21
amends: ADR-0016
---

# ADR-0018: Moss Bot standalone mode powered by omp RPC

Moss Bot adds an opt-in conversation-first workspace (`/moss-bot`) beside 创作, powered by an isolated `omp --mode rpc` (protocol 2) runtime in Electron main. It amends ADR-0016 by adding `'moss-bot'` as a second, independently gated caller of `MainCapabilityDispatcher` while keeping 创作, 助手 and 协同 unchanged.

## Context and problem statement

The node board on 创作 (`/studio`) exposes cards, wires and parameter panels for fine-grained control, while its built-in 助手 (`apps/desktop/src/main/services/ai.ts`) is a four-round HTTP loop limited to 13 board actions. Some creators prefer a Dot-style workspace: one continuous partner stream beside an infinite canvas of interactive, expandable sticky notes, backed by a full agent runtime with long-term creative memory and background delegation, yet able to invoke every enabled normal-mode capability. The question: how do we add Moss Bot without breaking the node board, the 助手, or the authorization boundaries of ADR-0016?

## Decision drivers

- Zero impact when off: while 设置 › 功能 › Moss Bot (`Settings.mossBotEnabled`) is false, `/moss-bot` is hidden, every `moss-bot:*` IPC channel returns `E_FEATURE_OFF`, and no `omp` process starts.
- Independent authorization from 外部 Agent: enabling Moss Bot must not open MCP, 协同 or external-agent IPC; disabling 外部 Agent must not clear Moss Bot approvals, and vice versa.
- Locked-down agent sandbox: `omp` must not bypass MossStudio path rules or approvals via native `bash`, `write`, `edit`, arbitrary file reads, host `~/.omp` configs or inherited environment variables.
- Consistent Studio writes without route flicker: calling `target: 'renderer'` Studio capabilities from `/moss-bot` must wait for project load, serialize writes, keep single-step undo, and never steal focus or switch routes.
- Flexible model binding and future remote readiness: reuse providers in 设置 › 语言模型 (defaulting to 助手和漫画 or picking a dedicated provider) without writing keys to disk, and emit sequence-numbered events (`streamId`, `seq`) excluded from the LAN relay.

## Considered options

1. Extend the built-in 助手 (`apps/desktop/src/main/services/ai.ts`) inside `/studio`.
2. Embed Moss Bot inside the 协同 (`agentHub`) sidebar and share `externalAgentsEnabled`.
3. Add an opt-in `/moss-bot` route with a dedicated main-process `omp --mode rpc` runtime (`apps/desktop/src/main/mossBot/`), independent `'moss-bot'` capability source, silent Studio capability host, and sticky-note canvas.

## Decision outcome

Chosen option: 3. Option 1 changes the documented 助手 and crowds the node board; option 2 couples Moss Bot to external-agent permissions and a narrow multi-session sidebar.

### Planned

Delivered as sequential, non-stacked PRs (each at most 800 source lines per `.github/scripts/pr-size.sh`, branching from the newly merged `main`, with no dead UI exposed before the final PR):

1. **Core foundation and silent Studio host (the primary edit to shared MossStudio code).** Add shared Moss Bot contracts, off-by-default settings fields (`mossBotEnabled`, `mossBotProviderId`, `mossBotOmpPath`), `<dataRoot>/moss-bot/` paths, LAN relay exclusion in `backend.ts`, source-scoped `'moss-bot'` capability authorization (`agentPaths.ts`, `gallery.ts`, `builtinHandlers.ts`, `imageEdit.ts`, `approvalQueue.ts`), silent background `/studio` mounting (`PageHost`, `agentTools.ts`, `Board.tsx`, `StudioPage.tsx`, `useStudioProject.ts`, `studioCapabilities.ts`), and per-scope inline/global approval docks. No visible Bot route or toggle is exposed yet.
2. **Board, template, memory and skill persistence.** Add `apps/desktop/src/main/mossBot/boardStore.ts`, `templateStore.ts`, `memoryStore.ts`, `skillStore.ts` and `stateStore.ts` with serialized read-modify-write transactions (`writeFileAtomic`), corrupt-file quarantine, custom structured sticky cards and reusable templates, collision-free topic/skill slugs, built-in MOSS/Moss Bot skills plus isolated custom Markdown skills in `<dataRoot>/moss-bot/skills/`, append-safe profile notes, and header-validated local image imports.
3. **Strict `omp` RPC v2 client.** Add `ompRpcClient.ts` speaking protocol 2 over stdio NDJSON with mandatory v2 negotiation, strict `rpc_chunk` validation, bounded line framing, stream error handling, secret redaction, explicit `cancelled: true` responses to `extension_ui_request`, and unconditional process-tree termination (`taskkill /T /F` on Windows, process group on POSIX).
4. **Trusted executable discovery and isolated model binding.** Add `modelBridge.ts` using isolated version probing (no ambient `process.env` or proxy secrets), Windows npm shim support via `cliLaunch`, fail-closed dedicated provider selection, credential-free `models.yml` referencing `MOSS_BOT_API_KEY`, and lockdown flags (`--no-tools --no-extensions --no-skills --no-rules --no-context-files --no-prewalk --no-lsp --no-pty --no-title --no-ui`).
5. **Validated capability, skill and permission-mode bridge.** Add `capabilityBridge.ts` projecting every enabled `MainCapabilityDispatcher` action with `loadMode: 'essential'`, injecting live enabled/disabled feature-flag status and progressive skill discovery (`moss_bot_skill_list/read/save`), enforcing four main-process permission modes (`readonly`, `plan`, `confirm`, `auto`) without ever bypassing `policyFloor: 'approval'` or `'human-only'`, and gating destructive sticky-card deletion via `'moss-bot'` approvals.
6. **Session lifecycle, worker admission and IPC wiring.** Add `service.ts` with single-flight thread ownership, bounded active background sub-agents (`moss_bot_delegate_task` / `moss_bot_delegate_status`), turn finalization and timeout, process-local monotonic event replay (`streamId`, `seq`), main-owned `pickImages` import grants, and `before-quit` teardown.
7. **Moss Bot UI primitives and page composition.** Add `pages/mossBot/` (`boardMath.ts`, `StickyCard.tsx` with custom structured fields, `MossBotBoard.tsx` with custom template picker, `MossBotChat.tsx` with permission-mode picker and safe Markdown image policy, `MossBotMemorySheet.tsx`, `MossBotSkillSheet.tsx`, `MossBotPage.tsx`), expose `/moss-bot` and 设置 › 功能 › Moss Bot in the final UI slice, and verify flat tonal rules with `audit.browser.js` in light and dark themes.
8. **Future remote control (deferred).** Control plane (device pairing, revocable sessions, WebSocket `last_seq` replay, thumbnail-first media) and compute plane (non-SSH direct HTTP/Tailscale GPU workers, SSE job re-attach, SHA-256 deduplicated uploads, resumable Range downloads) follow after local Moss Bot ships.

### Consequences

- Good: 创作, 助手 and 协同 remain unchanged; disabling Moss Bot stops all `omp` children and drops Moss Bot approvals without affecting external Agents.
- Good: Normal-mode capabilities, approvals, path checks and single-step undo stay in one registry.
- Bad: Running Moss Bot requires an `omp` binary on the host; when missing, the screen shows a clear setup notice.
- Bad: Background-mounting `/studio` allocates renderer memory after the first Studio tool call from Moss Bot.

## More information

- [ADR-0016: External Agents use MossStudio over MCP through a capability registry](0016-external-agents-over-mcp.md)
- [ADR-0017: Register Studio nodes and workbench actions in source](0017-studio-tool-hub-and-node-registry.md)
- [External agents reference](/docs/reference/external-agents.md)

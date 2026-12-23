---
status: current
last-verified: 2026-11-24 (e07751d)
code: apps/desktop/src/shared/capabilities/, apps/desktop/src/main/capabilities/, apps/desktop/src/main/mcp/, apps/desktop/src/main/agentHub/, apps/desktop/src/main/externalAgents.ts, apps/desktop/src/main/services/imageEdit.ts, apps/desktop/src/main/mossBot/protocolDelegate.ts, apps/desktop/src/main/mossBot/service.ts, apps/desktop/src/renderer/src/lib/capabilities/, apps/desktop/src/renderer/src/lib/agentTools.ts, apps/desktop/src/renderer/src/pages/studio/studioCapabilities.ts, apps/desktop/src/renderer/src/pages/studio/assistant/, tools/mcp/mossstudio-mcp-stdio.mjs, apps/desktop/src/main/lib/cliDiscovery.ts
---

# External Agents

How an external Agent (Codex, Claude Code, any MCP client) uses MossStudio: a loopback MCP server over a capability registry, the 协同 panel beside the 助手, and the approvals a person answers. All of it is behind 设置 › 功能 › 外部 Agent, off by default; the built-in 助手 does not use any of it. The reasons are in [ADR-0016](/docs/decisions/0016-external-agents-over-mcp.md).

Paths are relative to `apps/desktop/src/`.

## 1. The switch

`Settings.externalAgentsEnabled` (`shared/types.ts`, default `false`) gates everything here. `main/externalAgents.ts` reads it; `syncExternalAgents` in `main/ipc.ts` runs at start and whenever the setting changes.

| Off | On |
| --- | --- |
| No MCP server and no `<dataRoot>/mcp-server.json`; nothing is written to `<dataRoot>/mcp/` (a bridge copy and `clients.json` from an earlier time on stay) | The server listens and writes its discovery file; eligible registrations are refreshed (`refreshMcpClientRegistrations`, section 7) |
| Every `agent-hub:*`, `capabilities:*` and `mcp:*` channel answers `E_FEATURE_OFF` (`handleExternal`) | The channels answer; the profiles never include the ask cards (`studio.ask`, `MCP_EXCLUDED_PACKS`), which only the 助手's chat shows |
| No 协同 button in the 助手, no approval overlay (`App.tsx`) | Both show |
| Turning it off stops the server, deletes the discovery file, ends every ACP child and drops waiting approvals | |

## 2. The capability registry

`shared/capabilities/` describes each action once: a dotted id (`studio.cards.create`), its pack, target (`main` or `renderer`), effects, policy floor (`auto`, `approval`, `human-only`), zod input schema and a one-line summary. `protocol.ts` holds `MUTATING_EFFECTS` (`write`, `run`, `delete`, `export`, `install`, `configure`), the one list main, the renderer and the MCP annotations use. Packs with a `featureFlag` (`remote.hosts`, `studio.gbc.parse`, `training.jobs`, `image.edit`) are invisible while that switch in 设置 › 功能 is off. `image.edit` (外接重绘) needs two switches, 外接重绘 (`externalImageEditEnabled`) and 外部 Agent, because its action is the first that uploads a local file to a third party (`capabilityFlags` in `main/capabilities/builtinHandlers.ts`). A Studio action that supersedes a 助手 tool names it in `legacyAlias` and reuses its schema from `shared/agent/schemas.ts`.

`projectCapabilities` (`profiles.ts`) projects a toolset per profile: `compact` (the packs in `COMPACT_PROFILE_PACKS`), `moss-standard` and `moss-layout` (`MOSS_STANDARD_PROFILE_PACKS`, `MOSS_LAYOUT_PROFILE_PACKS`), `atomic` and its alias `full` (everything enabled), `proposal-only` (no mutating action) and `custom` (chosen packs).

Two packs carry only a guide and no actions: `skill.moss.standard` (描述写法指南) and `skill.moss.layout` (分区构图指南), in `appPacks.ts`. The active Skill includes a guide only when its pack is named in the enabled packs: by `moss-standard`, by `moss-layout` (both guides), or ticked in `custom`. `compact`, `atomic` and `proposal-only` never include them (`GUIDE_ONLY_PACKS` in `registry.ts`). While one is on, the 协同 panel also adds a short summary of it to each message (`toolProfileLine` in `CollabToolbar.tsx`). The panel's own MOSS Standard and MOSS Layout choices leave out `remote.hosts` (`MOSS_STANDARD_PACKS`, `MOSS_LAYOUT_PACKS`). The built-in 助手 does not use either.

## 3. The MCP server

`main/mcp/server.ts`: Streamable HTTP on `127.0.0.1` with an ephemeral port and a random 256-bit bearer token, written with the URL to `<dataRoot>/mcp-server.json` (mode 0600).

| Rule | Where |
| --- | --- |
| Every request needs the bearer token, `/health` too | `constantTimeBearerMatch` |
| A request with an `Origin` header, or whose `Host` is not `127.0.0.1:<port>` or `localhost:<port>`, gets 403 | `isLoopbackHost` |
| `initialize` answers with the client's protocol version when it is in `MCP_SUPPORTED_VERSIONS`, else `2025-03-26` | `handleRpc` |
| `tools/call` runs only what `tools/list` offered for the active profile (`allowed`) | `handleRpc`, `dispatcher.execute` |
| A call still waiting when the client hangs up is aborted: its approval is dropped and nothing runs | `res.once('close')` |
| Wire names encode dots as `__` (`studio__cards__create`) | `toMcpToolName` |

Resources (`MCP_RESOURCE_URIS`): the active Skill, the promptcraft and layout guides, the full guide, the workbench context and `mossstudio://audit/recent` (external Agents' calls only). The two guides in `shared/capabilities/officialSkills.ts` are adapted from the MOSS-Image prompt-enhancer skill (Apache License 2.0) and say so. `composeOfficialGuide` adds each guide to the full guide once, after the active Skill, whether or not its pack is on.

### Delegating a turn to Moss Bot

`GET /health` and `mcp-server.json` report `appVersion` and `mossBotEnabled`. The latter is a setting, not a runtime probe. With both 外部 Agent and Moss Bot on, `bot-only`, `compact`, `full` and `atomic` offer `bot.agent`. Call `bot__agent__status` without arguments for `ready`, runtime diagnostics and active tasks. Moss Bot cannot call this pack itself.

For long runs, use these `tools/call` params so the client's own timeout does not cut the turn short:

```json
{"name":"bot__agent__run","arguments":{"prompt":"画一张雪山日出海报","sessionKey":"cover","wait":false}}
```

Poll `bot__agent__status` with the returned `taskId`. A task waits for its generation jobs even after the reply arrives. The result includes `replyText`, `toolsUsed` and local output metadata, not image bytes. `bot__agent__cancel` takes the same `taskId`; pass `cancelJobs: false` to leave queued or running jobs alone. The in-memory table holds up to 100 tasks, evicting the oldest finished entry first.

MossStudio stages validated inline images under `<dataRoot>/moss-bot/assets/external-input` and attempts cleanup at turn end. This directory is allowed for imports, not arbitrary Bot assets or network paths. See the [Bot delegation protocol](#9-bot-delegation-protocol).

Moss Bot receives the validated local paths and should import them with `studio.projects.import_image`, connect them to the requested `init`, `reference` or `style` input, configure the wire as needed and verify the selected mode before generation. A model without image input receives only the paths and instruction text, so it can still delegate the image to the local engine. If the requested engine mode is unsupported, report the failure; never silently generate from text alone.

Each `sessionKey` selects a worker, not a separate canvas or a private client identity. Omit it to share `default`; use `resetSession: true` to start with fresh conversation history. The worker cannot enter maintenance mode. It runs ordinary tools without changing desktop confirmation settings and rejects approval-only actions without opening a dialog. See the [input schemas](/apps/desktop/src/shared/capabilities/appPacks.ts) and [task lifecycle](/apps/desktop/src/main/mossBot/protocolDelegate.ts).

## 4. The dispatcher

`main/capabilities/dispatcher.ts` `execute` checks, in order:

1. The action exists; an unknown name is still audited.
2. It is in the caller's `allowed` set (the MCP profile).
3. Its pack's feature switch is on.
4. It is not `human-only`; a `readOnly` caller (the 协同 panel's own IPC) may only run non-mutating `auto` actions.
5. Its input passes the schema; `prepareArgs` then checks every file it names (`main/capabilities/agentPaths.ts`): a local PNG, JPEG, WebP or BMP inside a 作品 folder or a project, by its real path. A network path or a link to one is refused without being opened (`lib/localPath.ts`).
6. In 审批 (`mode: 'advanced'`, or the `proposal-only` profile) a mutating action returns `{ proposed }` and changes nothing.
7. An `approval` action waits for the person (section 6). `approvalDetail` adds what a training run will really use: its recipe and computer.
8. A `renderer` action goes to the Studio window, a `main` action to its handler in `builtinHandlers.ts`.

Every call is audited (`main/capabilities/audit.ts`): one JSON line in `<dataRoot>/logs/capabilities.jsonl`, written off the main thread, rotated to `.1` at 2 MiB, with summaries and errors capped at 200 characters. After a restart the last 256 KiB are read back.

Actions an external Agent may only run after a yes include deleting projects, series, trainings and models, moving 作品 to the trash, installing models and starting or cancelling their downloads, saving a 漫画, starting, changing or stopping a training and choosing its step, writing or generating captions, cancelling a job, switching 运行位置, registering a LoRA on a Worker host, reading a picture or starting or cancelling a job of 看图拆区域, and `image.edit.run`, which uploads a project or 作品 picture to a 外接重绘 channel (`policyFloor` in `shared/capabilities/appPacks.ts`). Its approval names the channel's origin and model; the upload is refused when either switch, the channel or the picture changed after the yes (`bindImageEdit` and `runImageEdit` in `main/services/imageEdit.ts`). Job ids are checked against `^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$` and must name a job the supervisor knows before any log or review file is read.

## 5. In the Studio

`runToolInStudioWindow` (`main/ipc.ts`) sends the call as `Events.aiToolCall` with `external: true`. The app shell's `installExternalToolBridge` (`renderer/src/lib/agentTools.ts`) takes it: when the Studio is not mounted it opens `/studio` and waits up to 8 seconds, else it tells the Agent the 创作页 is not open. `runExternalToolCall` runs a capability that supersedes a 助手 tool through that tool's handler, and any other through `RENDERER_CAPABILITY_HOST` (`renderer/src/lib/capabilities/host.ts`), where `studioCapabilities.ts` registers the Studio's handlers while the page is mounted. The 助手's own calls (no `external`) go to `installStudioToolBridge` and its executor, unchanged.

Each external call is one undo step, 外部 Agent 的修改, also for what it changes after an await (`createExternalSteps` in `pages/studio/useStudioProject.ts`). The board then shows the card the Agent added or selected, with a toast (`externalFocusOf`).

## 6. Approvals

`main/agentHub/approvalQueue.ts` holds requests for the person. A request waits `APPROVAL_WAIT_MS` (120 seconds) and is then rejected; one caller may have `MAX_PENDING_PER_SOURCE` (5) waiting, more are rejected at once. Without an open window nothing is approved. The 协同 panel shows the waiting requests above its input (`ApprovalDock.tsx`); on any other page `GlobalApprovalOverlay.tsx` shows them.

## 7. Connecting a client

`main/mcp/clientInstaller.ts` registers the stdio bridge (`tools/mcp/mossstudio-mcp-stdio.mjs`, copied to `<dataRoot>/mcp/` so it outlives updates) with the clients' own CLIs, found on `PATH` and then in the usual install folders (`findCli` in `main/lib/cliDiscovery.ts`) and run without a shell (`.cmd` shims through `resolveAcpLaunch`):

| Client | Register | Remove | Tool timeout |
| --- | --- | --- | --- |
| Claude Code | `claude mcp add-json --scope user mossstudio <json>` | `claude mcp remove --scope user mossstudio` | Client default; no `timeout` field is added |
| Codex | `codex mcp add mossstudio --env MOSSSTUDIO_MCP_DISCOVERY=… -- <command> <bridge>` | `codex mcp remove mossstudio` | `tool_timeout_sec` written into `[mcp_servers.mossstudio]` (`setCodexToolTimeout`): `codex mcp add` has no option for it |

The Codex tool timeout is `CLIENT_TOOL_TIMEOUT_SEC` (180 seconds), longer than an approval waits. `setCodexToolTimeout` follows a symlink to the real file, keeps its mode, keeps one `.mossstudio-backup`, and leaves the file alone when `mossstudio` is defined inline, dotted or twice. The bridge runs with the person's `node` when there is one, else with this app and `ELECTRON_RUN_AS_NODE=1`. Registrations are recorded in `<dataRoot>/mcp/clients.json`: a new app version registers them again with its own path, and uninstalling the app removes only those (`uninstallRecordedMcpClients`). Registration and removal first compare the live stdio command, arguments and environment against this instance's current or recorded launch; a recorded launch of the bundled bridge (when copying it to `<dataRoot>/mcp/` failed) still counts as this instance's. A missing CLI leaves the cleanup record intact. Background refresh skips an owned Codex entry if the service is disabled, has an `enabled_tools` list (even an empty one, which allows no tool) or has a nonempty `disabled_tools` list. Reconnecting it from the dialog requires confirmation because Codex re-enables the service and clears those lists. The dialog copies the same absolute launch, never a guessed `node`. For DeepSeek Harness it checks the `DSH_HOME` directory (default `~/.dsh`) and offers a stdio entry with `serverName: mossstudio` and `toolCallTimeoutMs` of the same `CLIENT_TOOL_TIMEOUT_SEC` (180000) for manual configuration; only DSH saves it.

The bridge forwards each JSON-RPC line to the server; requests after `initialize` run side by side, and `notifications/cancelled` (a client's own timeout) aborts the matching request. While no MossStudio is listening it answers `initialize`, `ping` and the list methods itself with an empty catalog, and from `notifications/initialized` on it polls `/health` (every 1.5 s, less often while offline), sending `notifications/*/list_changed` when the server, profile or tools change. A request MossStudio did not answer in time, or whose connection dropped, gets error -32002, which says it may still have run instead of asking for a retry.

## 8. The 协同 panel

`pages/studio/assistant/CollabPanel.tsx`, opened with 协同 in the 助手's header, talks to an ACP Agent (`main/agentHub/acpDriver.ts`): Codex ACP, or a command the person enters; or to DSH Desktop (below). `session/new` and `session/load` attach the MCP server (HTTP when the Agent supports it, else the stdio bridge). An Agent that advertises `loadSession` and `sessionCapabilities.list` keeps its conversations across a restart: they are listed with `session/list` and loaded again on first use, history replayed without being streamed as new text. For any other Agent a project's conversation list lasts for this run only (`setSessionsResumable` in `sessionBindings.ts`). A turn that streams nothing for 10 minutes is cancelled. Pictures go to the Agent inline in the prompt; nothing is written to disk.

Codex ACP is the default for someone who never picked an Agent; DSH Desktop is the default only when Codex ACP is not installed and DSH Desktop is running (`backends` in `main/agentHub/hub.ts`, in the order of `main/agentHub/index.ts`).

### DSH Desktop

`main/agentHub/dshDriver.ts` talks to a DeepSeek Harness desktop app running on this computer. It never contacts anything but loopback.

| Step | What runs | Rule |
| --- | --- | --- |
| Find the app | Windows: `powershell.exe` (`Get-Process`, `Get-NetTCPConnection`). macOS and Linux: `ps -A -o pid=,comm=`. On Linux, where `comm` is cut to 15 characters, the name is confirmed with `/proc/<pid>/exe` (a ` (deleted)` suffix left by an upgrade is ignored); the listeners are then read without starting a process, from `/proc/net/tcp` and `/proc/net/tcp6` matched to the app's sockets in `/proc/<pid>/fd`. macOS, and Linux when `/proc/net` cannot be read: `lsof` on the app's own pids | No shell, 6-second timeout, ended on disconnect (`dshDiscovery.ts`). Only listeners on `127.0.0.1` or `::1` count |
| Pick the pairing address | The address the person pastes, else `MOSSSTUDIO_DSH_PAIRING_URL`, else `<dataRoot>/dsh-desktop-live.json` (`{ version: 1, pid, pairingUrl }`) | The file is used only when it is a regular file of at most 4 KiB with one link, not a symlink or on a network path, on macOS and Linux owned by this user with mode `0600` or stricter, unchanged between check and read, and its `pid` and origin match a found listener (`pairingFor`) |
| Pair | `GET /connect` on the found listener, then one WebSocket (`/api/remote.mux`) and `POST /api/<method>` calls | The address must be `http://127.0.0.1`, `[::1]` or `localhost` with a `token`, and belong to a found listener (`pairDesktop` in `dshPeer.ts`). Redirects are not followed; replies are capped at 16 MiB; `/connect` and each call time out after 15 seconds, the WebSocket handshake and a stream's first reply after 10 |

Conversations are grouped by DSH workspace (`agent-hub:projects`); a new conversation names a DSH workspace or a folder, not both, and only DSH Desktop takes a workspace (`createSession` in `hub.ts`). After a connection drops, the driver looks for the app again at most every 10 seconds and pairs again by itself unless the person pasted the address or disconnected. Pictures in its messages are shown only when they are inline PNG, JPEG or WebP; main decodes and checks each one once and keeps its hash, since the panel polls the same history every few seconds. The panel never loads an image URL or path from a reply (`replyImages` in `CollabPanel.tsx`).

## 9. Bot delegation protocol

`bot__agent__run`, `bot__agent__status` and `bot__agent__cancel` expose Moss Bot as a task-oriented MCP protocol. Use `wait: false` for a long-running task so the MCP request returns a task id promptly; poll with status until it is terminal. A completed task can contain no generated output, so inspect both `replyText` and `outputs`.

```mermaid
sequenceDiagram
    participant A as External Agent
    participant M as MossStudio MCP
    participant B as Moss Bot
    A->>M: bot__agent__run(wait=false, prompt, images)
    M->>B: start delegated turn
    M-->>A: taskId, status=running, next
    loop while running, after next.pollAfterMs (normally 2000 ms)
        A->>M: bot__agent__status(taskId)
        M-->>A: running, progress, next
    end
    alt finish normally
        B-->>M: replyText, toolsUsed, outputs
        A->>M: bot__agent__status(taskId)
        M-->>A: completed with outputs, or error
    else cancel while running
        A->>M: bot__agent__cancel(taskId, cancelJobs=true)
        M->>B: abort turn and owned jobs
        M-->>A: status=aborted
    end
```

### `bot__agent__run` fields

| Field | Meaning and limit |
| --- | --- |
| `prompt` | Required; at most 6000 characters before trimming, nonblank after trimming. State the goal and image roles. |
| `sessionKey` | Optional; defaults to `default`. 1–48 letters, digits, `_` or `-`. A running task occupies its key. |
| `wait` | Optional boolean, default `true`. Set `false` to return `taskId` while work continues. |
| `timeoutMs` | Optional integer, 5000–480000 ms; default 240000 ms. Covers the delegated turn. |
| `resetSession` | Optional boolean; clear the worker conversation before starting. |
| `attachments` | Up to four local gallery/project paths, each 1–4096 characters after trimming. |
| `referenceImages` | Optional condition images, at most four combined with `intentImages`; each ≤4 MiB and total image payload ≤5 MiB. |
| `intentImages` | Optional intent-only images, at most four combined with `referenceImages`; same byte limits. They are not imported or wired to the board. |
| `intentCaptions` | Optional one-to-one text descriptions for `intentImages`, at most four; each 1–1200 characters. The caller supplies captions. |

Both inline arrays take strict `{mime, dataUrl}` objects. Match `image/png`, `image/jpeg` or `image/webp` to the base64 data URL (≤5,600,000 characters) and actual bytes. Byte limits apply to decoded inline images; all three image arrays together allow four items. Specify init strength or reference roles in `prompt`, not a `mode` property. The entire serialized HTTP body, including base64 and JSON, is limited to 8 MiB for `tools/call` on `bot__agent__run` and 4 MiB otherwise. HTTP 413 carries `E_BODY_TOO_LARGE` in JSON-RPC `error.data.code`.

`intentImages` tell the Bot what to understand or create; `referenceImages` are condition images that MossStudio imports onto the active board and wires as init or reference inputs. On a vision-capable provider, intent images are sent as image blocks and the task reports `vision_mode: native`. On a text-only provider, supplied `intentCaptions` are used as text fallback and the task reports `caption-fallback`; without usable captions, it reports `none`. Check `intent_images_used` and `vision_mode` in the task result instead of assuming the provider saw pixels.

### Capability negotiation and profiles

Call `bot__agent__status` without `taskId` before relying on optional features. Its `capabilities` object reports `botAgentProtocolVersion`, `referenceImages`, `intentImages`, `visionMode`, `refModes`, `maxImages`, `maxImageBytes`, `maxTotalImageBytes` and `maxMcpRequestBytes`, together with the selected `profile`, `toolCount` and per-profile `toolCounts`. Check these values at runtime; they describe the active configuration, not a promise that the engine is ready. The same response includes `ready` and runtime status.

Parse `result.content[0].text` as JSON. MCP projects version 2 capabilities, not the internal delegate's nested limits. `intentImages: false` with `visionMode: none` means no advertised native vision; provide captions for fallback. `refModes` describes roles, not engine support.

| Profile | Bot surface with both switches on |
| --- | --- |
| `bot-only` | Recommended for pure delegation: append `?profile=bot-only` to the MCP URL for status, run and cancel. |
| `compact`, `atomic`, `full` | All three plus other tools. |
| `proposal-only` | Status only. |
| `moss-standard`, `moss-layout` | No Bot tools. |

See [MCP Tool Inventory](mcp-tool-inventory.md) for all-flags counts. Use live `toolCounts` and `tools/list` for availability; profile selection does not turn features on.

### Task lifecycle examples

These are `tools/call` arguments for `bot__agent__run` unless noted. Replace base64 placeholders with encoded file bytes. Text-to-image:

```json
{"prompt":"Create a warm, softly lit forest clearing at dawn.","sessionKey":"moss-bot-v1","wait":false}
```

Intent images with captions for text-only providers:

```json
{"prompt":"Understand the subject and make a new composition.","intentImages":[{"mime":"image/png","dataUrl":"data:image/png;base64,<fox>"}],"intentCaptions":["A small fox wearing a blue scarf, three-quarter view"],"wait":false}
```

Condition image as init input:

```json
{"prompt":"Use this sketch as init at strength 0.45 and refine the lighting.","referenceImages":[{"mime":"image/png","dataUrl":"data:image/png;base64,<sketch>"}],"wait":false}
```

Two condition images with explicit roles:

```json
{"prompt":"Wire both as reference inputs: first for layout, second for style.","referenceImages":[{"mime":"image/png","dataUrl":"data:image/png;base64,<layout>"},{"mime":"image/jpeg","dataUrl":"data:image/jpeg;base64,<style>"}],"wait":false}
```

Poll `bot__agent__status` with the returned task id after `next.pollAfterMs`:

```json
{"taskId":"<taskId>"}
```

Cancel a running task and its owned jobs with `bot__agent__cancel`:

```json
{"taskId":"<taskId>","cancelJobs":true}
```

### Errors

Structured errors include `code`, `message`, `retryable` and `suggestion`; MCP tool results also provide a `hints` array. Retry only when `retryable` is true, and follow the suggestion before retrying.

| Code | `retryable` | How to act on `suggestion` |
| --- | --- | --- |
| `E_FEATURE_OFF` | false | Enable Moss Bot and external-agent settings; check status. |
| `E_MOSS_BOT_BUSY` | true | Poll the active task for that session key, then retry. |
| `E_TIMEOUT` | true | Check task status and active jobs before starting another task. |
| `E_BODY_TOO_LARGE` | false | Reduce the serialized body to the applicable limit. |
| `E_JOB_FAILED` | false | Inspect the failed or cancelled generation before resubmitting. |
| `E_AGENT_PATH` | false | Use an accessible local image in a supported format. |
| `E_AGENT_CAPTIONS` | false | Supply exactly one non-empty caption per intent image. |
| `E_TASK_NOT_FOUND` | false | The task id is unknown or expired; start a new task. |
| `E_UNATTENDED_APPROVAL` | false | Choose an unattended-safe operation or complete approval in the desktop app. |
| `E_TOOL_FAILED` | false | Inspect the message, arguments and available tools before deciding whether to retry. |

## 10. Tests

`test/main/capabilities/security.test.ts` and `dispatcher.test.ts` (allowlist, approvals, paths, audit), `test/main/mcp/server.test.ts` (Origin, Host, versions, profile, hang-up), `test/main/mcp/clientInstaller.test.ts`, `test/main/services/imageEdit.test.ts` (外接重绘's switches and approval boundaries), `test/main/agentHub/`, `test/main/ipc/` (the switch, and the 助手's 13 tools), `test/tools/mcp/stdioBridge.test.mjs`, `test/renderer/studio/studioCapabilities.test.ts`, `collabPanel.test.ts`, `sessionBindings.test.ts`; end to end `apps/desktop/e2e/specs/externalAgents.e2e.ts`, `imageEdit.e2e.ts` and the 协同, approval and MCP stops of `visual.e2e.ts`.

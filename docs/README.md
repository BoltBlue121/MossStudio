---
status: current
last-verified: 2026-11-08 (c3dc0ee)
code: docs/
---

# MossStudio docs

Developer documentation for MossStudio: an Electron + React + TypeScript desktop app with a Go launcher, driving the MossInfer image engine. Developer docs are English; user guides and UI text are Chinese. Every doc carries a header with its status and the date it was last checked against the code; trust the header before the text. Agents read [AGENTS.md](../AGENTS.md), which points at the same docs.

## I want to...

| Goal | Read |
| --- | --- |
| Set up the app as a user (首次运行、显卡与引擎、模型) | [how-to/setup.md](how-to/setup.md) |
| Try Moss Bot mode on `feat/moss-bot` (下载即用、omp 配置、工具集、资料库、记忆与远程 GPU) | [how-to/moss-bot.md](how-to/moss-bot.md) |
| Build, test and open a PR | [CONTRIBUTING.md](../CONTRIBUTING.md) |
| Know the rules a reviewer applies to code | [reference/coding-standards.md](reference/coding-standards.md) |
| Build or change a screen | [reference/ui-rules.md](reference/ui-rules.md) |
| Write or change a doc | [reference/documentation-guidelines.md](reference/documentation-guidelines.md), [reference/glossary.md](reference/glossary.md) |
| Add a model to the catalog without a release | [how-to/add-a-model.md](how-to/add-a-model.md) |
| Cut a release or rotate the update key | [how-to/release.md](how-to/release.md), then [how-to/release-qa-checklist.md](how-to/release-qa-checklist.md) |

## I want to understand...

| Topic | Read |
| --- | --- |
| How the app is put together: processes, windows, routes, services, storage | [reference/architecture.md](reference/architecture.md) |
| The Studio node board: 画面, 风格, 放大, inputs, wires, regions, runs, recipes | [reference/studio-node-board.md](reference/studio-node-board.md) |
| The Studio assistant: prompt and sampling tools, cards, 自主 and 审批 modes | [reference/studio-assistant.md](reference/studio-assistant.md) |
| External Agents (外部 Agent): the MCP server, Moss Bot delegation, capability registry, approvals, connecting Codex and Claude Code, the 协同 panel | [reference/external-agents.md](reference/external-agents.md) |
| MCP tool counts by profile and prefix | [reference/mcp-tool-inventory.md](reference/mcp-tool-inventory.md) |
| The proposed multi-modal Studio direction, OpenMOSS model/service survey, and MOSS API protocol and pricing snapshot | [decisions/0019-modality-neutral-studio.md](decisions/0019-modality-neutral-studio.md), [records/2026-12-25-openmoss-model-survey.md](records/2026-12-25-openmoss-model-survey.md), [records/2026-12-25-mosi-api-pricing-survey.md](records/2026-12-25-mosi-api-pricing-survey.md) |
| The proposed shared OMP creator Agent, modes, radial history, scope, and plugin boundaries | [decisions/0020-unified-omp-agent-experience.md](decisions/0020-unified-omp-agent-experience.md) |
| 漫画: series, 人物卡, storyboard by language model, page frames and 抽卡, drawing queue and review, lettering, export | [reference/manga.md](reference/manga.md), test report [records/2026-11-12-manga-test-report.md](records/2026-11-12-manga-test-report.md), review fixes [records/2026-11-12-manga-review-fixes.md](records/2026-11-12-manga-review-fixes.md), character consistency [records/2026-11-13-manga-consistency.md](records/2026-11-13-manga-consistency.md) |
| Why the Studio is a node board, and what it refuses to be | [explanation/studio-design.md](explanation/studio-design.md) |
| Engines and GPUs: CUDA packages, 兼容模式 (Vulkan), AMD 原生 (HIP), tiers, remote hosts, Worker hosts | [reference/engines.md](reference/engines.md) |
| Models: catalog, bundles, component files, directories, LoRA and their trigger words | [reference/models.md](reference/models.md) |
| Training (训练): a training's files and states, channels, how a run is composed, samples, the saved LoRA, screens | [reference/training.md](reference/training.md) |
| KohakuGBC: what upstream offers now, what is already wired, and the plan for a Studio 解析 entry and dataset labelling | [records/2026-11-18-gbc-survey-and-plan.md](records/2026-11-18-gbc-survey-and-plan.md), [records/2026-11-18-gbc-implementation-plan.md](records/2026-11-18-gbc-implementation-plan.md) |

## I want to look up...

| Thing | Read |
| --- | --- |
| A term the UI or code uses | [reference/glossary.md](reference/glossary.md) |
| The project file (`ProjectDocument` v3), engine jobs and the LAN HTTP/WS API | [reference/project-and-backend.md](reference/project-and-backend.md) |
| Region coordinates and the layout contract | [reference/layout-schema.md](reference/layout-schema.md) |
| MOSS-Image model files, sizes and VRAM budgets | [reference/model-notes.md](reference/model-notes.md) |
| The engine protocol and what each engine supports | The [MossInfer repository](https://github.com/mossimage-cpp/mossimage.cpp); this repo links it and does not copy it |

## I want to see why we decided...

Decisions are ADRs in [decisions/](decisions/README.md), one per choice, never edited after acceptance. The index lists each with its status. Start with:

| Decision | ADR |
| --- | --- |
| MossInfer is the only inference engine | [0009](decisions/0009-mossinfer-inference.md), amended by [0012](decisions/0012-vulkan-and-hip-cli-engines.md) (Vulkan and HIP) |
| Rail navigation and the node board | [0011](decisions/0011-rail-navigation-and-node-board.md), which supersedes [0008](decisions/0008-studio-window-and-dock.md) |
| A modality-neutral Studio with typed task cards | Proposed [0019](decisions/0019-modality-neutral-studio.md), amended by proposed [0020](decisions/0020-unified-omp-agent-experience.md); OpenMOSS findings in [the dated survey](records/2026-12-25-openmoss-model-survey.md) |
| Own installer, launcher and signed updates | [0010](decisions/0010-own-installer-and-signed-updates.md), amended by [0014](decisions/0014-nightly-update-channel.md) (nightly channel) |
| The Trainer stays an external Python tool; training runs in the main window | [0002](decisions/0002-trainer-backend.md), amended by [0015](decisions/0015-training-in-the-main-window.md) (no trainer window) |
| How these docs are organised | [0013](decisions/0013-documentation-structure-and-language.md) |
| External Agents use MossStudio over MCP; the 助手 keeps its own tools | [0016](decisions/0016-external-agents-over-mcp.md), amended by [0018](decisions/0018-moss-bot-mode.md) (Moss Bot) and proposed [0020](decisions/0020-unified-omp-agent-experience.md) |
| Static Studio node and tool registries behind an optional board picker | [0017](decisions/0017-studio-tool-hub-and-node-registry.md) |
| Moss Bot unified notebook mode powered by omp RPC | [0018](decisions/0018-moss-bot-mode.md), amended by proposed [0020](decisions/0020-unified-omp-agent-experience.md) |

## Records and history

- [records/](records/) holds dated snapshots (audits, benchmarks, surveys). They are never updated; the newest one on a topic is the one to read. The MossInfer 1.0.0 performance report is [records/2026-10-31-mossinfer-1.0.0-performance.md](records/2026-10-31-mossinfer-1.0.0-performance.md).
- [archive/](archive/README.md) holds superseded docs. Nothing there describes the current app; its README says what replaced each file.

## Adding or changing a doc

Follow [reference/documentation-guidelines.md](reference/documentation-guidelines.md): pick the type, fill the header, link instead of restating, and add the doc to this page in the same PR.

<p align="center">
  <img src="docs/assets/brand/mossstudio-logo.svg" alt="MossStudio" width="180">
</p>

<h1 align="center">MossStudio</h1>

<p align="center">
  给 <a href="https://github.com/OpenMOSS/MOSS-Image"><b>MOSS-Image</b></a> 用的节点式画板<br>
  写一句描述就出图 · 连线组合风格、起始图和放大 · 自带 <a href="https://github.com/mossimage-cpp/mossimage.cpp"><b>MossInfer</b></a> 推理引擎，不需要 Python
</p>

<p align="center">
  <a href="https://github.com/ShallowElec/MossStudio/releases"><img alt="release" src="https://img.shields.io/github/v/release/ShallowElec/MossStudio?label=MossStudio&color=2F855A"></a>
  <img alt="license" src="https://img.shields.io/badge/license-MIT-blue">
  <img alt="platform" src="https://img.shields.io/badge/platform-Windows%20%7C%20Linux%20%7C%20macOS-0078D6">
  <img alt="GPU" src="https://img.shields.io/badge/GPU-NVIDIA%20CUDA%20%7C%20Vulkan%20%7C%20AMD%20HIP-76B900?logo=nvidia&logoColor=white">
  <br>
  <img alt="Electron" src="https://img.shields.io/badge/Electron-44-47848F?logo=electron&logoColor=white">
  <img alt="React" src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=06181f">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white">
  <img alt="Vite" src="https://img.shields.io/badge/Vite-8-646CFF?logo=vite&logoColor=white">
  <img alt="Tailwind" src="https://img.shields.io/badge/Tailwind-4-06B6D4?logo=tailwindcss&logoColor=white">
  <img alt="Go" src="https://img.shields.io/badge/Go-1.27-00ADD8?logo=go&logoColor=white">
  <img alt="pnpm" src="https://img.shields.io/badge/pnpm-9-F69220?logo=pnpm&logoColor=white">
  <img alt="CUDA" src="https://img.shields.io/badge/CUDA-12%20%7C%2013-76B900?logo=nvidia&logoColor=white">
  <a href="https://github.com/mossimage-cpp/mossimage.cpp"><img alt="MossInfer" src="https://img.shields.io/github/v/release/mossimage-cpp/mossimage.cpp?label=MossInfer&color=76B900"></a>
</p>

---

<picture>
 <img width="2398"  alt="e82e86e397d250889ec63fd2d6379d84" src="https://github.com/user-attachments/assets/ec30f726-c90a-4429-a11c-dcdeab82e28b" />

</picture>

## Moss Bot 独立试用分支（`feat/moss-bot` · 冻结版 · 下载即用）

本分支是在 `MossStudio` 上游主线之上完整集成 **Moss Bot 共创模式** 的独立可运行冻结分支，**零新增外部依赖**、复用上游 `pnpm-lock.yaml`，克隆后即可直接运行试用：

```bash
git clone -b feat/moss-bot --single-branch https://github.com/ShallowElec/MossStudio.git
cd MossStudio
pnpm install
pnpm dev
```

- **前置要求**：Node 22、pnpm 9。**Moss Bot 内核已随应用内置**（发行版/便携版开箱即用；源码 `pnpm dev` 首次进入会自动准备并校验内置内核，零手动安装）。
- **默认开启**：Moss Bot 默认已打开，从右侧「工具条」的 **Bot** 按钮就能弹出右侧 Agent 面板；如果曾在 **设置 › 功能 › Moss Bot** 关闭，再打开开关即可（关闭状态下对原有「创作」「助手」「漫画」「协同」零影响）。
- **核心亮点**：
  - **统一无限画板 + 便利贴 + 独立引用选项卡**：与原生画布零遮挡共存，点击画布/便利贴的「发给 Bot」收进输入框上方可折叠「已引用 N 项」卡片条，支持预览、定位与移除。
  - **项目双轨制（工具集分类 + 资料库多画板）**：5 大功能工具集（`core / studio / manga / compute / review`），新建项目按需选预设，中途修改走常驻网关热挂载 + 边界折叠保住前缀缓存；左侧 **项目资料库** 统一管理多画板分表、L2 记忆与工具集，每项目独立持久内核会话。
  - **模型与思考强度热切换 + 内核运行指标面板**：模型与思考强度（`关/低/中/高/极高/自动`）并排热切换不重启；实时展示缓存命中率、上下文占用、6 项 Token 明细与一键「压缩上下文」。
  - **L0–L4 分层记忆与技能**：项目隔离（L2）+ 全局共享（L3/L4），带停用词与阈值防误召回、真实命中次数徽标与缓存友好增量同步。
  - **4 档许可与独立维护进程 + 远程 SSH GPU 自主接入**：高危与自我迭代操作隔离在独立 `th_maintenance` 进程并强制单次确认卡；可直接粘贴无密码 SSH 命令让 Bot 自动部署引擎与模型。
- **完整试用手册**：👉 [Moss Bot 试用指南（下载即用）](docs/how-to/moss-bot.md) ｜ 架构记录：[ADR-0018](docs/decisions/0018-moss-bot-mode.md)

---

## 这是什么

MossStudio 是 [MOSS-Image](https://github.com/OpenMOSS/MOSS-Image) 的桌面画板。画板上的每张「画面」是一张要生成的图：写一句描述，点「生成」，图片出现在卡片旁边。把「风格」「起始图」「参考图」这些节点连到画面上，就能让一组图保持同一种风格，或者改一张、放大一张。它面向第一次接触 AI 绘图的人：节点少、名字直白，用不了的功能会说明原因，而不是报一段堆栈。

- **下载即用**：引擎和模型都按显卡自动挑选并下载，不需要安装 Python、conda 或 PyTorch。
- **在本机生成**：推理由自带的 [MossInfer](https://github.com/mossimage-cpp/mossimage.cpp) 引擎在你的显卡上完成，图片不离开你的电脑；按显存自动安排哪些层常驻、哪些流式加载。
- **画板而不是表单**：画面、风格、起始图、遮罩、控制图、参考图都是卡片，连线决定谁影响谁；右键菜单里有「改一张图」「局部重绘」「放大一张图」等现成配方。
- **每次生成都留着**：画面下方的胶片条记录每一次运行，所有图片同时进入「作品」，可以随时「用作起始图」。
- **助手可选**：接入你自己的 OpenAI 兼容、Anthropic、Gemini 或 Ollama 账号后，助手能直接在画板上加卡片、改描述、发起生成，「自主」或「审批」两种模式。
- **更新很安静**：新版本在后台下载，下次打开就是新版，出问题会自动回到上一个版本。

## 哪些电脑能用

有一块 NVIDIA RTX 30 系列或更新的显卡，装着 Windows 10（64 位）或 Linux，就能正常用。其他电脑分几种情况，应用会按显卡自动选引擎：

| 你的电脑 | 能不能用 | 应用里显示的引擎 |
| --- | --- | --- |
| NVIDIA RTX 30 系列及更新 | 能。推荐，功能最全，速度最快 | 「CUDA 13」或「CUDA 12」，按驱动自动选 |
| Linux 上的 AMD RX 7900 系列（XTX / XT / GRE）、RX 9060 系列、RX 9070 系列，装有 ROCm 7 | 能，只能文生图。其他 RX 7000 显卡（7800 XT、7700 XT、7600）不支持原生运行 | 「AMD 原生」 |
| 其他支持 Vulkan 1.2 的显卡（Windows 上的 AMD、Intel、核显等） | 勉强能：只能文生图，而且很慢，一张图要几分钟到半小时以上 | 「兼容模式」 |
| 更老的 NVIDIA 显卡 | 没有正式支持。可能退到「兼容模式」，也可能跑不了 | |
| Mac | 本机不能生成。在「设置 › 功能」打开「远程主机」，用一台有 NVIDIA 显卡的电脑生成 | |

| 其他要求 | 说明 |
| --- | --- |
| 系统 | Windows 10 或更新（64 位），或 Linux x64（glibc 2.35 或更新，如 Ubuntu 22.04 及以后） |
| NVIDIA 驱动 | 推荐 580 或更新。Windows 527.41 / Linux 525.60.13 或更新也能用，走较旧的 CUDA 12 引擎。需要时应用会提示更新驱动 |
| 显存 | 至少 4 GB，推荐 8 GB 或更多。不到 8 GB 能跑，但更慢 |
| 内存 | 推荐 16 GB 或更多。更少时模型要反复从磁盘读取，生成更慢；少于 8 GB 可能跑不起来 |
| 磁盘 | 约 30 GB 空闲：模型约 27 GB，其余是引擎。空间不够时下载不会开始 |

跑不了的电脑在第一次打开时会看到「这台电脑跑不了模型」（Mac 上是「这台 Mac 不能在本机生成」），可以「用另一台电脑」「重新检测」或「先随便看看」。每种显卡用哪个引擎、驱动怎么更新，见[安装 MossStudio 并生成第一张图](docs/how-to/setup.md)；引擎本身的细节以 [MossInfer](https://github.com/mossimage-cpp/mossimage.cpp) 仓库为准。

## 安装与第一张图

1. 到 [Releases](https://github.com/ShallowElec/MossStudio/releases) 下载最新版本：Windows 是 `MossStudio-Setup-<版本>-x64.exe`，Linux 是 `MossStudio-Setup-<版本>-linux-x64.run`，macOS 是 `.dmg`。每个系统还有一个解压即用的便携版。
2. 运行安装包。安装程序会发现电脑上的旧版 MossStudio，默认沿用它的作品、模型和设置。
3. 第一次打开进入「准备开始创作」：确认显卡那一行，点「开始下载」。引擎和推荐模型一起下载，点「先去看看」可以边下边逛。
4. 下载完成后在「创作」里写一句描述，点「生成」。

每一步的截图、选项和出错时怎么办，见 [安装 MossStudio 并生成第一张图](docs/how-to/setup.md)。

## 性能

MossInfer 用 C++/CUDA 实现 MOSS-Image 的整条推理链路，不依赖 PyTorch。它在 RTX 5090 上的实测数据，包括和官方 diffusers 流水线的对比、各精度档的耗时与显存峰值，都在 [MossInfer 1.0.0 性能报告](docs/records/2026-10-31-mossinfer-1.0.0-performance.md) 里。

## 文档

| 文档 | 内容 |
| --- | --- |
| [文档索引](docs/README.md) | 全部文档的阅读地图 |
| [Moss Bot 试用指南（下载即用）](docs/how-to/moss-bot.md) | `feat/moss-bot` 分支：快速启动、内置内核、双轨工具集与资料库、记忆、维护模式与远程 GPU |
| [安装 MossStudio 并生成第一张图](docs/how-to/setup.md) | 面向用户：安装、首次运行、之后在哪里改设置 |
| [Studio 节点画板](docs/reference/studio-node-board.md) | 画面、风格、放大、输入、连线、区域、配方 |
| [引擎与显卡](docs/reference/engines.md) | 引擎包的选择与安装、档位、远程主机 |
| [模型](docs/reference/models.md) | 模型目录、部件、LoRA |
| [架构](docs/reference/architecture.md) | 进程、窗口、路由、服务与存储 |
| [设计决策](docs/decisions/README.md) | 每个重要选择的记录（ADR） |
| [MossInfer 引擎](https://github.com/mossimage-cpp/mossimage.cpp) | 引擎源码、协议与发布包 |

## 开发

```bash
pnpm install
pnpm dev
```

需要 Node 22 与 pnpm 9，Go 1.27 只在改启动器时需要。检查命令、CI 分层、分支与提交规范见 [CONTRIBUTING.md](CONTRIBUTING.md)；给编码助手的规则在 [AGENTS.md](AGENTS.md)。

## 许可

代码以 [MIT](LICENSE) 发布。内置 Moss Bot 运行组件基于 [oh-my-pi](https://github.com/can1357/oh-my-pi)（MIT 许可），完整第三方开源声明见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。推理引擎 [MossInfer](https://github.com/mossimage-cpp/mossimage.cpp) 以 Apache-2.0 独立开源；MOSS-Image 权重与训练器遵循各自上游许可，本仓库不分发这些模型。

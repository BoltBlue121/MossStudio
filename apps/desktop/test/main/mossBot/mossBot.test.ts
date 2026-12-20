import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createCapabilityApprovalQueue } from '@main/agentHub/approvalQueue'
import { createBuiltinMainDispatcher } from '@main/capabilities'
import { paths } from '@main/lib/paths'
import {
  createBoard,
  deleteBoard,
  deleteStickyCard,
  importMossBotImage,
  listBoards,
  selectBoard,
  toggleStickyLink,
  upsertStickyCard,
} from '@main/mossBot/boardStore'
import { buildCapabilityDirectory, buildMossBotTools, capabilityWireName } from '@main/mossBot/capabilityBridge'
import {
  buildSkillDirectoryPrompt,
  deleteMossBotSkill,
  listMossBotSkills,
  readMossBotSkill,
  saveDistilledSkill,
  saveMossBotSkill,
  toggleMossBotSkill,
} from '@main/mossBot/skillStore'
import { deleteStickyTemplate, listStickyTemplates, saveStickyTemplate } from '@main/mossBot/templateStore'
import type { MossBotPermissionMode } from '@shared/mossBot'
import {
  appendMemoryLesson,
  appendMemoryProfileNote,
  consolidateMemoryDigest,
  forgetMemoryTopic,
  getMemoryOverview,
  recallMemory,
  saveMemoryProfile,
  saveMemoryTopic,
} from '@main/mossBot/memoryStore'
import {
  buildIsolatedOmpEnv,
  buildOmpRpcArgs,
  findOmpBinary,
  redactMossBotSecrets,
  renderOmpModelsYml,
  resolveMossBotModelDetailed,
} from '@main/mossBot/modelBridge'
import { saveProvider } from '@main/services/ai'
import { updateSettings } from '@main/services/settings'
import { useTempDataRoot } from '../../helpers/tempDir'

describe('Moss Bot model isolation and lockdown args', () => {
  it('renders zero-secret models.yml for ds1214 DeepSeek and all provider kinds', () => {
    const ds = renderOmpModelsYml({
      kind: 'openai',
      name: 'DS1214',
      baseUrl: 'https://api.deepseek.com',
      model: 'deepseek-flash',
    })
    expect(ds).toContain('baseUrl: "https://api.deepseek.com/v1"')
    expect(ds).toContain('apiKey: MOSS_BOT_API_KEY')
    expect(ds).toContain('requiresReasoningContentForToolCalls: true')
    expect(ds).not.toContain('sk-')

    const anthropic = renderOmpModelsYml({
      kind: 'anthropic',
      name: 'Claude',
      baseUrl: 'https://api.anthropic.com',
      model: 'claude-sonnet-4-5',
    })
    expect(anthropic).toContain('api: anthropic-messages')

    const gemini = renderOmpModelsYml({
      kind: 'gemini',
      name: 'Gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      model: 'gemini-2.5-flash',
    })
    expect(gemini).toContain('api: google-generative-ai')

    const ollama = renderOmpModelsYml({ kind: 'ollama', name: 'Local', baseUrl: 'http://127.0.0.1:11434', model: 'llama3.1' })
    expect(ollama).toContain('baseUrl: "http://127.0.0.1:11434/v1"')
  })

  it('strips ambient secrets and proxy URLs from isolated omp env, redacts secrets, and rejects untrusted binaries', () => {
    const dirs = { agentDir: '/iso/agent', homeDir: '/iso/home', tempDir: '/iso/tmp' }
    const env = buildIsolatedOmpEnv(dirs, 'secret-value', 'openai', {
      PATH: '/usr/bin',
      AWS_SECRET_ACCESS_KEY: 'must-not-leak',
      DSF_API_KEY: 'must-not-leak-either',
      HTTP_PROXY: 'http://user:pass@proxy.local:8080',
      HTTPS_PROXY: 'http://user:pass@proxy.local:8080',
    })
    expect(env.HOME).toBe('/iso/home')
    expect(env.USERPROFILE).toBe('/iso/home')
    expect(env.PI_CODING_AGENT_DIR).toBe('/iso/agent')
    expect(env.MOSS_BOT_API_KEY).toBe('secret-value')
    expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined()
    expect(env.DSF_API_KEY).toBeUndefined()
    expect(env.HTTP_PROXY).toBeUndefined()
    expect(env.HTTPS_PROXY).toBeUndefined()
    expect(() => buildIsolatedOmpEnv(dirs, '', 'openai', {})).toThrow(/API Key/)
    expect(buildIsolatedOmpEnv(dirs, '', 'ollama', {}).MOSS_BOT_API_KEY).toBe('ollama-local')

    // Reject credential-bearing provider URLs.
    expect(() =>
      renderOmpModelsYml({
        kind: 'openai',
        name: 'Bad',
        baseUrl: 'https://user:pass@api.example.com/v1',
        model: 'm',
      }),
    ).toThrow(/账号或密码/)

    // Reject arbitrary non-omp executables and network paths.
    expect(findOmpBinary(process.execPath)).toBeNull()
    expect(findOmpBinary('\\\\attacker\\share\\omp.exe')).toBeNull()

    // Redact canary secrets, auth headers, URL credentials, and query keys.
    const canary = 'canary-super-secret-998877'
    const sanitized = redactMossBotSecrets(
      `failed Bearer tok12345678 https://alice:pw@api.test/v1?api_key=xyz999 ${canary} sk-abcdef12345678`,
      canary,
    )
    expect(sanitized).not.toContain(canary)
    expect(sanitized).not.toContain('tok12345678')
    expect(sanitized).not.toContain('alice:pw')
    expect(sanitized).not.toContain('xyz999')
    expect(sanitized).not.toContain('sk-abcdef12345678')
  })

  it('locks down omp CLI flags so native bash/write/edit/extensions cannot bypass capabilities', () => {
    const args = buildOmpRpcArgs({
      providerKey: 'mossbot',
      modelId: 'deepseek-flash',
      sessionDir: '/iso/sessions/th_main',
      sessionId: '00000000-0000-4000-8000-000000000001',
      systemPrompt: 'hi',
    })
    for (const flag of [
      '--mode',
      'rpc',
      '--no-tools',
      '--no-extensions',
      '--no-skills',
      '--no-rules',
      '--no-context-files',
      '--no-prewalk',
      '--no-lsp',
      '--no-pty',
      '--no-title',
      '--no-ui',
    ]) {
      expect(args).toContain(flag)
    }
  })
})

describe('Moss Bot sticky-note boards, memory and capability bridge', () => {
  useTempDataRoot()

  it('manages boards, expandable sticky notes, links, and quarantines corrupted board JSON', async () => {
    const initial = listBoards()
    expect(initial.activeBoardId).toBe('board-main')

    const { card: note } = await upsertStickyCard({ kind: 'note', title: '构图灵感', body: '雨夜霓虹与反光积水', tone: 'accent' })
    const { card: prompt } = await upsertStickyCard({
      kind: 'prompt',
      title: '主画面配方',
      body: 'cinematic rain night street',
      expanded: true,
    })
    expect(note).not.toBeNull()
    expect(prompt).not.toBeNull()
    expect(prompt!.expanded).toBe(true)
    const linked = await toggleStickyLink(note!.id, prompt!.id, '参考')
    expect(linked.connected).toBe(true)
    expect(linked.board.links).toHaveLength(1)

    // Serialized concurrent card writes must not lose updates.
    await Promise.all([
      upsertStickyCard({ kind: 'note', title: '并发卡 1', body: 'one' }),
      upsertStickyCard({ kind: 'note', title: '并发卡 2', body: 'two' }),
      upsertStickyCard({ kind: 'note', title: '并发卡 3', body: 'three' }),
    ])
    expect(listBoards().board.cards.map((c) => c.title)).toEqual(expect.arrayContaining(['并发卡 1', '并发卡 2', '并发卡 3']))

    // Explicit unknown boardId fails instead of silently writing to the active board.
    await expect(upsertStickyCard({ kind: 'note', title: '错位卡' }, 'board-does-not-exist')).rejects.toThrow(/找不到这个画板/)

    const created = await createBoard('系列分镜')
    expect(created.boards).toHaveLength(2)
    await selectBoard('board-main')
    await deleteBoard(created.activeBoardId)
    expect(listBoards().boards).toHaveLength(1)

    await deleteStickyCard(note!.id)
    expect(listBoards().board.cards.some((c) => c.id === note!.id)).toBe(false)
    expect(listBoards().board.links).toHaveLength(0)

    // onlyIfExists prevents finishing workers from resurrecting deleted task cards.
    const resurrected = await upsertStickyCard({ id: 'task-deleted', kind: 'task', title: '已删任务' }, 'board-main', {
      onlyIfExists: true,
    })
    expect(resurrected.card).toBeNull()

    // Auto-create project-scoped boards idempotently, and allow sticky<->canvas links while rejecting two unknown ids.
    const projBoard = await selectBoard('proj-demo', '演示项目')
    expect(projBoard.activeBoardId).toBe('proj-demo')
    const { card: projSticky } = await upsertStickyCard({ kind: 'note', title: '跨层笔记', body: 'link me' }, 'proj-demo')
    expect((await toggleStickyLink(projSticky!.id, 'canvas-poster', '关联画面', 'proj-demo')).connected).toBe(true)
    await expect(toggleStickyLink('ghost-a', 'ghost-b', '无效', 'proj-demo')).rejects.toThrow(/找不到/)
    // Re-selecting with a different title never overwrites existing board cards.
    const reselected = await selectBoard('proj-demo', '不应覆盖')
    expect(reselected.board.cards.some((c) => c.id === projSticky!.id)).toBe(true)
    await selectBoard('board-main')
    await deleteBoard('proj-demo')

    writeFileSync(join(paths.mossBotBoards(), 'board-main.json'), '{not-json', 'utf8')
    expect(listBoards().board.cards).toEqual([])
    await expect(importMossBotImage('\\\\attacker\\share\\x.png')).rejects.toThrow(/网络位置/)
  })

  it('persists collision-free Chinese/mixed topic memories, preserves user profile on append, and fails closed on missing dedicated provider', async () => {
    await saveMemoryProfile('用户手写偏好：清爽平涂')
    await appendMemoryProfileNote('常用 1024×1536 竖图')
    expect(getMemoryOverview().profile).toContain('用户手写偏好：清爽平涂')
    expect(getMemoryOverview().profile).toContain('常用 1024×1536 竖图')

    // Distinct mixed-language titles must never collide onto the same slug.
    const a = await saveMemoryTopic({ title: '角色A', content: '银白长发' })
    const b = await saveMemoryTopic({ title: '场景A', content: '海边夕阳' })
    expect(a.topic.slug).not.toBe(b.topic.slug)
    expect(getMemoryOverview().topics).toHaveLength(2)
    const hits = recallMemory('海边夕阳')
    expect(hits[0]?.title).toBe('场景A')
    await forgetMemoryTopic(a.topic.slug)
    await forgetMemoryTopic(b.topic.slug)
    expect(getMemoryOverview().topics).toHaveLength(0)

    // Missing dedicated provider fails closed instead of silently redirecting to languageProviderId.
    const mainProvider = saveProvider({
      name: 'Main',
      kind: 'openai',
      baseUrl: 'https://api.example.com/v1',
      model: 'gpt-4o',
      apiKey: 'k-main',
    })
    const res = resolveMossBotModelDetailed({ languageProviderId: mainProvider.id, mossBotProviderId: 'deleted-dedicated-id' })
    expect(res.resolved).toBeNull()
    expect(res.missingDedicatedId).toBe('deleted-dedicated-id')
  })

  it('bridges all normal-mode capabilities under moss-bot source, blocks autonomous route hijacks, and isolates approvals', async () => {
    updateSettings({ mossBotEnabled: true, externalAgentsEnabled: false, externalImageEditEnabled: true })
    const dispatcher = createBuiltinMainDispatcher()
    const runInRenderer = vi.fn(async () => ({ ok: true, content: JSON.stringify({ created: true }) }))
    const built = buildMossBotTools({
      dispatcher,
      threadId: 'th_main',
      role: 'concierge',
      runInRenderer,
      onBoardChanged: vi.fn(),
      onMemoryChanged: vi.fn(),
    })

    // Includes normal-mode capabilities (including external image edit when mossBotEnabled + externalImageEditEnabled are on)
    expect(built.tools.some((t) => t.name === capabilityWireName('studio.cards.create'))).toBe(true)
    expect(built.tools.some((t) => t.name === capabilityWireName('library.assets.list'))).toBe(true)
    expect(built.tools.some((t) => t.name === capabilityWireName('models.catalog.installed'))).toBe(true)
    expect(built.tools.some((t) => t.name === capabilityWireName('manga.series.list'))).toBe(true)
    expect(built.tools.some((t) => t.name === capabilityWireName('image.edit.run'))).toBe(true)
    expect(built.tools.some((t) => t.name === 'moss_bot_sticky_upsert')).toBe(true)
    expect(built.tools.some((t) => t.name === 'moss_bot_template_list')).toBe(true)
    expect(built.tools.some((t) => t.name === 'moss_bot_template_save')).toBe(true)
    // Every enabled capability must use loadMode='essential' so omp under --no-tools exposes all of them directly.
    expect(built.tools.every((t) => t.loadMode === 'essential')).toBe(true)
    // Capability directory accurately flags disabled remote/worker hosts so the model never confuses them with sub-agents.
    expect(built.capabilityDirectory).toContain('远程主机')
    expect(built.capabilityDirectory).toContain('Worker 远程主机')
    expect(built.capabilityDirectory).toContain('当前关闭')
    // External Agents still cannot see image.edit while externalAgentsEnabled is off.
    expect(dispatcher.list({ profile: 'atomic', source: 'external-agent' }).actions.some((a) => a.id === 'image.edit.run')).toBe(false)

    // Enabling remoteHostsEnabled + workerHostsEnabled exposes remote.hosts tools & updates capability directory.
    updateSettings({ remoteHostsEnabled: true, workerHostsEnabled: true, gbcEnabled: true, trainingEnabled: true })
    const allEnabled = buildMossBotTools({
      dispatcher,
      threadId: 'th_main',
      role: 'concierge',
      runInRenderer,
      onBoardChanged: vi.fn(),
      onMemoryChanged: vi.fn(),
      dispatchWorker: vi.fn(async () => ({ dispatched: true })),
      readWorkerStatus: vi.fn(() => ({ workers: [] })),
    })
    expect(allEnabled.tools.some((t) => t.name === capabilityWireName('remote.hosts.list'))).toBe(true)
    expect(allEnabled.tools.some((t) => t.name === capabilityWireName('studio.gbc.status'))).toBe(true)
    expect(allEnabled.tools.some((t) => t.name === capabilityWireName('training.projects.list'))).toBe(true)
    expect(allEnabled.tools.some((t) => t.name === 'moss_bot_delegate_task')).toBe(true)
    expect(allEnabled.tools.some((t) => t.name === 'moss_bot_delegate_status')).toBe(true)
    expect(allEnabled.tools.some((t) => t.name.includes('moss_bot_worker_'))).toBe(false)
    expect(buildCapabilityDirectory(dispatcher, { remoteHostsEnabled: true, workerHostsEnabled: false })).toContain(
      '子开关「Worker 远程主机」当前关闭',
    )
    expect(allEnabled.capabilityDirectory).toContain('远程主机与 Worker 远程主机均已开启')

    // Custom sticky cards and custom templates persist cleanly and protect built-in templates.
    const builtinCount = listStickyTemplates().length
    expect(builtinCount).toBeGreaterThanOrEqual(4)
    const savedTpl = await saveStickyTemplate({
      name: '世界观词条',
      badge: '世界观',
      tone: 'warn',
      fields: [{ label: '时代背景' }, { label: '核心规则', multiline: true }],
    })
    expect(savedTpl.templates).toHaveLength(builtinCount + 1)
    await expect(deleteStickyTemplate('tpl-character')).rejects.toThrow(/内置模板/)
    const customUpsert = allEnabled.tools.find((t) => t.name === 'moss_bot_sticky_upsert')!
    await customUpsert.execute(
      {
        kind: 'custom',
        badge: '角色卡',
        title: '雾港领航员',
        fields: [{ id: 'f1', label: '发色', value: '深蓝短发' }],
      },
      { toolCallId: 'c-custom', signal: new AbortController().signal, sendUpdate: () => undefined },
    )
    const createdCustom = listBoards().board.cards.find((c) => c.title === '雾港领航员')
    expect(createdCustom?.kind).toBe('custom')
    expect(createdCustom?.badge).toBe('角色卡')
    expect(createdCustom?.fields?.[0]?.value).toBe('深蓝短发')
    expect((await deleteStickyTemplate(savedTpl.template.id)).length).toBe(builtinCount)

    // Autonomous window focus/route switch via system.window.focus fails with isError=true for moss-bot.
    const focusTool = built.tools.find((t) => t.name === capabilityWireName('system.window.focus'))!
    const focusOutcome = await focusTool.execute(
      { route: '/studio' },
      { toolCallId: 'c1', signal: new AbortController().signal, sendUpdate: () => undefined },
    )
    expect(typeof focusOutcome).toBe('object')
    expect((focusOutcome as { isError?: boolean }).isError).toBe(true)
    const focusNoRoute = await focusTool.execute(
      {},
      { toolCallId: 'c2', signal: new AbortController().signal, sendUpdate: () => undefined },
    )
    expect((focusNoRoute as { isError?: boolean }).isError).toBe(true)

    // Scoped approval queue: clearing external-agent never rejects moss-bot approvals.
    const queue = createCapabilityApprovalQueue({ emit: vi.fn() })
    const extPromise = queue.requestApproval({
      actionId: 'studio.projects.delete',
      packId: 'studio.projects',
      title: '删除项目',
      summary: 'ext',
      argsPreview: '{}',
      source: 'external-agent',
    })
    const botPromise = queue.requestApproval({
      actionId: 'studio.projects.delete',
      packId: 'studio.projects',
      title: '删除项目',
      summary: 'bot',
      argsPreview: '{}',
      source: 'moss-bot',
    })
    queue.clear('external-agent')
    expect(await extPromise).toBe(false)
    expect(queue.listPending('moss-bot')).toHaveLength(1)
    expect(queue.resolve(queue.listPending('moss-bot')[0]!.id, 'approve', ['external-agent'])).toBe(false)
    expect(queue.resolve(queue.listPending('moss-bot')[0]!.id, 'approve', ['moss-bot'])).toBe(true)
    expect(await botPromise).toBe(true)
  })

  it('manages built-in MOSS/Moss Bot skills and isolated custom skills with progressive loading', async () => {
    const dispatcher = createBuiltinMainDispatcher()
    const initial = listMossBotSkills(dispatcher)
    expect(initial.map((s) => s.slug)).toEqual(
      expect.arrayContaining([
        'moss-promptcraft',
        'moss-layout-design',
        'moss-studio-tools',
        'moss-bot-board-craft',
        'moss-bot-review-loop',
      ]),
    )
    expect(readMossBotSkill('moss-promptcraft', dispatcher)?.content).toContain('Macro -> Micro')
    expect(buildSkillDirectoryPrompt(dispatcher)).toContain('moss-promptcraft')

    // Toggling off hides a built-in skill from directory and blocks tool reads.
    await toggleMossBotSkill('moss-promptcraft', false, dispatcher)
    expect(buildSkillDirectoryPrompt(dispatcher)).not.toContain('moss-promptcraft')

    const built = buildMossBotTools({
      dispatcher,
      threadId: 'th_main',
      role: 'concierge',
      runInRenderer: vi.fn(async () => ({ ok: true, content: '{}' })),
      onBoardChanged: vi.fn(),
      onMemoryChanged: vi.fn(),
    })
    const readTool = built.tools.find((t) => t.name === 'moss_bot_skill_read')!
    const disabledRead = await readTool.execute(
      { slug: 'moss-promptcraft' },
      { toolCallId: 's1', signal: new AbortController().signal, sendUpdate: () => undefined },
    )
    expect((disabledRead as { isError?: boolean }).isError).toBe(true)

    await toggleMossBotSkill('moss-promptcraft', true, dispatcher)
    const enabledRead = await readTool.execute(
      { slug: 'moss-promptcraft' },
      { toolCallId: 's2', signal: new AbortController().signal, sendUpdate: () => undefined },
    )
    expect(typeof enabledRead).toBe('string')
    expect(String(enabledRead)).toContain('MOSS Promptcraft Skill')

    // Distilled draft skills require real memory provenance, start disabled, and only enter prompt once enabled.
    await saveMemoryProfile('偏爱清爽二次元平涂与暖橙路灯')
    const { lesson } = await appendMemoryLesson({ summary: '雨夜画面避免过度糊化背景霓虹', context: '首轮审片' })
    expect(consolidateMemoryDigest().digest).toContain(lesson.id)
    await expect(
      saveDistilledSkill(
        {
          name: '伪造来源技能',
          description: '不应通过',
          content: '# bad',
          derivedFrom: ['topic:nonexistent-slug'],
          evidenceSummary: 'bad provenance',
        },
        dispatcher,
      ),
    ).rejects.toThrow(/来源/)
    // Mixed valid + invalid provenance must also be rejected (never silently filtered).
    await expect(
      saveDistilledSkill(
        {
          name: '混合伪造来源',
          description: '不应通过',
          content: '# bad',
          derivedFrom: ['profile', 'topic:nonexistent-slug'],
          evidenceSummary: 'mixed provenance',
        },
        dispatcher,
      ),
    ).rejects.toThrow(/来源/)

    // Refuse overwriting an existing enabled skill via distillation.
    const existingCustom = await saveMossBotSkill(
      { name: '已有启用技能', description: '自定义', content: '# custom', enabled: true },
      dispatcher,
    )
    await expect(
      saveDistilledSkill(
        {
          slug: existingCustom.skill.slug,
          name: '已有启用技能',
          description: '不应覆盖',
          content: '# hijacked',
          derivedFrom: ['profile'],
          evidenceSummary: 'overwrite attempt',
        },
        dispatcher,
      ),
    ).rejects.toThrow(/已存在/)
    await deleteMossBotSkill(existingCustom.skill.slug, dispatcher)

    let perm: MossBotPermissionMode = 'readonly'
    const distilledApprovals: string[] = []
    let approveDistill = false
    const distillTools = buildMossBotTools({
      dispatcher,
      threadId: 'th_main',
      role: 'concierge',
      getPermissionMode: () => perm,
      requestApproval: async (req) => {
        distilledApprovals.push(req.actionId)
        return approveDistill
      },
      runInRenderer: vi.fn(async () => ({ ok: true, content: '{}' })),
      onBoardChanged: vi.fn(),
      onMemoryChanged: vi.fn(),
    })
    const lessonTool = distillTools.tools.find((t) => t.name === 'moss_bot_memory_record_lesson')!
    const distillTool = distillTools.tools.find((t) => t.name === 'moss_bot_skill_distill')!
    const toolCtx = () => ({ toolCallId: 'd1', signal: new AbortController().signal, sendUpdate: () => undefined })

    expect(((await lessonTool.execute({ summary: '被只读拦截' }, toolCtx())) as { isError?: boolean }).isError).toBe(true)
    expect(
      (
        (await distillTool.execute(
          {
            name: '雨夜平涂草稿',
            description: '从记忆提炼',
            content: '# 草稿',
            derivedFrom: ['profile', `lesson:${lesson.id}`],
            evidenceSummary: '来自画像与首轮审片经验',
          },
          toolCtx(),
        )) as { isError?: boolean }
      ).isError,
    ).toBe(true)

    perm = 'confirm'
    approveDistill = false
    expect(
      (
        (await distillTool.execute(
          {
            name: '雨夜平涂草稿',
            description: '从记忆提炼',
            content: '# 草稿',
            derivedFrom: ['profile', `lesson:${lesson.id}`],
            evidenceSummary: '来自画像与首轮审片经验',
          },
          toolCtx(),
        )) as { isError?: boolean }
      ).isError,
    ).toBe(true)
    expect(distilledApprovals).toContain('moss_bot.skill.distill')

    approveDistill = true
    const distilledRaw = await distillTool.execute(
      {
        name: '雨夜平涂草稿',
        description: '从记忆提炼',
        content: '# 雨夜平涂\n保留背景霓虹轮廓',
        derivedFrom: ['profile', `lesson:${lesson.id}`],
        evidenceSummary: '来自画像与首轮审片经验',
      },
      toolCtx(),
    )
    const distilledJson = JSON.parse(String(distilledRaw)) as { draft: boolean; skill: { slug: string; enabled: boolean; source: string } }
    expect(distilledJson.draft).toBe(true)
    expect(distilledJson.skill.enabled).toBe(false)
    expect(distilledJson.skill.source).toBe('distilled')
    expect(buildSkillDirectoryPrompt(dispatcher)).not.toContain(distilledJson.skill.slug)

    await toggleMossBotSkill(distilledJson.skill.slug, true, dispatcher)
    expect(buildSkillDirectoryPrompt(dispatcher)).toContain(distilledJson.skill.slug)
    await deleteMossBotSkill(distilledJson.skill.slug, dispatcher)

    // Custom skills save, collide-free with Chinese names, and cannot overwrite or delete built-in skills.
    await expect(deleteMossBotSkill('moss-promptcraft', dispatcher)).rejects.toThrow(/内置技能/)
    await expect(saveMossBotSkill({ slug: 'moss-promptcraft', name: 'x', description: 'y', content: 'z' }, dispatcher)).rejects.toThrow(
      /内置技能/,
    )
    const saved = await saveMossBotSkill(
      { name: '雨夜赛璐璐规范', description: '雨夜高对比平涂规则', content: '# 规范\n冷蓝主光+暖橙点缀' },
      dispatcher,
    )
    expect(listMossBotSkills(dispatcher).some((s) => s.slug === saved.skill.slug)).toBe(true)
    await deleteMossBotSkill(saved.skill.slug, dispatcher)
    expect(listMossBotSkills(dispatcher).some((s) => s.slug === saved.skill.slug)).toBe(false)
  })

  it('enforces readonly, plan, confirm, and auto permission modes in the main process without bypassing policyFloor', async () => {
    updateSettings({ mossBotEnabled: true, externalAgentsEnabled: false })
    const dispatcher = createBuiltinMainDispatcher()
    let mode: MossBotPermissionMode = 'readonly'
    const approvals: string[] = []
    let nextApprove = false
    const requestApproval = vi.fn(async (req: { actionId: string }) => {
      approvals.push(req.actionId)
      return nextApprove
    })
    dispatcher.requestApproval = requestApproval
    const runInRenderer = vi.fn(async () => ({ ok: true, content: JSON.stringify({ ok: true }) }))

    const built = buildMossBotTools({
      dispatcher,
      threadId: 'th_main',
      role: 'concierge',
      getPermissionMode: () => mode,
      requestApproval,
      runInRenderer,
      onBoardChanged: vi.fn(),
      onMemoryChanged: vi.fn(),
    })

    const ctx = () => ({ toolCallId: 'c-perm', signal: new AbortController().signal, sendUpdate: () => undefined })
    const createCardTool = built.tools.find((t) => t.name === capabilityWireName('studio.cards.create'))!
    const deleteProjectTool = built.tools.find((t) => t.name === capabilityWireName('studio.projects.delete'))!
    const stickyUpsertTool = built.tools.find((t) => t.name === 'moss_bot_sticky_upsert')!
    const boardInspectTool = built.tools.find((t) => t.name === 'moss_bot_board_inspect')!

    // 1. readonly: reads succeed; both Studio mutations and native writes are blocked.
    expect(typeof (await boardInspectTool.execute({}, ctx()))).toBe('string')
    expect(((await createCardTool.execute({}, ctx())) as { isError?: boolean }).isError).toBe(true)
    expect(((await stickyUpsertTool.execute({ kind: 'note', title: '被拦截' }, ctx())) as { isError?: boolean }).isError).toBe(true)
    expect(runInRenderer).not.toHaveBeenCalled()

    // 2. plan: sticky notes work, while Studio mutations return dry-run proposals (`mode: 'advanced'`) without running in renderer.
    mode = 'plan'
    const stickyInPlan = await stickyUpsertTool.execute({ kind: 'note', title: '方案卡' }, ctx())
    expect(typeof stickyInPlan).toBe('string')
    const studioPlan = (await createCardTool.execute({}, ctx())) as { content: string; isError?: boolean }
    expect(studioPlan.isError).toBe(false)
    expect(studioPlan.content).toContain('"proposed"')
    expect(runInRenderer).not.toHaveBeenCalled()

    // 3. confirm: mutating auto-floor Studio writes and native writes ask for approval; reject blocks, approve executes.
    mode = 'confirm'
    nextApprove = false
    expect(((await createCardTool.execute({}, ctx())) as { isError?: boolean }).isError).toBe(true)
    expect(((await stickyUpsertTool.execute({ kind: 'note', title: '需确认卡' }, ctx())) as { isError?: boolean }).isError).toBe(true)
    expect(approvals).toEqual(['studio.cards.create', 'moss_bot.sticky.upsert'])
    expect(runInRenderer).not.toHaveBeenCalled()

    nextApprove = true
    const approvedStudio = (await createCardTool.execute({}, ctx())) as { isError?: boolean }
    expect(approvedStudio.isError).toBe(false)
    expect(runInRenderer).toHaveBeenCalledTimes(1)

    // 4. auto: policyFloor='auto' runs without approval, while policyFloor='approval' STILL enforces approval!
    mode = 'auto'
    approvals.length = 0
    nextApprove = false
    const autoStudio = (await createCardTool.execute({}, ctx())) as { isError?: boolean }
    expect(autoStudio.isError).toBe(false)
    expect(approvals).toEqual([])
    const blockedDelete = (await deleteProjectTool.execute({ id: 'p-1' }, ctx())) as { isError?: boolean }
    expect(blockedDelete.isError).toBe(true)
    expect(approvals).toEqual(['studio.projects.delete'])
  })
})

import { ChevronDown, Search } from 'lucide-react'
import { useMemo, useState } from 'react'
import type {
  MossBotMemoryLesson,
  MossBotMemoryLessonStatus,
  MossBotMemoryOverview,
  MossBotMemoryScope,
  MossBotMemoryTopic,
} from '@shared/mossBot'
import { Notice } from '../../components/common/Notice'
import { Button, ConfirmDialog, EmptyState, Field, Input, Pill, Textarea, cn } from '../../components/ui'

type MemoryTab = 'all' | 'profile' | 'topics' | 'lessons'
type LessonStatusFilter = 'active' | 'promoted' | 'archived' | 'all'

const FILTER_TABS: Array<{ value: MemoryTab; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'profile', label: '资料' },
  { value: 'topics', label: '主题' },
  { value: 'lessons', label: '经验' },
]

const STATUS_FILTERS: Array<{ value: LessonStatusFilter; label: string }> = [
  { value: 'active', label: '活跃' },
  { value: 'promoted', label: '已提升' },
  { value: 'archived', label: '已归档' },
  { value: 'all', label: '全部' },
]

const STATUS_PILL: Record<MossBotMemoryLessonStatus, { tone: 'neutral' | 'ok' | 'warn'; label: string }> = {
  active: { tone: 'neutral', label: '活跃' },
  promoted: { tone: 'ok', label: '已提升' },
  archived: { tone: 'warn', label: '已归档' },
}

const CANONICAL_TOPIC_TEMPLATE = ['## 现行规范', '', '## 适用场景', '', '## 踩坑教训', '', '## 更正记录', ''].join('\n')

export interface MossBotMemoryPanelProps {
  memory: MossBotMemoryOverview
  activeProjectId?: string
  activeProjectName?: string
  onSaveProfile: (profile: string) => Promise<void>
  onSaveProjectSummary?: (projectId: string, summary: string) => Promise<void>
  onSaveTopic: (input: { slug?: string; title: string; content: string; scope?: MossBotMemoryScope; projectId?: string }) => Promise<void>
  onForgetTopic: (slug: string, options?: { scope?: MossBotMemoryScope; projectId?: string }) => Promise<void>
  onAddLesson: (input: {
    summary: string
    context?: string
    scope?: MossBotMemoryScope
    projectId?: string
    tags?: string[]
  }) => Promise<void>
  onUpdateLesson: (input: {
    id: string
    summary?: string
    context?: string
    scope?: MossBotMemoryScope
    projectId?: string
    status?: MossBotMemoryLessonStatus
    expectedRevision?: string
  }) => Promise<void>
  onDeleteLesson: (id: string, options?: { scope?: MossBotMemoryScope; projectId?: string }) => Promise<void>
  onDistillFromMemory?: () => void
}

/** 320px-clean tiered memory editor (L2 current project vs L3/L4 global shared) inside Left Sidebar. */
export function MossBotMemoryPanel({
  memory,
  activeProjectId,
  activeProjectName,
  onSaveProfile,
  onSaveProjectSummary,
  onSaveTopic,
  onForgetTopic,
  onAddLesson,
  onUpdateLesson,
  onDeleteLesson,
  onDistillFromMemory,
}: MossBotMemoryPanelProps): React.JSX.Element {
  const hasProject = Boolean(activeProjectId)
  const [scope, setScope] = useState<MossBotMemoryScope>(hasProject ? 'project' : 'global')
  const effectiveScope: MossBotMemoryScope = scope === 'project' && hasProject ? 'project' : 'global'
  const effectiveProjectId = effectiveScope === 'project' ? activeProjectId : undefined

  const [profile, setProfile] = useState(memory.profile)
  const [syncedProfile, setSyncedProfile] = useState(memory.profile)
  const [remoteProfileConflict, setRemoteProfileConflict] = useState<string | null>(null)
  if (memory.profile !== syncedProfile) {
    const profileDirty = profile !== syncedProfile
    setSyncedProfile(memory.profile)
    if (!profileDirty) {
      setProfile(memory.profile)
      if (remoteProfileConflict !== null) setRemoteProfileConflict(null)
    } else if (memory.profile !== profile) {
      setRemoteProfileConflict(memory.profile)
    } else {
      setRemoteProfileConflict(null)
    }
  }

  const incomingSummary = memory.projectSummary ?? ''
  const incomingSummaryProject = memory.activeProjectId ?? ''
  const [projectSummary, setProjectSummary] = useState(incomingSummary)
  const [syncedSummaryProject, setSyncedSummaryProject] = useState(incomingSummaryProject)
  const [syncedSummaryText, setSyncedSummaryText] = useState(incomingSummary)
  const [remoteSummaryConflict, setRemoteSummaryConflict] = useState<string | null>(null)
  if (incomingSummaryProject !== syncedSummaryProject) {
    setSyncedSummaryProject(incomingSummaryProject)
    setSyncedSummaryText(incomingSummary)
    setProjectSummary(incomingSummary)
    if (remoteSummaryConflict !== null) setRemoteSummaryConflict(null)
  } else if (incomingSummary !== syncedSummaryText) {
    const summaryDirty = projectSummary !== syncedSummaryText
    setSyncedSummaryText(incomingSummary)
    if (!summaryDirty) {
      setProjectSummary(incomingSummary)
      if (remoteSummaryConflict !== null) setRemoteSummaryConflict(null)
    } else if (incomingSummary !== projectSummary) {
      setRemoteSummaryConflict(incomingSummary)
    } else {
      setRemoteSummaryConflict(null)
    }
  }

  const [query, setQuery] = useState('')
  const [tab, setTab] = useState<MemoryTab>('all')
  const [statusFilter, setStatusFilter] = useState<LessonStatusFilter>('active')
  const [expandedTopicSlug, setExpandedTopicSlug] = useState<string | null>(null)
  const [editingSlug, setEditingSlug] = useState<string | undefined>(undefined)
  const [topicTitle, setTopicTitle] = useState('')
  const [topicContent, setTopicContent] = useState('')
  const [editingLessonId, setEditingLessonId] = useState<string | undefined>(undefined)
  const [lessonSummary, setLessonSummary] = useState('')
  const [lessonContext, setLessonContext] = useState('')
  const [syncedLessonBase, setSyncedLessonBase] = useState<{ id: string; summary: string; context: string } | null>(null)
  const [remoteLessonConflict, setRemoteLessonConflict] = useState<{ summary: string; context: string } | null>(null)
  const [savingProfile, setSavingProfile] = useState(false)
  const [savingSummary, setSavingSummary] = useState(false)
  const [savingTopic, setSavingTopic] = useState(false)
  const [savingLesson, setSavingLesson] = useState(false)
  const [confirmClearProfile, setConfirmClearProfile] = useState(false)
  const [forgettingTopic, setForgettingTopic] = useState<MossBotMemoryTopic | null>(null)
  const [forgettingLesson, setForgettingLesson] = useState<MossBotMemoryLesson | null>(null)

  const scopedTopics = useMemo(
    () => (effectiveScope === 'project' ? (memory.projectTopics ?? []) : memory.topics),
    [effectiveScope, memory.projectTopics, memory.topics],
  )
  const scopedLessons = useMemo(
    () => (effectiveScope === 'project' ? (memory.projectLessons ?? []) : (memory.lessons ?? [])),
    [effectiveScope, memory.lessons, memory.projectLessons],
  )

  if (editingLessonId && syncedLessonBase && syncedLessonBase.id === editingLessonId) {
    const incomingLesson = scopedLessons.find((item) => item.id === editingLessonId)
    const incomingText = incomingLesson?.summary ?? ''
    const incomingCtx = incomingLesson?.context ?? ''
    if (incomingLesson && (incomingText !== syncedLessonBase.summary || incomingCtx !== syncedLessonBase.context)) {
      const lessonDirty = lessonSummary !== syncedLessonBase.summary || lessonContext !== syncedLessonBase.context
      setSyncedLessonBase({ id: editingLessonId, summary: incomingText, context: incomingCtx })
      if (!lessonDirty) {
        setLessonSummary(incomingText)
        setLessonContext(incomingCtx)
        if (remoteLessonConflict !== null) setRemoteLessonConflict(null)
      } else if (incomingText !== lessonSummary || incomingCtx !== lessonContext) {
        setRemoteLessonConflict({ summary: incomingText, context: incomingCtx })
      } else {
        setRemoteLessonConflict(null)
      }
    }
  }

  const q = query.trim().toLowerCase()
  const profileMatches =
    effectiveScope === 'global' && (!q || memory.profile.toLowerCase().includes(q) || '个人资料'.includes(q) || '创作画像'.includes(q))
  const filteredTopics = useMemo(
    () => (q ? scopedTopics.filter((t) => `${t.title}\n${t.slug}\n${t.content}`.toLowerCase().includes(q)) : scopedTopics),
    [q, scopedTopics],
  )
  const filteredLessons = useMemo(
    () =>
      scopedLessons.filter((l) => {
        const status = l.status ?? 'active'
        if (statusFilter !== 'all' && status !== statusFilter) return false
        if (!q) return true
        return `${l.summary}\n${l.context ?? ''}\n${(l.tags ?? []).join(' ')}\n${l.id}`.toLowerCase().includes(q)
      }),
    [q, scopedLessons, statusFilter],
  )

  const hasProfile = Boolean(memory.profile.trim())
  const hasMemoryContent = hasProfile || memory.topics.length > 0 || (memory.lessons?.length ?? 0) > 0
  const showProfile = effectiveScope === 'global' && (tab === 'all' || tab === 'profile')
  const showProjectSummary = effectiveScope === 'project' && (tab === 'all' || tab === 'profile')
  const showTopics = tab === 'all' || tab === 'topics'
  const showLessons = tab === 'all' || tab === 'lessons'
  const totalActiveLessons =
    (memory.lessons ?? []).filter((l) => (l.status ?? 'active') === 'active').length +
    (memory.projectLessons ?? []).filter((l) => (l.status ?? 'active') === 'active').length
  const totalCount = (effectiveScope === 'global' && hasProfile ? 1 : 0) + scopedTopics.length + scopedLessons.length
  const matchCount = (profileMatches && hasProfile ? 1 : 0) + filteredTopics.length + filteredLessons.length

  return (
    <div className="flex min-w-0 flex-col gap-3 p-3" data-left-panel="memory">
      <div className="flex flex-col gap-1">
        <span className="text-control font-semibold text-ink">分层记忆</span>
        <span className="text-micro text-ink-2">
          {effectiveScope === 'project'
            ? `L2 项目隔离 · 仅「${activeProjectName || activeProjectId}」生效`
            : 'L3/L4 全局共享 · 所有项目默认引用'}
        </span>
      </div>

      {/* Scope Switcher: Current Project vs Global Shared */}
      <div className="grid grid-cols-2 gap-1 rounded-xl bg-well p-1" role="tablist" aria-label="记忆作用域">
        <button
          type="button"
          role="tab"
          disabled={!hasProject}
          aria-selected={effectiveScope === 'project'}
          data-memory-scope="project"
          onClick={() => {
            setScope('project')
            setEditingSlug(undefined)
            setEditingLessonId(undefined)
          }}
          className={cn(
            'rounded-lg px-2 py-1 text-caption transition-colors disabled:opacity-40',
            effectiveScope === 'project' ? 'bg-surface font-medium text-ink shadow-float' : 'text-ink-2 hover:text-ink',
          )}
        >
          当前项目
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={effectiveScope === 'global'}
          data-memory-scope="global"
          onClick={() => {
            setScope('global')
            setEditingSlug(undefined)
            setEditingLessonId(undefined)
          }}
          className={cn(
            'rounded-lg px-2 py-1 text-caption transition-colors',
            effectiveScope === 'global' ? 'bg-surface font-medium text-ink shadow-float' : 'text-ink-2 hover:text-ink',
          )}
        >
          全局共享
        </button>
      </div>

      {memory.consolidationHint || totalActiveLessons >= 15 ? (
        <Notice tone="info" title={`活跃经验已达 ${totalActiveLessons} 条`}>
          建议在聊天底部开启「维护模式」将高频经验提升为主题或提炼为技能草稿，并归档旧记录。
        </Notice>
      ) : null}

      <div className="flex flex-col gap-2 rounded-xl bg-well p-2.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-micro text-ink-2" data-memory-stats>
          <span className="font-medium text-ink">{q ? `匹配 ${matchCount} / ${totalCount} 条` : `共 ${totalCount} 条`}</span>
          {effectiveScope === 'global' ? <span>资料 {hasProfile ? '已填' : '空'}</span> : null}
          <span>主题 {scopedTopics.length}</span>
          <span>经验 {scopedLessons.length}</span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {onDistillFromMemory && hasMemoryContent ? (
            <Button size="xs" tone="secondary" data-moss-bot-memory-distill-btn onClick={onDistillFromMemory}>
              提炼为技能
            </Button>
          ) : null}
        </div>
      </div>

      <div className="flex items-center gap-1.5">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-ink-3" strokeWidth={1.6} />
          <Input
            aria-label="搜索全局记忆"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={effectiveScope === 'project' ? '搜索本项目主题或经验…' : '搜索画像、主题或经验…'}
            className="pl-8"
            data-memory-search
          />
        </div>
        {query ? (
          <Button size="xs" tone="ghost" onClick={() => setQuery('')} data-memory-search-clear>
            清除
          </Button>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label="记忆分类筛选">
        {FILTER_TABS.filter((item) => effectiveScope === 'global' || item.value !== 'profile').map((item) => (
          <button
            key={item.value}
            type="button"
            role="tab"
            aria-selected={tab === item.value}
            data-memory-tab={item.value}
            onClick={() => setTab(item.value)}
            className={cn(
              'rounded-lg px-2 py-1 text-caption transition-colors',
              tab === item.value ? 'bg-accent-soft font-medium text-ink' : 'bg-well text-ink-2 hover:bg-well-hover hover:text-ink',
            )}
          >
            {item.label}
          </button>
        ))}
      </div>

      {showProjectSummary && activeProjectId && onSaveProjectSummary ? (
        <section className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-caption font-medium text-ink">项目摘要</span>
            <Button
              size="xs"
              tone="secondary"
              disabled={savingSummary || memory.activeProjectId !== activeProjectId}
              title={memory.activeProjectId !== activeProjectId ? '正在同步当前项目记忆，请稍候…' : undefined}
              onClick={() => {
                setSavingSummary(true)
                void onSaveProjectSummary(activeProjectId, projectSummary).finally(() => setSavingSummary(false))
              }}
            >
              保存摘要
            </Button>
          </div>
          {remoteSummaryConflict !== null ? (
            <Notice tone="warn" title="项目摘要已被外部更新" data-memory-summary-conflict>
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <Button
                  size="xs"
                  tone="secondary"
                  data-memory-summary-accept-remote
                  onClick={() => {
                    setProjectSummary(remoteSummaryConflict)
                    setRemoteSummaryConflict(null)
                  }}
                >
                  采用最新
                </Button>
                <Button size="xs" tone="ghost" data-memory-summary-keep-draft onClick={() => setRemoteSummaryConflict(null)}>
                  保留我的草稿
                </Button>
              </div>
            </Notice>
          ) : null}
          <Textarea
            aria-label="项目记忆摘要"
            rows={2}
            value={projectSummary}
            onChange={(event) => setProjectSummary(event.target.value)}
            placeholder="一句话概括本项目风格、主角色与当前阶段…"
          />
        </section>
      ) : null}

      {showProfile ? (
        <section className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-caption font-medium text-ink">个人资料</span>
            <div className="flex items-center gap-1">
              {hasProfile ? (
                <Button size="xs" tone="ghost-danger" onClick={() => setConfirmClearProfile(true)}>
                  清空
                </Button>
              ) : null}
              <Button
                size="xs"
                tone="secondary"
                disabled={savingProfile}
                onClick={() => {
                  setSavingProfile(true)
                  void onSaveProfile(profile).finally(() => setSavingProfile(false))
                }}
              >
                保存资料
              </Button>
            </div>
          </div>
          {remoteProfileConflict !== null ? (
            <Notice tone="warn" title="个人资料已被外部更新" data-memory-profile-conflict>
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <Button
                  size="xs"
                  tone="secondary"
                  data-memory-profile-accept-remote
                  onClick={() => {
                    setProfile(remoteProfileConflict)
                    setRemoteProfileConflict(null)
                  }}
                >
                  采用最新
                </Button>
                <Button size="xs" tone="ghost" data-memory-profile-keep-draft onClick={() => setRemoteProfileConflict(null)}>
                  保留我的草稿
                </Button>
              </div>
            </Notice>
          ) : null}
          {!profileMatches && q ? (
            <p className="rounded-lg bg-well px-2.5 py-2 text-caption text-ink-2">个人资料未命中搜索词</p>
          ) : (
            <Textarea
              aria-label="创作画像"
              rows={3}
              value={profile}
              onChange={(event) => setProfile(event.target.value)}
              placeholder="例如：偏爱清爽二次元平涂，常用 1024×1536…"
            />
          )}
        </section>
      ) : null}

      {showTopics ? (
        <section className="flex flex-col gap-2">
          <span className="text-caption font-medium text-ink">
            {effectiveScope === 'project' ? '项目主题' : '全局主题'} ({filteredTopics.length})
          </span>
          {filteredTopics.length ? (
            <div className="flex flex-col gap-1.5">
              {filteredTopics.map((topic) => {
                const expanded = expandedTopicSlug === topic.slug
                return (
                  <div key={topic.slug} data-memory-topic={topic.slug} className="flex flex-col gap-1.5 rounded-xl bg-well p-2.5">
                    <div className="flex items-start justify-between gap-1.5">
                      <span className="min-w-0 flex-1 text-caption font-medium text-ink [overflow-wrap:anywhere]">{topic.title}</span>
                      <Pill tone="neutral">{topic.slug}</Pill>
                    </div>
                    <p className={cn('whitespace-pre-wrap text-caption text-ink-2 [overflow-wrap:anywhere]', !expanded && 'line-clamp-2')}>
                      {topic.content}
                    </p>
                    <div className="flex flex-wrap items-center gap-1">
                      <Button size="xs" tone="ghost" onClick={() => setExpandedTopicSlug(expanded ? null : topic.slug)}>
                        <ChevronDown className={cn('size-3 transition-transform', expanded && 'rotate-180')} strokeWidth={1.6} />
                        {expanded ? '收起' : '全文'}
                      </Button>
                      <Button
                        size="xs"
                        tone="ghost"
                        onClick={() => {
                          setEditingSlug(topic.slug)
                          setTopicTitle(topic.title)
                          setTopicContent(topic.content)
                        }}
                      >
                        编辑
                      </Button>
                      <Button size="xs" tone="ghost-danger" onClick={() => setForgettingTopic(topic)}>
                        移除
                      </Button>
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <EmptyState
              size="section"
              title={q ? '没有匹配的主题' : effectiveScope === 'project' ? '本项目还没有主题记忆' : '还没有主题记忆'}
              description={q ? '清空搜索查看全部主题。' : '可使用下方「插入四段式」记录规范与更正记录。'}
            />
          )}

          <div className="flex flex-col gap-2 rounded-xl bg-well p-2.5">
            <div className="flex items-center justify-between gap-1">
              <span className="text-caption font-medium text-ink">{editingSlug ? '编辑主题' : '新增主题'}</span>
              <div className="flex items-center gap-1">
                <Button
                  size="xs"
                  tone="ghost"
                  data-memory-insert-canonical
                  onClick={() =>
                    setTopicContent((prev) => (prev.trim() ? `${prev.trim()}\n\n${CANONICAL_TOPIC_TEMPLATE}` : CANONICAL_TOPIC_TEMPLATE))
                  }
                >
                  四段式
                </Button>
                {editingSlug ? (
                  <Button
                    size="xs"
                    tone="ghost"
                    onClick={() => {
                      setEditingSlug(undefined)
                      setTopicTitle('')
                      setTopicContent('')
                    }}
                  >
                    取消
                  </Button>
                ) : null}
              </div>
            </div>
            <Field label="主题名称">
              <Input aria-label="主题名称" value={topicTitle} onChange={(e) => setTopicTitle(e.target.value)} placeholder="如：主角设定" />
            </Field>
            <Field label="主题内容">
              <Textarea
                aria-label="主题内容"
                rows={3}
                value={topicContent}
                onChange={(e) => setTopicContent(e.target.value)}
                placeholder="现行规范 / 适用场景 / 踩坑教训 / 更正记录…"
              />
            </Field>
            <div className="flex justify-end">
              <Button
                size="xs"
                tone="secondary"
                disabled={savingTopic || !topicTitle.trim() || !topicContent.trim()}
                onClick={() => {
                  setSavingTopic(true)
                  void onSaveTopic({
                    slug: editingSlug,
                    title: topicTitle.trim(),
                    content: topicContent.trim(),
                    scope: effectiveScope,
                    ...(effectiveProjectId ? { projectId: effectiveProjectId } : {}),
                  })
                    .then(() => {
                      setEditingSlug(undefined)
                      setTopicTitle('')
                      setTopicContent('')
                    })
                    .finally(() => setSavingTopic(false))
                }}
              >
                {editingSlug ? '更新主题' : '添加主题'}
              </Button>
            </div>
          </div>
        </section>
      ) : null}

      {showLessons ? (
        <section className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <span className="text-caption font-medium text-ink">经验沉淀 ({filteredLessons.length})</span>
            <div className="flex items-center gap-0.5">
              {STATUS_FILTERS.map((sf) => (
                <button
                  key={sf.value}
                  type="button"
                  data-lesson-status-filter={sf.value}
                  aria-pressed={statusFilter === sf.value}
                  onClick={() => setStatusFilter(sf.value)}
                  className={cn(
                    'rounded px-1.5 py-0.5 text-micro transition-colors',
                    statusFilter === sf.value ? 'bg-accent-soft font-medium text-ink' : 'text-ink-2 hover:text-ink',
                  )}
                >
                  {sf.label}
                </button>
              ))}
            </div>
          </div>
          {filteredLessons.length ? (
            <div className="flex flex-col gap-1.5">
              {filteredLessons.map((lesson) => {
                const status: MossBotMemoryLessonStatus = lesson.status ?? 'active'
                return (
                  <div key={lesson.id} data-memory-lesson={lesson.id} className="flex flex-col gap-1 rounded-xl bg-well p-2.5">
                    <div className="flex items-start justify-between gap-1.5">
                      <span className="min-w-0 flex-1 text-caption font-medium text-ink [overflow-wrap:anywhere]">{lesson.summary}</span>
                      {(lesson.hitCount ?? 0) > 0 ? (
                        <Pill tone="accent" data-lesson-hits>
                          命中 {lesson.hitCount} 次
                        </Pill>
                      ) : null}
                      <Pill tone={STATUS_PILL[status].tone}>{STATUS_PILL[status].label}</Pill>
                    </div>
                    {lesson.context ? <span className="text-micro text-ink-2 [overflow-wrap:anywhere]">{lesson.context}</span> : null}
                    <div className="flex flex-wrap items-center gap-1 pt-0.5">
                      <Button
                        size="xs"
                        tone="ghost"
                        data-lesson-promote
                        onClick={() => {
                          setEditingSlug(undefined)
                          setTopicTitle(lesson.summary.slice(0, 48))
                          setTopicContent(
                            `## 现行规范\n${lesson.summary}${lesson.context ? `\n\n## 适用场景\n${lesson.context}` : ''}\n\n## 踩坑教训\n\n## 更正记录\n`,
                          )
                          setTab('topics')
                        }}
                      >
                        提升为主题
                      </Button>
                      <Button
                        size="xs"
                        tone="ghost"
                        data-lesson-toggle-archive
                        onClick={() =>
                          void onUpdateLesson({
                            id: lesson.id,
                            status: status === 'archived' ? 'active' : 'archived',
                            scope: effectiveScope,
                            ...(effectiveProjectId ? { projectId: effectiveProjectId } : {}),
                          })
                        }
                      >
                        {status === 'archived' ? '恢复' : '归档'}
                      </Button>
                      <Button
                        size="xs"
                        tone="ghost"
                        onClick={() => {
                          setEditingLessonId(lesson.id)
                          setLessonSummary(lesson.summary)
                          setLessonContext(lesson.context ?? '')
                          setSyncedLessonBase({ id: lesson.id, summary: lesson.summary, context: lesson.context ?? '' })
                          setRemoteLessonConflict(null)
                        }}
                      >
                        编辑
                      </Button>
                      <Button size="xs" tone="ghost-danger" onClick={() => setForgettingLesson(lesson)}>
                        移除
                      </Button>
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <EmptyState
              size="section"
              title={q ? '没有匹配的经验' : '当前筛选下无经验记录'}
              description={q ? '清空搜索查看全部经验。' : '把审片结论和纠偏规则记在下方。'}
            />
          )}

          <div className="flex flex-col gap-2 rounded-xl bg-well p-2.5">
            <div className="flex items-center justify-between">
              <span className="text-caption font-medium text-ink">{editingLessonId ? '编辑经验' : '新增经验'}</span>
              {editingLessonId ? (
                <Button
                  size="xs"
                  tone="ghost"
                  onClick={() => {
                    setEditingLessonId(undefined)
                    setLessonSummary('')
                    setLessonContext('')
                    setSyncedLessonBase(null)
                    setRemoteLessonConflict(null)
                  }}
                >
                  取消
                </Button>
              ) : null}
            </div>
            {remoteLessonConflict !== null ? (
              <Notice tone="warn" title="这条经验已被外部更新" data-memory-lesson-conflict>
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  <Button
                    size="xs"
                    tone="secondary"
                    data-memory-lesson-accept-remote
                    onClick={() => {
                      setLessonSummary(remoteLessonConflict.summary)
                      setLessonContext(remoteLessonConflict.context)
                      if (editingLessonId) {
                        setSyncedLessonBase({
                          id: editingLessonId,
                          summary: remoteLessonConflict.summary,
                          context: remoteLessonConflict.context,
                        })
                      }
                      setRemoteLessonConflict(null)
                    }}
                  >
                    采用最新
                  </Button>
                  <Button size="xs" tone="ghost" data-memory-lesson-keep-draft onClick={() => setRemoteLessonConflict(null)}>
                    保留我的草稿
                  </Button>
                </div>
              </Notice>
            ) : null}
            <Field label="经验摘要">
              <Input
                aria-label="经验摘要"
                value={lessonSummary}
                onChange={(e) => setLessonSummary(e.target.value)}
                placeholder="简洁经验结论"
              />
            </Field>
            <Field label="来源场景">
              <Input
                aria-label="经验来源场景"
                value={lessonContext}
                onChange={(e) => setLessonContext(e.target.value)}
                placeholder="可选"
              />
            </Field>
            <div className="flex justify-end">
              <Button
                size="xs"
                tone="secondary"
                disabled={savingLesson || !lessonSummary.trim() || remoteLessonConflict !== null}
                onClick={() => {
                  setSavingLesson(true)
                  const work = editingLessonId
                    ? onUpdateLesson({
                        id: editingLessonId,
                        summary: lessonSummary.trim(),
                        context: lessonContext.trim(),
                        scope: effectiveScope,
                        ...(effectiveProjectId ? { projectId: effectiveProjectId } : {}),
                      })
                    : onAddLesson({
                        summary: lessonSummary.trim(),
                        ...(lessonContext.trim() ? { context: lessonContext.trim() } : {}),
                        scope: effectiveScope,
                        ...(effectiveProjectId ? { projectId: effectiveProjectId } : {}),
                      })
                  void work
                    .then(() => {
                      setEditingLessonId(undefined)
                      setLessonSummary('')
                      setLessonContext('')
                      setSyncedLessonBase(null)
                      setRemoteLessonConflict(null)
                    })
                    .finally(() => setSavingLesson(false))
                }}
              >
                {editingLessonId ? '更新经验' : '添加经验'}
              </Button>
            </div>
          </div>
        </section>
      ) : null}

      <ConfirmDialog
        open={confirmClearProfile}
        title="清空全局个人资料？"
        description="清空后所有项目都将不再参考这段个人创作画像。"
        confirmLabel="清空"
        onClose={() => setConfirmClearProfile(false)}
        onConfirm={() => {
          setConfirmClearProfile(false)
          setProfile('')
          void onSaveProfile('')
        }}
      />
      <ConfirmDialog
        open={forgettingTopic !== null}
        title={`移除「${forgettingTopic?.title ?? ''}」？`}
        description={effectiveScope === 'project' ? '仅移除当前项目的主题记忆。' : '移除后所有项目同步生效。'}
        confirmLabel="移除"
        onClose={() => setForgettingTopic(null)}
        onConfirm={() => {
          if (!forgettingTopic) return
          const slug = forgettingTopic.slug
          setForgettingTopic(null)
          void onForgetTopic(slug, { scope: effectiveScope, ...(effectiveProjectId ? { projectId: effectiveProjectId } : {}) })
        }}
      />
      <ConfirmDialog
        open={forgettingLesson !== null}
        title="移除这条经验沉淀？"
        description={forgettingLesson ? `将移除「${forgettingLesson.summary}」。` : ''}
        confirmLabel="移除"
        onClose={() => setForgettingLesson(null)}
        onConfirm={() => {
          if (!forgettingLesson) return
          const id = forgettingLesson.id
          setForgettingLesson(null)
          void onDeleteLesson(id, { scope: effectiveScope, ...(effectiveProjectId ? { projectId: effectiveProjectId } : {}) })
        }}
      />
    </div>
  )
}

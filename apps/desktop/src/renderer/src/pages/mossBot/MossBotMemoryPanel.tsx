import { ChevronDown, Search } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { MossBotMemoryLesson, MossBotMemoryOverview, MossBotMemoryTopic } from '@shared/mossBot'
import { Button, ConfirmDialog, EmptyState, Field, Input, Pill, Textarea, cn } from '../../components/ui'

type MemoryTab = 'all' | 'profile' | 'topics' | 'lessons'

const FILTER_TABS: Array<{ value: MemoryTab; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'profile', label: '资料' },
  { value: 'topics', label: '主题' },
  { value: 'lessons', label: '经验' },
]

export interface MossBotMemoryPanelProps {
  memory: MossBotMemoryOverview
  selfEditEnabled?: boolean
  onToggleSelfEdit?: (enabled: boolean) => void
  onSaveProfile: (profile: string) => Promise<void>
  onSaveTopic: (input: { slug?: string; title: string; content: string }) => Promise<void>
  onForgetTopic: (slug: string) => Promise<void>
  onAddLesson: (input: { summary: string; context?: string }) => Promise<void>
  onUpdateLesson: (input: { id: string; summary: string; context?: string }) => Promise<void>
  onDeleteLesson: (id: string) => Promise<void>
  onDistillFromMemory?: () => void
}

/** 320px-clean single-column Global Memory editor rendered directly inside the Left Sidebar. */
export function MossBotMemoryPanel({
  memory,
  selfEditEnabled = false,
  onToggleSelfEdit,
  onSaveProfile,
  onSaveTopic,
  onForgetTopic,
  onAddLesson,
  onUpdateLesson,
  onDeleteLesson,
  onDistillFromMemory,
}: MossBotMemoryPanelProps): React.JSX.Element {
  const [profile, setProfile] = useState(memory.profile)
  const [syncedProfile, setSyncedProfile] = useState(memory.profile)
  if (memory.profile !== syncedProfile) {
    setSyncedProfile(memory.profile)
    setProfile(memory.profile)
  }

  const [query, setQuery] = useState('')
  const [tab, setTab] = useState<MemoryTab>('all')
  const [expandedTopicSlug, setExpandedTopicSlug] = useState<string | null>(null)
  const [editingSlug, setEditingSlug] = useState<string | undefined>(undefined)
  const [topicTitle, setTopicTitle] = useState('')
  const [topicContent, setTopicContent] = useState('')
  const [editingLessonId, setEditingLessonId] = useState<string | undefined>(undefined)
  const [lessonSummary, setLessonSummary] = useState('')
  const [lessonContext, setLessonContext] = useState('')
  const [savingProfile, setSavingProfile] = useState(false)
  const [savingTopic, setSavingTopic] = useState(false)
  const [savingLesson, setSavingLesson] = useState(false)
  const [confirmClearProfile, setConfirmClearProfile] = useState(false)
  const [forgettingTopic, setForgettingTopic] = useState<MossBotMemoryTopic | null>(null)
  const [forgettingLesson, setForgettingLesson] = useState<MossBotMemoryLesson | null>(null)

  const lessons = useMemo(() => memory.lessons ?? [], [memory.lessons])
  const q = query.trim().toLowerCase()
  const profileMatches = !q || memory.profile.toLowerCase().includes(q) || '个人资料'.includes(q) || '创作画像'.includes(q)
  const filteredTopics = useMemo(
    () => (q ? memory.topics.filter((t) => `${t.title}\n${t.slug}\n${t.content}`.toLowerCase().includes(q)) : memory.topics),
    [memory.topics, q],
  )
  const filteredLessons = useMemo(
    () => (q ? lessons.filter((l) => `${l.summary}\n${l.context ?? ''}\n${l.id}`.toLowerCase().includes(q)) : lessons),
    [lessons, q],
  )

  const hasProfile = Boolean(memory.profile.trim())
  const hasMemoryContent = hasProfile || memory.topics.length > 0 || lessons.length > 0
  const showProfile = tab === 'all' || tab === 'profile'
  const showTopics = tab === 'all' || tab === 'topics'
  const showLessons = tab === 'all' || tab === 'lessons'
  const matchCount = (profileMatches && hasProfile ? 1 : 0) + filteredTopics.length + filteredLessons.length
  const totalCount = (hasProfile ? 1 : 0) + memory.topics.length + lessons.length

  return (
    <div className="flex min-w-0 flex-col gap-3 p-3" data-left-panel="memory">
      <div className="flex flex-col gap-1">
        <span className="text-control font-semibold text-ink">全局记忆</span>
        <span className="text-micro text-ink-2">所有项目共享，更改将在所有项目中生效</span>
      </div>

      <div className="flex flex-col gap-2 rounded-xl bg-well p-2.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-micro text-ink-2" data-memory-stats>
          <span className="font-medium text-ink">{q ? `匹配 ${matchCount} / ${totalCount} 条` : `共 ${totalCount} 条`}</span>
          <span>资料 {hasProfile ? '已填' : '空'}</span>
          <span>主题 {memory.topics.length}</span>
          <span>经验 {lessons.length}</span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {onDistillFromMemory && hasMemoryContent ? (
            <Button size="xs" tone="secondary" data-moss-bot-memory-distill-btn onClick={onDistillFromMemory}>
              提炼为技能
            </Button>
          ) : null}
          {onToggleSelfEdit ? (
            <Button
              size="xs"
              tone={selfEditEnabled ? 'secondary' : 'ghost'}
              data-memory-self-edit-btn
              onClick={() => onToggleSelfEdit(!selfEditEnabled)}
            >
              {selfEditEnabled ? '退出编辑模式' : '编辑模式'}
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
            placeholder="搜索画像、主题或经验…"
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
        {FILTER_TABS.map((item) => (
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
          <span className="text-caption font-medium text-ink">主题记忆 ({filteredTopics.length})</span>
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
              title={q ? '没有匹配的主题' : '还没有主题记忆'}
              description={q ? '清空搜索查看全部主题。' : '在下方添加角色、画风或配方记忆。'}
            />
          )}

          <div className="flex flex-col gap-2 rounded-xl bg-well p-2.5">
            <div className="flex items-center justify-between">
              <span className="text-caption font-medium text-ink">{editingSlug ? '编辑主题' : '新增主题'}</span>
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
            <Field label="主题名称">
              <Input aria-label="主题名称" value={topicTitle} onChange={(e) => setTopicTitle(e.target.value)} placeholder="如：主角设定" />
            </Field>
            <Field label="主题内容">
              <Textarea
                aria-label="主题内容"
                rows={3}
                value={topicContent}
                onChange={(e) => setTopicContent(e.target.value)}
                placeholder="记录外貌、提示词或约束…"
              />
            </Field>
            <div className="flex justify-end">
              <Button
                size="xs"
                tone="secondary"
                disabled={savingTopic || !topicTitle.trim() || !topicContent.trim()}
                onClick={() => {
                  setSavingTopic(true)
                  void onSaveTopic({ slug: editingSlug, title: topicTitle.trim(), content: topicContent.trim() })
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
          <span className="text-caption font-medium text-ink">经验沉淀 ({filteredLessons.length})</span>
          {filteredLessons.length ? (
            <div className="flex flex-col gap-1.5">
              {filteredLessons.map((lesson) => (
                <div key={lesson.id} data-memory-lesson={lesson.id} className="flex flex-col gap-1 rounded-xl bg-well p-2.5">
                  <span className="text-caption font-medium text-ink [overflow-wrap:anywhere]">{lesson.summary}</span>
                  {lesson.context ? <span className="text-micro text-ink-2 [overflow-wrap:anywhere]">{lesson.context}</span> : null}
                  <div className="flex flex-wrap items-center gap-1 pt-0.5">
                    <Button
                      size="xs"
                      tone="ghost"
                      data-lesson-promote
                      onClick={() => {
                        setEditingSlug(undefined)
                        setTopicTitle(lesson.summary.slice(0, 48))
                        setTopicContent(lesson.context ? `${lesson.summary}\n\n来源：${lesson.context}` : lesson.summary)
                        setTab('topics')
                      }}
                    >
                      提升为主题
                    </Button>
                    <Button
                      size="xs"
                      tone="ghost"
                      onClick={() => {
                        setEditingLessonId(lesson.id)
                        setLessonSummary(lesson.summary)
                        setLessonContext(lesson.context ?? '')
                      }}
                    >
                      编辑
                    </Button>
                    <Button size="xs" tone="ghost-danger" onClick={() => setForgettingLesson(lesson)}>
                      移除
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <EmptyState
              size="section"
              title={q ? '没有匹配的经验' : '还没有经验沉淀'}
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
                  }}
                >
                  取消
                </Button>
              ) : null}
            </div>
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
                disabled={savingLesson || !lessonSummary.trim()}
                onClick={() => {
                  setSavingLesson(true)
                  const work = editingLessonId
                    ? onUpdateLesson({ id: editingLessonId, summary: lessonSummary.trim(), context: lessonContext.trim() })
                    : onAddLesson({ summary: lessonSummary.trim(), ...(lessonContext.trim() ? { context: lessonContext.trim() } : {}) })
                  void work
                    .then(() => {
                      setEditingLessonId(undefined)
                      setLessonSummary('')
                      setLessonContext('')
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
        description="移除后所有项目同步生效。"
        confirmLabel="移除"
        onClose={() => setForgettingTopic(null)}
        onConfirm={() => {
          if (!forgettingTopic) return
          const slug = forgettingTopic.slug
          setForgettingTopic(null)
          void onForgetTopic(slug)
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
          void onDeleteLesson(id)
        }}
      />
    </div>
  )
}

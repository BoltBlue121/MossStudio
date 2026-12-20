import { ChevronDown, Search } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { MossBotMemoryLesson, MossBotMemoryOverview, MossBotMemoryTopic } from '@shared/mossBot'
import { Button, ConfirmDialog, EmptyState, Field, Group, Input, Pill, Row, Section, Sheet, Textarea, cn } from '../../components/ui'

type MemoryTab = 'all' | 'profile' | 'topics' | 'lessons'

export interface MossBotMemorySheetProps {
  open: boolean
  memory: MossBotMemoryOverview
  selfEditEnabled?: boolean
  onToggleSelfEdit?: (enabled: boolean) => void
  onClose: () => void
  onSaveProfile: (profile: string) => Promise<void>
  onSaveTopic: (input: { slug?: string; title: string; content: string }) => Promise<void>
  onForgetTopic: (slug: string) => Promise<void>
  onAddLesson: (input: { summary: string; context?: string }) => Promise<void>
  onUpdateLesson: (input: { id: string; summary: string; context?: string }) => Promise<void>
  onDeleteLesson: (id: string) => Promise<void>
  onDistillFromMemory?: () => void
}

const FILTER_TABS: Array<{ value: MemoryTab; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'profile', label: '个人资料' },
  { value: 'topics', label: '主题' },
  { value: 'lessons', label: '经验' },
]

export function MossBotMemorySheet({
  open,
  memory,
  selfEditEnabled = false,
  onToggleSelfEdit,
  onClose,
  onSaveProfile,
  onSaveTopic,
  onForgetTopic,
  onAddLesson,
  onUpdateLesson,
  onDeleteLesson,
  onDistillFromMemory,
}: MossBotMemorySheetProps): React.JSX.Element {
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
  const filteredTopics = useMemo(() => {
    if (!q) return memory.topics
    return memory.topics.filter((t) => `${t.title}\n${t.slug}\n${t.content}`.toLowerCase().includes(q))
  }, [memory.topics, q])
  const filteredLessons = useMemo(() => {
    if (!q) return lessons
    return lessons.filter((l) => `${l.summary}\n${l.context ?? ''}\n${l.id}`.toLowerCase().includes(q))
  }, [lessons, q])

  const hasProfile = Boolean(memory.profile.trim())
  const hasMemoryContent = hasProfile || memory.topics.length > 0 || lessons.length > 0
  const showProfile = tab === 'all' || tab === 'profile'
  const showTopics = tab === 'all' || tab === 'topics'
  const showLessons = tab === 'all' || tab === 'lessons'
  const matchCount = (profileMatches && hasProfile ? 1 : 0) + filteredTopics.length + filteredLessons.length
  const totalCount = (hasProfile ? 1 : 0) + memory.topics.length + lessons.length

  const handleSaveProfile = async (): Promise<void> => {
    setSavingProfile(true)
    try {
      await onSaveProfile(profile)
    } finally {
      setSavingProfile(false)
    }
  }

  const handleSaveTopic = async (): Promise<void> => {
    if (!topicTitle.trim() || !topicContent.trim()) return
    setSavingTopic(true)
    try {
      await onSaveTopic({ slug: editingSlug, title: topicTitle.trim(), content: topicContent.trim() })
      setEditingSlug(undefined)
      setTopicTitle('')
      setTopicContent('')
    } finally {
      setSavingTopic(false)
    }
  }

  const handleSaveLesson = async (): Promise<void> => {
    if (!lessonSummary.trim()) return
    setSavingLesson(true)
    try {
      if (editingLessonId) {
        await onUpdateLesson({
          id: editingLessonId,
          summary: lessonSummary.trim(),
          context: lessonContext.trim(),
        })
      } else {
        await onAddLesson({
          summary: lessonSummary.trim(),
          ...(lessonContext.trim() ? { context: lessonContext.trim() } : {}),
        })
      }
      setEditingLessonId(undefined)
      setLessonSummary('')
      setLessonContext('')
    } finally {
      setSavingLesson(false)
    }
  }

  const startEditTopic = (topic: MossBotMemoryTopic): void => {
    setEditingSlug(topic.slug)
    setTopicTitle(topic.title)
    setTopicContent(topic.content)
  }

  const promoteLessonToTopic = (lesson: MossBotMemoryLesson): void => {
    setEditingSlug(undefined)
    setTopicTitle(lesson.summary.slice(0, 48))
    setTopicContent(lesson.context ? `${lesson.summary}\n\n来源场景：${lesson.context}` : lesson.summary)
    setTab('topics')
  }

  const startEditLesson = (lesson: MossBotMemoryLesson): void => {
    setEditingLessonId(lesson.id)
    setLessonSummary(lesson.summary)
    setLessonContext(lesson.context ?? '')
  }

  return (
    <>
      <Sheet open={open} onClose={onClose} title="全局记忆" description="所有项目共享，更改将在所有项目中生效">
        <div className="flex flex-col gap-5">
          {/* Live stats & quick actions */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-well px-3 py-2">
            <div className="flex flex-wrap items-center gap-2 text-caption text-ink-2" data-memory-stats>
              <span className="font-medium text-ink">{q ? `匹配 ${matchCount} / ${totalCount} 条` : `共 ${totalCount} 条全局记忆`}</span>
              <span>资料 {hasProfile ? '已填' : '空'}</span>
              <span>主题 {memory.topics.length}</span>
              <span>经验 {lessons.length}</span>
            </div>
            <div className="flex items-center gap-1.5">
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
                  {selfEditEnabled ? '退出编辑模式' : '进入编辑模式'}
                </Button>
              ) : null}
            </div>
          </div>

          {/* Search & filter */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <div className="relative min-w-0 flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-ink-3" strokeWidth={1.6} />
                <Input
                  aria-label="搜索全局记忆"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="搜索创作画像、主题标题/内容或经验沉淀…"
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
                    'rounded-lg px-2.5 py-1 text-caption transition-colors',
                    tab === item.value ? 'bg-accent-soft font-medium text-ink' : 'bg-well text-ink-2 hover:bg-well-hover hover:text-ink',
                  )}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          {showProfile ? (
            <Section
              title="个人资料与创作画像"
              actions={
                <div className="flex items-center gap-1.5">
                  {profile !== memory.profile ? (
                    <Button size="xs" tone="ghost" onClick={() => setProfile(memory.profile)}>
                      撤销修改
                    </Button>
                  ) : null}
                  {hasProfile ? (
                    <Button size="xs" tone="ghost-danger" onClick={() => setConfirmClearProfile(true)}>
                      清空
                    </Button>
                  ) : null}
                  <Button size="xs" disabled={savingProfile} onClick={() => void handleSaveProfile()}>
                    保存资料
                  </Button>
                </div>
              }
            >
              {!profileMatches && q ? (
                <EmptyState size="section" title="个人资料未命中搜索词" description="清空搜索或切换到其他分类查看匹配结果。" />
              ) : (
                <Textarea
                  aria-label="创作画像"
                  rows={4}
                  value={profile}
                  onChange={(event) => setProfile(event.target.value)}
                  placeholder="例如：偏爱清爽的二次元平涂与自然光影，常用竖图 1024×1536…"
                />
              )}
            </Section>
          ) : null}

          {showTopics ? (
            <Section title={`主题记忆 (${filteredTopics.length})`}>
              <Group>
                {filteredTopics.length ? (
                  filteredTopics.map((topic) => {
                    const expanded = expandedTopicSlug === topic.slug
                    return (
                      <div key={topic.slug} className="flex flex-col" data-memory-topic={topic.slug}>
                        <Row
                          title={
                            <span className="inline-flex items-center gap-1.5">
                              <span>{topic.title}</span>
                              <Pill tone="neutral">{topic.slug}</Pill>
                            </span>
                          }
                          description={expanded ? undefined : topic.content.slice(0, 140)}
                        >
                          <Button
                            size="xs"
                            tone="ghost"
                            aria-expanded={expanded}
                            onClick={() => setExpandedTopicSlug(expanded ? null : topic.slug)}
                          >
                            <ChevronDown className={cn('size-3.5 transition-transform', expanded && 'rotate-180')} strokeWidth={1.6} />
                            {expanded ? '收起' : '展开全文'}
                          </Button>
                          <Button size="xs" tone="ghost" onClick={() => startEditTopic(topic)}>
                            编辑
                          </Button>
                          <Button size="xs" tone="ghost-danger" onClick={() => setForgettingTopic(topic)}>
                            移除
                          </Button>
                        </Row>
                        {expanded ? (
                          <div className="mx-3.5 mb-3 whitespace-pre-wrap rounded-lg bg-well p-3 text-caption text-ink [overflow-wrap:anywhere]">
                            {topic.content}
                          </div>
                        ) : null}
                      </div>
                    )
                  })
                ) : (
                  <EmptyState
                    size="section"
                    title={q ? '没有匹配的主题记忆' : '还没有主题记忆'}
                    description={
                      q
                        ? '尝试换一个关键词，或清空搜索查看全部主题。'
                        : '在对话里让 Moss Bot 记住角色、世界观或配方规范，也可以在下方添加。'
                    }
                  />
                )}
              </Group>

              <div className="mt-3 flex flex-col gap-3 rounded-xl bg-well p-3">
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
                      取消编辑
                    </Button>
                  ) : null}
                </div>
                <Field label="主题名称">
                  <Input
                    aria-label="主题名称"
                    value={topicTitle}
                    onChange={(event) => setTopicTitle(event.target.value)}
                    placeholder="例如：主角小满设定"
                  />
                </Field>
                <Field label="内容">
                  <Textarea
                    aria-label="主题内容"
                    rows={3}
                    value={topicContent}
                    onChange={(event) => setTopicContent(event.target.value)}
                    placeholder="记录外貌细节、常用提示词或不要更改的约束…"
                  />
                </Field>
                <div className="flex justify-end">
                  <Button
                    size="sm"
                    disabled={savingTopic || !topicTitle.trim() || !topicContent.trim()}
                    onClick={() => void handleSaveTopic()}
                  >
                    {editingSlug ? '更新主题' : '添加主题'}
                  </Button>
                </div>
              </div>
            </Section>
          ) : null}

          {showLessons ? (
            <Section title={`经验沉淀 (${filteredLessons.length})`}>
              <Group>
                {filteredLessons.length ? (
                  filteredLessons.map((lesson) => (
                    <div key={lesson.id} data-memory-lesson={lesson.id}>
                      <Row title={lesson.summary} description={lesson.context}>
                        <Button size="xs" tone="ghost" onClick={() => promoteLessonToTopic(lesson)} data-lesson-promote>
                          提升为主题
                        </Button>
                        <Button size="xs" tone="ghost" onClick={() => startEditLesson(lesson)}>
                          编辑
                        </Button>
                        <Button size="xs" tone="ghost-danger" onClick={() => setForgettingLesson(lesson)}>
                          移除
                        </Button>
                      </Row>
                    </div>
                  ))
                ) : (
                  <EmptyState
                    size="section"
                    title={q ? '没有匹配的经验沉淀' : '还没有经验沉淀'}
                    description={q ? '清空搜索可查看全部经验记录。' : '把审片结论、纠偏规则或避坑经验记在这里，方便随时检索和提炼成技能。'}
                  />
                )}
              </Group>

              <div className="mt-3 flex flex-col gap-3 rounded-xl bg-well p-3">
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
                      取消编辑
                    </Button>
                  ) : null}
                </div>
                <Field label="经验摘要">
                  <Input
                    aria-label="经验摘要"
                    value={lessonSummary}
                    onChange={(event) => setLessonSummary(event.target.value)}
                    placeholder="例如：雨夜背景霓虹不要过度虚化，保留色块轮廓"
                  />
                </Field>
                <Field label="来源场景（可选）">
                  <Input
                    aria-label="经验来源场景"
                    value={lessonContext}
                    onChange={(event) => setLessonContext(event.target.value)}
                    placeholder="例如：港湾海报首轮审片"
                  />
                </Field>
                <div className="flex justify-end">
                  <Button size="sm" disabled={savingLesson || !lessonSummary.trim()} onClick={() => void handleSaveLesson()}>
                    {editingLessonId ? '更新经验' : '添加经验'}
                  </Button>
                </div>
              </div>
            </Section>
          ) : null}
        </div>
      </Sheet>

      <ConfirmDialog
        open={confirmClearProfile}
        title="清空全局个人资料？"
        description="清空后所有项目都将不再参考这段个人创作画像，且无法自动撤销。"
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
        description="移除后所有项目中的 Moss Bot 都不会再自动参考这条主题记忆。"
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
        description={forgettingLesson ? `将移除「${forgettingLesson.summary}」，所有项目同步生效。` : undefined}
        confirmLabel="移除"
        onClose={() => setForgettingLesson(null)}
        onConfirm={() => {
          if (!forgettingLesson) return
          const id = forgettingLesson.id
          setForgettingLesson(null)
          void onDeleteLesson(id)
        }}
      />
    </>
  )
}

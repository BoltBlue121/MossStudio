import { useState } from 'react'
import type { MossBotMemoryOverview, MossBotMemoryTopic } from '@shared/mossBot'
import { Button, ConfirmDialog, EmptyState, Field, Group, Input, Row, Section, Sheet, Textarea } from '../../components/ui'

export interface MossBotMemorySheetProps {
  open: boolean
  memory: MossBotMemoryOverview
  onClose: () => void
  onSaveProfile: (profile: string) => Promise<void>
  onSaveTopic: (input: { slug?: string; title: string; content: string }) => Promise<void>
  onForgetTopic: (slug: string) => Promise<void>
  onDistillFromMemory?: () => void
}

export function MossBotMemorySheet({
  open,
  memory,
  onClose,
  onSaveProfile,
  onSaveTopic,
  onForgetTopic,
  onDistillFromMemory,
}: MossBotMemorySheetProps): React.JSX.Element {
  const [profile, setProfile] = useState(memory.profile)
  const [syncedProfile, setSyncedProfile] = useState(memory.profile)
  if (memory.profile !== syncedProfile) {
    setSyncedProfile(memory.profile)
    setProfile(memory.profile)
  }

  const [editingSlug, setEditingSlug] = useState<string | undefined>(undefined)
  const [topicTitle, setTopicTitle] = useState('')
  const [topicContent, setTopicContent] = useState('')
  const [savingProfile, setSavingProfile] = useState(false)
  const [savingTopic, setSavingTopic] = useState(false)
  const [forgetting, setForgetting] = useState<MossBotMemoryTopic | null>(null)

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

  const startEdit = (topic: MossBotMemoryTopic): void => {
    setEditingSlug(topic.slug)
    setTopicTitle(topic.title)
    setTopicContent(topic.content)
  }

  const cancelEdit = (): void => {
    setEditingSlug(undefined)
    setTopicTitle('')
    setTopicContent('')
  }

  const lessons = memory.lessons ?? []
  const hasMemoryContent = Boolean(memory.profile.trim() || memory.topics.length || lessons.length)

  return (
    <>
      <Sheet open={open} onClose={onClose} title="长期记忆" description="Moss Bot 会记住你的画风偏好与项目设定，并在之后的对话中自动参考。">
        <div className="flex flex-col gap-6">
          <Section
            title="创作画像"
            actions={
              <div className="flex items-center gap-1.5">
                {onDistillFromMemory && hasMemoryContent ? (
                  <Button size="xs" tone="secondary" data-moss-bot-memory-distill-btn onClick={onDistillFromMemory}>
                    提炼为技能
                  </Button>
                ) : null}
                <Button size="xs" disabled={savingProfile} onClick={() => void handleSaveProfile()}>
                  保存画像
                </Button>
              </div>
            }
          >
            <Textarea
              aria-label="创作画像"
              rows={5}
              value={profile}
              onChange={(event) => setProfile(event.target.value)}
              placeholder="例如：偏爱清爽的二次元平涂与自然光影，常用竖图 1024×1536…"
            />
          </Section>

          <Section title="主题记忆">
            <Group>
              {memory.topics.length ? (
                memory.topics.map((topic) => (
                  <Row key={topic.slug} title={topic.title} description={topic.content.slice(0, 140)}>
                    <Button size="xs" tone="ghost" onClick={() => startEdit(topic)}>
                      编辑
                    </Button>
                    <Button size="xs" tone="ghost-danger" onClick={() => setForgetting(topic)}>
                      移除
                    </Button>
                  </Row>
                ))
              ) : (
                <EmptyState
                  size="section"
                  title="还没有主题记忆"
                  description="在对话里让 Moss Bot 记住角色、世界观或配方规范，也可以在下方手动添加。"
                />
              )}
            </Group>
          </Section>

          {lessons.length > 0 ? (
            <Section title="经验沉淀">
              <Group>
                {lessons.slice(0, 12).map((lesson) => (
                  <Row key={lesson.id} title={lesson.summary} description={lesson.context} />
                ))}
              </Group>
            </Section>
          ) : null}

          <Section
            title={editingSlug ? '编辑主题' : '新增主题'}
            actions={
              editingSlug ? (
                <Button size="xs" tone="ghost" onClick={cancelEdit}>
                  取消编辑
                </Button>
              ) : null
            }
          >
            <div className="flex flex-col gap-3">
              <Field label="主题名称">
                <Input value={topicTitle} onChange={(event) => setTopicTitle(event.target.value)} placeholder="例如：主角小满设定" />
              </Field>
              <Field label="内容">
                <Textarea
                  rows={4}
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
        </div>
      </Sheet>

      <ConfirmDialog
        open={forgetting !== null}
        title={`移除「${forgetting?.title ?? ''}」？`}
        description="移除后 Moss Bot 不会再在后续对话中自动参考这条主题记忆。"
        confirmLabel="移除"
        onClose={() => setForgetting(null)}
        onConfirm={() => {
          if (!forgetting) return
          const slug = forgetting.slug
          setForgetting(null)
          void onForgetTopic(slug)
        }}
      />
    </>
  )
}

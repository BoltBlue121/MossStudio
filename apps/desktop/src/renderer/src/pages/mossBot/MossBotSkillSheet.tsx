import { useState } from 'react'
import type { MossBotSkill } from '@shared/mossBot'
import { Button, ConfirmDialog, EmptyState, Field, Group, Input, Row, Section, Sheet, Switch, Textarea } from '../../components/ui'

export interface MossBotSkillSheetProps {
  open: boolean
  skills: MossBotSkill[]
  onClose: () => void
  onToggleSkill: (slug: string, enabled: boolean) => Promise<void>
  onSaveSkill: (input: { slug?: string; name: string; description: string; content: string }) => Promise<void>
  onDeleteSkill: (slug: string) => Promise<void>
}

export function MossBotSkillSheet({
  open,
  skills,
  onClose,
  onToggleSkill,
  onSaveSkill,
  onDeleteSkill,
}: MossBotSkillSheetProps): React.JSX.Element {
  const [previewSlug, setPreviewSlug] = useState<string | null>(null)
  const [editingSlug, setEditingSlug] = useState<string | undefined>(undefined)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [content, setContent] = useState('')
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState<MossBotSkill | null>(null)

  const builtinSkills = skills.filter((item) => item.builtin)
  const customSkills = skills.filter((item) => !item.builtin)

  const handleSave = async (): Promise<void> => {
    if (!name.trim() || !description.trim() || !content.trim()) return
    setSaving(true)
    try {
      await onSaveSkill({
        slug: editingSlug,
        name: name.trim(),
        description: description.trim(),
        content: content.trim(),
      })
      setEditingSlug(undefined)
      setName('')
      setDescription('')
      setContent('')
    } finally {
      setSaving(false)
    }
  }

  const startEdit = (skill: MossBotSkill): void => {
    setEditingSlug(skill.slug)
    setName(skill.name)
    setDescription(skill.description)
    setContent(skill.content)
  }

  const cancelEdit = (): void => {
    setEditingSlug(undefined)
    setName('')
    setDescription('')
    setContent('')
  }

  return (
    <>
      <Sheet
        open={open}
        onClose={onClose}
        title="技能与规范"
        description="Moss Bot 会按需读取已启用的技能规范，内置技能包含 MossStudio 官方提示词、空间构图与画板工作流。"
      >
        <div className="flex flex-col gap-6">
          <Section title="内置技能">
            <Group>
              {builtinSkills.map((skill) => {
                const expanded = previewSlug === skill.slug
                return (
                  <div key={skill.slug} className="flex flex-col">
                    <Row title={skill.name} description={skill.description}>
                      <Button size="xs" tone="ghost" onClick={() => setPreviewSlug(expanded ? null : skill.slug)}>
                        {expanded ? '收起' : '查看'}
                      </Button>
                      <Switch
                        checked={skill.enabled}
                        onCheckedChange={(checked) => void onToggleSkill(skill.slug, checked)}
                        aria-label={skill.name}
                      />
                    </Row>
                    {expanded ? (
                      <pre className="mx-3.5 mb-3 max-h-56 overflow-y-auto whitespace-pre-wrap rounded-lg bg-well p-3 font-mono text-caption text-ink-2 [overflow-wrap:anywhere]">
                        {skill.content}
                      </pre>
                    ) : null}
                  </div>
                )
              })}
            </Group>
          </Section>

          <Section title="自定义技能">
            <Group>
              {customSkills.length ? (
                customSkills.map((skill) => {
                  const expanded = previewSlug === skill.slug
                  return (
                    <div key={skill.slug} className="flex flex-col">
                      <Row title={skill.name} description={skill.description}>
                        <Button size="xs" tone="ghost" onClick={() => setPreviewSlug(expanded ? null : skill.slug)}>
                          {expanded ? '收起' : '查看'}
                        </Button>
                        <Button size="xs" tone="ghost" onClick={() => startEdit(skill)}>
                          编辑
                        </Button>
                        <Button size="xs" tone="ghost-danger" onClick={() => setDeleting(skill)}>
                          移除
                        </Button>
                        <Switch
                          checked={skill.enabled}
                          onCheckedChange={(checked) => void onToggleSkill(skill.slug, checked)}
                          aria-label={skill.name}
                        />
                      </Row>
                      {expanded ? (
                        <pre className="mx-3.5 mb-3 max-h-56 overflow-y-auto whitespace-pre-wrap rounded-lg bg-well p-3 font-mono text-caption text-ink-2 [overflow-wrap:anywhere]">
                          {skill.content}
                        </pre>
                      ) : null}
                    </div>
                  )
                })
              ) : (
                <EmptyState
                  size="section"
                  title="还没有自定义技能"
                  description="可以把你的分镜规范、角色一致性规则或出图 SOP 写成技能，Moss Bot 会在相关任务中自动按需读取。"
                />
              )}
            </Group>
          </Section>

          <Section
            title={editingSlug ? '编辑自定义技能' : '新增自定义技能'}
            actions={
              editingSlug ? (
                <Button size="xs" tone="ghost" onClick={cancelEdit}>
                  取消编辑
                </Button>
              ) : null
            }
          >
            <div className="flex flex-col gap-3">
              <Field label="技能名称">
                <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：角色一致性检查" />
              </Field>
              <Field label="适用说明">
                <Input
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="一句话说明何时应读取这条技能，例如：生成连续角色图前检查发色与服装锚点"
                />
              </Field>
              <Field label="技能正文">
                <Textarea
                  rows={5}
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  placeholder="写下具体步骤、规则、检查清单或输出格式（支持 Markdown）…"
                />
              </Field>
              <div className="flex justify-end">
                <Button
                  size="sm"
                  disabled={saving || !name.trim() || !description.trim() || !content.trim()}
                  onClick={() => void handleSave()}
                >
                  {editingSlug ? '更新技能' : '添加技能'}
                </Button>
              </div>
            </div>
          </Section>
        </div>
      </Sheet>

      <ConfirmDialog
        open={deleting !== null}
        title={`移除技能「${deleting?.name ?? ''}」？`}
        description="移除后该自定义技能文件会从本地 Moss Bot 技能目录删除。"
        confirmLabel="移除"
        onClose={() => setDeleting(null)}
        onConfirm={() => {
          if (!deleting) return
          const slug = deleting.slug
          setDeleting(null)
          void onDeleteSkill(slug)
        }}
      />
    </>
  )
}

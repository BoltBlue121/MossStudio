import { CheckCircle2, Clapperboard, Copy, Flag, MapPin, Palette, Plus, Search, Sparkles, StickyNote, User, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { MossBotStickyFieldType, MossBotStickyTemplate, MossBotStickyTemplateField, MossBotStickyTone } from '@shared/mossBot'
import { Button, ConfirmDialog, EmptyState, Field, Group, Input, Pill, Row, Section, Sheet, Textarea, cn } from '../../components/ui'

export const TEMPLATE_TONES: Array<{ value: MossBotStickyTone; label: string; dot: string; header: string }> = [
  { value: 'surface', label: '纸白', dot: 'bg-ink-3', header: 'bg-well' },
  { value: 'accent', label: '橘橙', dot: 'bg-accent', header: 'bg-accent-soft' },
  { value: 'ok', label: '青绿', dot: 'bg-ok', header: 'bg-ok-soft' },
  { value: 'warn', label: '琥珀', dot: 'bg-warn', header: 'bg-warn-soft' },
  { value: 'danger', label: '朱红', dot: 'bg-danger', header: 'bg-danger-soft' },
]

export const TEMPLATE_ICONS: Array<{ id: string; label: string; Icon: typeof StickyNote }> = [
  { id: 'sticky-note', label: '便签', Icon: StickyNote },
  { id: 'user', label: '角色', Icon: User },
  { id: 'clapperboard', label: '分镜', Icon: Clapperboard },
  { id: 'check-circle', label: '审片', Icon: CheckCircle2 },
  { id: 'palette', label: '色板', Icon: Palette },
  { id: 'sparkles', label: '风格', Icon: Sparkles },
  { id: 'map-pin', label: '场景', Icon: MapPin },
  { id: 'flag', label: '批注', Icon: Flag },
]

const FIELD_TYPE_OPTIONS: Array<{ value: MossBotStickyFieldType; label: string }> = [
  { value: 'text', label: '单行' },
  { value: 'textarea', label: '多行' },
  { value: 'tags', label: '标签' },
  { value: 'checklist', label: '清单' },
]

export function getTemplateIcon(icon?: string): typeof StickyNote {
  return TEMPLATE_ICONS.find((item) => item.id === icon)?.Icon ?? StickyNote
}

export function getTemplateToneDot(tone: MossBotStickyTone): string {
  return TEMPLATE_TONES.find((item) => item.value === tone)?.dot ?? 'bg-ink-3'
}

export interface TemplateSaveInput {
  id?: string
  name: string
  badge: string
  tone: MossBotStickyTone
  description?: string
  icon?: string
  fields: MossBotStickyTemplateField[]
  defaultBody?: string
}

export interface MossBotTemplateSheetProps {
  open: boolean
  templates: MossBotStickyTemplate[]
  onClose: () => void
  onUseTemplate: (template: MossBotStickyTemplate) => void
  onSaveTemplate: (input: TemplateSaveInput) => Promise<void>
  onDeleteTemplate: (id: string) => Promise<void>
}

export function MossBotTemplateSheet({
  open,
  templates,
  onClose,
  onUseTemplate,
  onSaveTemplate,
  onDeleteTemplate,
}: MossBotTemplateSheetProps): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [editingId, setEditingId] = useState<string | undefined>(undefined)
  const [name, setName] = useState('')
  const [badge, setBadge] = useState('自定义')
  const [description, setDescription] = useState('')
  const [tone, setTone] = useState<MossBotStickyTone>('accent')
  const [icon, setIcon] = useState('sticky-note')
  const [defaultBody, setDefaultBody] = useState('')
  const [fields, setFields] = useState<MossBotStickyTemplateField[]>([
    { label: '核心要点', placeholder: '简短概括' },
    { label: '补充说明', placeholder: '详细内容', multiline: true, fieldType: 'textarea' },
  ])
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState<MossBotStickyTemplate | null>(null)
  const [previewId, setPreviewId] = useState<string | null>(null)

  const q = query.trim().toLowerCase()
  const filtered = useMemo(() => {
    if (!q) return templates
    return templates.filter((tpl) => {
      const hay = `${tpl.name}\n${tpl.badge}\n${tpl.description ?? ''}\n${tpl.fields.map((f) => f.label).join(' ')}`.toLowerCase()
      return hay.includes(q)
    })
  }, [q, templates])

  const builtinTemplates = filtered.filter((tpl) => tpl.builtin)
  const customTemplates = filtered.filter((tpl) => !tpl.builtin)

  const resetForm = (): void => {
    setEditingId(undefined)
    setName('')
    setBadge('自定义')
    setDescription('')
    setTone('accent')
    setIcon('sticky-note')
    setDefaultBody('')
    setFields([
      { label: '核心要点', placeholder: '简短概括' },
      { label: '补充说明', placeholder: '详细内容', multiline: true, fieldType: 'textarea' },
    ])
  }

  const startEdit = (tpl: MossBotStickyTemplate): void => {
    setEditingId(tpl.builtin ? undefined : tpl.id)
    setName(tpl.builtin ? `${tpl.name} 副本` : tpl.name)
    setBadge(tpl.badge)
    setDescription(tpl.description ?? '')
    setTone(tpl.tone)
    setIcon(tpl.icon ?? 'sticky-note')
    setDefaultBody(tpl.defaultBody ?? '')
    setFields(tpl.fields.length ? tpl.fields.map((f) => ({ ...f })) : [{ label: '要点', placeholder: '' }])
  }

  const handleSave = async (): Promise<void> => {
    const cleanFields = fields
      .map((f) => ({
        label: f.label.trim(),
        ...(f.placeholder?.trim() ? { placeholder: f.placeholder.trim() } : {}),
        ...(f.fieldType ? { fieldType: f.fieldType } : {}),
        ...(f.multiline || f.fieldType === 'textarea' ? { multiline: true } : {}),
      }))
      .filter((f) => f.label.length > 0)
    if (!name.trim() || !badge.trim()) return
    setSaving(true)
    try {
      await onSaveTemplate({
        ...(editingId ? { id: editingId } : {}),
        name: name.trim(),
        badge: badge.trim(),
        tone,
        ...(description.trim() ? { description: description.trim() } : {}),
        icon,
        fields: cleanFields,
        ...(defaultBody.trim() ? { defaultBody: defaultBody.trim() } : {}),
      })
      resetForm()
    } finally {
      setSaving(false)
    }
  }

  const renderTemplateRow = (tpl: MossBotStickyTemplate): React.JSX.Element => {
    const Icon = getTemplateIcon(tpl.icon)
    const expanded = previewId === tpl.id
    return (
      <div key={tpl.id} className="flex flex-col" data-template-manage-item={tpl.id}>
        <Row
          title={
            <span className="inline-flex flex-wrap items-center gap-1.5">
              <span className={cn('size-2 shrink-0 rounded-full', getTemplateToneDot(tpl.tone))} aria-hidden="true" />
              <Icon className="size-3.5 shrink-0 text-ink-2" strokeWidth={1.6} aria-hidden="true" />
              <span>{tpl.name}</span>
              <Pill tone={tpl.builtin ? 'neutral' : 'accent'}>{tpl.badge}</Pill>
            </span>
          }
          description={tpl.description || `${tpl.fields.length} 个结构化字段`}
        >
          <Button
            size="xs"
            tone="ghost"
            onClick={() => {
              onUseTemplate(tpl)
              onClose()
            }}
          >
            贴到画板
          </Button>
          <Button size="xs" tone="ghost" onClick={() => setPreviewId(expanded ? null : tpl.id)}>
            {expanded ? '收起' : '查看'}
          </Button>
          {tpl.builtin ? (
            <Button size="xs" tone="ghost" onClick={() => startEdit(tpl)}>
              <Copy className="size-3.5" strokeWidth={1.6} />
              复制为自定义
            </Button>
          ) : (
            <>
              <Button size="xs" tone="ghost" onClick={() => startEdit(tpl)}>
                编辑
              </Button>
              <Button size="xs" tone="ghost-danger" onClick={() => setDeleting(tpl)}>
                移除
              </Button>
            </>
          )}
        </Row>
        {expanded ? (
          <div className="mx-3.5 mb-3 flex flex-col gap-1.5 rounded-lg bg-well p-3 text-caption text-ink-2">
            {tpl.fields.map((field, index) => (
              <div key={`${tpl.id}-${index}`} className="flex items-baseline justify-between gap-2">
                <span className="font-medium text-ink">{field.label}</span>
                <span className="text-micro text-ink-2">{field.placeholder || (field.multiline ? '多行文本' : '文本')}</span>
              </div>
            ))}
            {tpl.defaultBody ? <p className="mt-1 whitespace-pre-wrap text-micro text-ink-2">{tpl.defaultBody}</p> : null}
          </div>
        ) : null}
      </div>
    )
  }

  return (
    <>
      <Sheet
        open={open}
        onClose={onClose}
        title="便利贴模板管理"
        description="内置模板可直接套用或复制为自定义模板；自定义模板支持随时编辑、删除并供 Moss Bot 调用。"
      >
        <div className="flex flex-col gap-5">
          <div className="flex items-center gap-2">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-ink-3" strokeWidth={1.6} />
              <Input
                aria-label="搜索便利贴模板"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索模板名称、标签或字段…"
                className="pl-8"
              />
            </div>
            {query ? (
              <Button size="xs" tone="ghost" onClick={() => setQuery('')}>
                清除
              </Button>
            ) : null}
          </div>

          <Section title={`自定义模板 (${customTemplates.length})`}>
            <Group>
              {customTemplates.length ? (
                customTemplates.map(renderTemplateRow)
              ) : (
                <EmptyState
                  size="section"
                  title={q ? '没有匹配的自定义模板' : '还没有自定义模板'}
                  description={q ? '尝试换一个关键词，或清空搜索查看全部模板。' : '可在下方新建，或从内置模板「复制为自定义」快速修改。'}
                />
              )}
            </Group>
          </Section>

          <Section title={`内置模板 (${builtinTemplates.length})`}>
            <Group>
              {builtinTemplates.length ? (
                builtinTemplates.map(renderTemplateRow)
              ) : (
                <EmptyState size="section" title="没有匹配的内置模板" description="清空搜索即可查看全部内置便签模板。" />
              )}
            </Group>
          </Section>

          <Section
            title={editingId ? '编辑自定义模板' : '新建自定义模板'}
            actions={
              editingId || name.trim() ? (
                <Button size="xs" tone="ghost" onClick={resetForm}>
                  重置
                </Button>
              ) : null
            }
          >
            <div className="flex flex-col gap-3">
              <div className="grid grid-cols-2 gap-2.5">
                <Field label="模板名称">
                  <Input aria-label="模板名称" value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：道具设定卡" />
                </Field>
                <Field label="卡片标签">
                  <Input aria-label="卡片标签" value={badge} onChange={(e) => setBadge(e.target.value)} placeholder="例如：道具" />
                </Field>
              </div>
              <Field label="一句话说明">
                <Input
                  aria-label="模板说明"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="说明这张便利贴适合记录什么内容"
                />
              </Field>
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-1.5">
                  <span className="text-caption text-ink-2">色调</span>
                  {TEMPLATE_TONES.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      title={opt.label}
                      aria-label={`模板色调：${opt.label}`}
                      onClick={() => setTone(opt.value)}
                      className={cn(
                        'flex size-7 items-center justify-center rounded-full bg-well transition-colors hover:bg-well-hover',
                        tone === opt.value && 'ring-2 ring-accent',
                      )}
                    >
                      <span className={cn('size-2.5 rounded-full', opt.dot)} />
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  <span className="mr-0.5 text-caption text-ink-2">图标</span>
                  {TEMPLATE_ICONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      title={opt.label}
                      aria-label={`模板图标：${opt.label}`}
                      onClick={() => setIcon(opt.id)}
                      className={cn(
                        'flex size-7 items-center justify-center rounded-md bg-well text-ink-2 transition-colors hover:bg-well-hover hover:text-ink',
                        icon === opt.id && 'bg-accent-soft text-accent',
                      )}
                    >
                      <opt.Icon className="size-3.5" strokeWidth={1.6} />
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-caption font-medium text-ink">结构化字段</span>
                  <Button
                    size="xs"
                    tone="ghost"
                    onClick={() => setFields((prev) => [...prev, { label: '', placeholder: '', fieldType: 'text' }])}
                  >
                    <Plus className="size-3.5" strokeWidth={1.6} />
                    添加字段
                  </Button>
                </div>
                {fields.map((field, index) => (
                  <div key={index} className="flex items-center gap-1.5">
                    <Input
                      aria-label={`字段名 ${index + 1}`}
                      className="w-28 shrink-0"
                      value={field.label}
                      onChange={(e) => setFields((prev) => prev.map((f, i) => (i === index ? { ...f, label: e.target.value } : f)))}
                      placeholder="字段名"
                    />
                    <Input
                      aria-label={`字段提示 ${index + 1}`}
                      className="min-w-0 flex-1"
                      value={field.placeholder ?? ''}
                      onChange={(e) => setFields((prev) => prev.map((f, i) => (i === index ? { ...f, placeholder: e.target.value } : f)))}
                      placeholder="填写提示（可选）"
                    />
                    <div className="flex shrink-0 items-center gap-0.5 rounded-md bg-well p-0.5">
                      {FIELD_TYPE_OPTIONS.map((opt) => {
                        const active = (field.fieldType ?? (field.multiline ? 'textarea' : 'text')) === opt.value
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() =>
                              setFields((prev) =>
                                prev.map((f, i) => (i === index ? { ...f, fieldType: opt.value, multiline: opt.value === 'textarea' } : f)),
                              )
                            }
                            className={cn(
                              'rounded px-1.5 py-0.5 text-micro transition-colors',
                              active ? 'bg-surface font-medium text-ink' : 'text-ink-2 hover:text-ink',
                            )}
                          >
                            {opt.label}
                          </button>
                        )
                      })}
                    </div>
                    <Button
                      size="xs"
                      tone="ghost"
                      aria-label={`移除字段 ${index + 1}`}
                      onClick={() => setFields((prev) => prev.filter((_, i) => i !== index))}
                    >
                      <X className="size-3.5" strokeWidth={1.6} />
                    </Button>
                  </div>
                ))}
              </div>
              <Field label="默认备注（可选）">
                <Textarea
                  rows={2}
                  value={defaultBody}
                  onChange={(e) => setDefaultBody(e.target.value)}
                  placeholder="新建便利贴时自动带出的说明文字…"
                />
              </Field>
              <div className="flex justify-end">
                <Button size="sm" disabled={saving || !name.trim() || !badge.trim()} onClick={() => void handleSave()}>
                  {editingId ? '保存模板修改' : '保存为自定义模板'}
                </Button>
              </div>
            </div>
          </Section>
        </div>
      </Sheet>

      <ConfirmDialog
        open={deleting !== null}
        title={`移除模板「${deleting?.name ?? ''}」？`}
        description="移除后该模板会从本地自定义模板列表删除；已经贴在画板上的便利贴不会受影响。"
        confirmLabel="移除"
        onClose={() => setDeleting(null)}
        onConfirm={() => {
          if (!deleting) return
          const id = deleting.id
          setDeleting(null)
          void onDeleteTemplate(id)
        }}
      />
    </>
  )
}

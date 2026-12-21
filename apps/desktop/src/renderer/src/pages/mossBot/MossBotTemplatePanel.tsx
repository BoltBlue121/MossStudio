import { Copy, Plus, RotateCcw, Search, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { MossBotStickyFieldType, MossBotStickyTemplate, MossBotStickyTemplateField, MossBotStickyTone } from '@shared/mossBot'
import { Button, ConfirmDialog, EmptyState, Field, Input, Pill, Switch, Textarea, cn } from '../../components/ui'
import { TEMPLATE_ICONS, TEMPLATE_TONES, getTemplateIcon, getTemplateToneDot } from './stickyMeta'

type KindTab = 'all' | 'studio' | 'bot' | 'custom'

const FILTER_TABS: Array<{ value: KindTab; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'studio', label: '功能' },
  { value: 'bot', label: 'Bot页' },
  { value: 'custom', label: '自定义' },
]

const FIELD_TYPE_OPTIONS: Array<{ value: MossBotStickyFieldType; label: string }> = [
  { value: 'text', label: '单行' },
  { value: 'textarea', label: '多行' },
  { value: 'tags', label: '标签' },
  { value: 'checklist', label: '清单' },
]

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

export interface TemplateOverrideInput {
  id: string
  name?: string
  badge?: string
  tone?: MossBotStickyTone
  description?: string
  icon?: string
  hidden?: boolean
  fields?: MossBotStickyTemplateField[]
  defaultBody?: string
}

export interface MossBotTemplatePanelProps {
  templates: MossBotStickyTemplate[]
  initialEditId?: string | null
  onUseTemplate: (template: MossBotStickyTemplate) => void
  onSaveTemplate: (input: TemplateSaveInput) => Promise<void>
  onDeleteTemplate: (id: string) => Promise<void>
  onSaveOverride: (input: TemplateOverrideInput) => Promise<void>
  onResetOverride: (id: string) => Promise<void>
}

/** 320px-clean single-column Sticky Kinds Manager rendered directly inside the Left Sidebar. */
export function MossBotTemplatePanel({
  templates,
  initialEditId,
  onUseTemplate,
  onSaveTemplate,
  onDeleteTemplate,
  onSaveOverride,
  onResetOverride,
}: MossBotTemplatePanelProps): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [tab, setTab] = useState<KindTab>('all')
  const [editingTarget, setEditingTarget] = useState<{ id?: string; builtin: boolean } | null>(null)
  const [lastInitialId, setLastInitialId] = useState<string | null | undefined>(undefined)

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

  const loadIntoEditor = (tpl: MossBotStickyTemplate, asCopy: boolean): void => {
    setEditingTarget(asCopy ? { builtin: false } : { id: tpl.id, builtin: Boolean(tpl.builtin) })
    setName(asCopy ? `${tpl.name} 副本` : tpl.name)
    setBadge(tpl.badge)
    setDescription(tpl.description ?? '')
    setTone(tpl.tone)
    setIcon(tpl.icon ?? 'sticky-note')
    setDefaultBody(tpl.defaultBody ?? '')
    setFields(tpl.fields.length ? tpl.fields.map((f) => ({ ...f })) : [])
  }

  if (initialEditId !== lastInitialId) {
    setLastInitialId(initialEditId)
    if (initialEditId) {
      const target = templates.find((t) => t.id === initialEditId)
      if (target) loadIntoEditor(target, false)
    }
  }

  const resetForm = (): void => {
    setEditingTarget(null)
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

  const q = query.trim().toLowerCase()
  const filtered = useMemo(() => {
    return templates.filter((tpl) => {
      const isBot = tpl.builtin && tpl.category === 'bot'
      const isStudio = tpl.builtin && tpl.category !== 'bot'
      if (tab === 'studio' && !isStudio) return false
      if (tab === 'bot' && !isBot) return false
      if (tab === 'custom' && tpl.builtin) return false
      if (!q) return true
      return `${tpl.name}\n${tpl.badge}\n${tpl.description ?? ''}\n${tpl.fields.map((f) => f.label).join(' ')}`.toLowerCase().includes(q)
    })
  }, [q, tab, templates])

  const handleSave = async (): Promise<void> => {
    if (!name.trim() || !badge.trim()) return
    const cleanFields = fields
      .map((f) => ({
        label: f.label.trim(),
        ...(f.placeholder?.trim() ? { placeholder: f.placeholder.trim() } : {}),
        ...(f.fieldType ? { fieldType: f.fieldType } : {}),
        ...(f.multiline || f.fieldType === 'textarea' ? { multiline: true } : {}),
      }))
      .filter((f) => f.label.length > 0)
    setSaving(true)
    try {
      if (editingTarget?.builtin && editingTarget.id) {
        await onSaveOverride({
          id: editingTarget.id,
          name: name.trim(),
          badge: badge.trim(),
          tone,
          description: description.trim(),
          icon,
          fields: cleanFields,
          defaultBody: defaultBody.trim(),
        })
      } else {
        await onSaveTemplate({
          ...(editingTarget?.id ? { id: editingTarget.id } : {}),
          name: name.trim(),
          badge: badge.trim(),
          tone,
          ...(description.trim() ? { description: description.trim() } : {}),
          icon,
          fields: cleanFields,
          ...(defaultBody.trim() ? { defaultBody: defaultBody.trim() } : {}),
        })
      }
      resetForm()
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-3 p-3" data-left-panel="templates">
      <div className="flex flex-col gap-1">
        <span className="text-control font-semibold text-ink">便利贴种类管理</span>
        <span className="text-micro text-ink-2">管理全部 MossStudio 功能便签、Bot 管理页与自定义模板</span>
      </div>

      <div className="flex items-center gap-1.5">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-ink-3" strokeWidth={1.6} />
          <Input
            aria-label="搜索便利贴种类"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索种类名称或标签…"
            className="pl-8"
            data-template-search
          />
        </div>
        {query ? (
          <Button size="xs" tone="ghost" onClick={() => setQuery('')}>
            清除
          </Button>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label="种类分类筛选">
        {FILTER_TABS.map((item) => (
          <button
            key={item.value}
            type="button"
            role="tab"
            aria-selected={tab === item.value}
            data-template-tab={item.value}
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

      <div className="flex flex-col gap-1.5">
        {filtered.length ? (
          filtered.map((tpl) => {
            const Icon = getTemplateIcon(tpl.icon)
            return (
              <div key={tpl.id} data-template-manage-item={tpl.id} className="flex flex-col gap-1.5 rounded-xl bg-well p-2.5">
                <div className="flex items-start gap-2">
                  <span className={cn('mt-1.5 size-2 shrink-0 rounded-full', getTemplateToneDot(tpl.tone))} aria-hidden="true" />
                  <Icon className="mt-0.5 size-3.5 shrink-0 text-ink-2" strokeWidth={1.6} aria-hidden="true" />
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div className="flex flex-wrap items-center gap-1">
                      <span className="text-caption font-medium text-ink">{tpl.name}</span>
                      <Pill tone={tpl.builtin ? 'neutral' : 'accent'}>{tpl.badge}</Pill>
                      {tpl.hasOverride ? <Pill tone="warn">已改</Pill> : null}
                    </div>
                    {tpl.description ? <span className="line-clamp-2 text-micro text-ink-2">{tpl.description}</span> : null}
                  </div>
                  {tpl.builtin ? (
                    <Switch
                      checked={!tpl.hidden}
                      aria-label={`在工具栏显示 ${tpl.name}`}
                      onCheckedChange={(visible) => void onSaveOverride({ id: tpl.id, hidden: !visible })}
                    />
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  <Button size="xs" tone="ghost" onClick={() => onUseTemplate(tpl)}>
                    贴到画板
                  </Button>
                  <Button size="xs" tone="ghost" onClick={() => loadIntoEditor(tpl, false)}>
                    编辑
                  </Button>
                  {tpl.builtin ? (
                    <>
                      <Button size="xs" tone="ghost" onClick={() => loadIntoEditor(tpl, true)}>
                        <Copy className="size-3" strokeWidth={1.6} />
                        复制
                      </Button>
                      {tpl.hasOverride ? (
                        <Button size="xs" tone="ghost" onClick={() => void onResetOverride(tpl.id)} data-template-reset={tpl.id}>
                          <RotateCcw className="size-3" strokeWidth={1.6} />
                          恢复默认
                        </Button>
                      ) : null}
                    </>
                  ) : (
                    <Button size="xs" tone="ghost-danger" onClick={() => setDeleting(tpl)}>
                      移除
                    </Button>
                  )}
                </div>
              </div>
            )
          })
        ) : (
          <EmptyState size="section" title="没有匹配的便利贴种类" description="清空搜索或切换分类。" />
        )}
      </div>

      <section className="flex flex-col gap-2.5 rounded-xl bg-well p-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-caption font-medium text-ink">
            {editingTarget?.builtin ? '编辑内置种类（展示与默认项）' : editingTarget?.id ? '编辑自定义种类' : '新建自定义种类'}
          </span>
          {editingTarget || name.trim() ? (
            <Button size="xs" tone="ghost" onClick={resetForm}>
              取消
            </Button>
          ) : null}
        </div>
        <Field label="名称">
          <Input aria-label="模板名称" value={name} onChange={(e) => setName(e.target.value)} placeholder="如：道具设定卡" />
        </Field>
        <Field label="标签">
          <Input aria-label="卡片标签" value={badge} onChange={(e) => setBadge(e.target.value)} placeholder="如：道具" />
        </Field>
        <Field label="说明">
          <Input aria-label="模板说明" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="一句话说明用途" />
        </Field>
        <div className="flex flex-wrap items-center gap-1">
          <span className="mr-0.5 text-micro text-ink-2">色调</span>
          {TEMPLATE_TONES.map((opt) => (
            <button
              key={opt.value}
              type="button"
              title={opt.label}
              aria-label={`模板色调：${opt.label}`}
              onClick={() => setTone(opt.value)}
              className={cn(
                'flex size-7 items-center justify-center rounded-full bg-surface transition-colors hover:bg-well-hover',
                tone === opt.value && 'ring-2 ring-accent',
              )}
            >
              <span className={cn('size-2.5 rounded-full', opt.dot)} />
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {TEMPLATE_ICONS.slice(0, 14).map((opt) => (
            <button
              key={opt.id}
              type="button"
              title={opt.label}
              aria-label={`模板图标：${opt.label}`}
              onClick={() => setIcon(opt.id)}
              className={cn(
                'flex size-7 items-center justify-center rounded-md bg-surface text-ink-2 transition-colors hover:text-ink',
                icon === opt.id && 'bg-accent-soft text-accent',
              )}
            >
              <opt.Icon className="size-3.5" strokeWidth={1.6} />
            </button>
          ))}
        </div>
        {editingTarget?.builtin && templates.find((t) => t.id === editingTarget.id)?.category === 'bot' ? null : (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <span className="text-micro font-medium text-ink">字段 ({fields.length})</span>
              <Button
                size="xs"
                tone="ghost"
                onClick={() => setFields((prev) => [...prev, { label: '', placeholder: '', fieldType: 'text' }])}
              >
                <Plus className="size-3" strokeWidth={1.6} />
                加字段
              </Button>
            </div>
            {fields.map((field, index) => (
              <div key={index} className="flex flex-col gap-1 rounded-lg bg-surface p-2">
                <div className="flex items-center gap-1">
                  <Input
                    aria-label={`字段名 ${index + 1}`}
                    value={field.label}
                    onChange={(e) => setFields((prev) => prev.map((f, i) => (i === index ? { ...f, label: e.target.value } : f)))}
                    placeholder="字段名"
                  />
                  <Button
                    size="xs"
                    tone="ghost"
                    aria-label={`移除字段 ${index + 1}`}
                    onClick={() => setFields((prev) => prev.filter((_, i) => i !== index))}
                  >
                    <X className="size-3.5" strokeWidth={1.6} />
                  </Button>
                </div>
                <div className="flex items-center gap-1">
                  <Input
                    aria-label={`字段提示 ${index + 1}`}
                    className="min-w-0 flex-1"
                    value={field.placeholder ?? ''}
                    onChange={(e) => setFields((prev) => prev.map((f, i) => (i === index ? { ...f, placeholder: e.target.value } : f)))}
                    placeholder="提示文字"
                  />
                  <div className="flex shrink-0 items-center gap-0.5 rounded bg-well p-0.5">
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
                            'rounded px-1 py-0.5 text-micro',
                            active ? 'bg-surface font-medium text-ink' : 'text-ink-2 hover:text-ink',
                          )}
                        >
                          {opt.label}
                        </button>
                      )
                    })}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
        <Field label="默认备注">
          <Textarea rows={2} value={defaultBody} onChange={(e) => setDefaultBody(e.target.value)} placeholder="可选默认文字…" />
        </Field>
        <div className="flex justify-end">
          <Button size="xs" tone="secondary" disabled={saving || !name.trim() || !badge.trim()} onClick={() => void handleSave()}>
            {editingTarget?.builtin ? '保存覆盖' : editingTarget?.id ? '保存修改' : '新建种类'}
          </Button>
        </div>
      </section>

      <ConfirmDialog
        open={deleting !== null}
        title={`移除种类「${deleting?.name ?? ''}」？`}
        description="已贴在画板上的便利贴不会受影响。"
        confirmLabel="移除"
        onClose={() => setDeleting(null)}
        onConfirm={() => {
          if (!deleting) return
          const id = deleting.id
          setDeleting(null)
          void onDeleteTemplate(id)
        }}
      />
    </div>
  )
}

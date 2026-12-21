import { BookmarkPlus, CheckSquare, ExternalLink, Link2, Pin, Plus, Send, Settings2, Square, Trash2, Unlink, X } from 'lucide-react'
import { useState } from 'react'
import type { MossBotChecklistItem, MossBotStickyCard, MossBotStickyField, MossBotStickyLink, MossBotStickyTemplate } from '@shared/mossBot'
import type { ProjectCanvas, Settings } from '@shared/types'
import { Notice } from '../../components/common/Notice'
import { Button, Field, Input, Pill, Textarea, cn } from '../../components/ui'
import { FEATURE_FLAG_LABEL, TEMPLATE_TONES, getFeatureBinding, getTemplateIcon, resolveCanonicalTemplateId } from './stickyMeta'

export interface StickyInspectorActions {
  onCreateCanvasFromSticky: (card: MossBotStickyCard) => void
  onApplyStickyToCanvas?: (card: MossBotStickyCard) => void
  onApplyRegionsFromSticky?: (card: MossBotStickyCard) => void
  onPickGalleryFromSticky?: (card: MossBotStickyCard) => void
  onCreateStyleFromSticky: (card: MossBotStickyCard) => void
  onCreateUpscaleFromSticky: (card: MossBotStickyCard) => void
  onOpenRoute: (route: '/manga' | '/training' | '/models' | '/settings/remote' | '/settings/image-edit' | '/settings/features') => void
  onOpenGbc: () => void
  onOpenStudioCanvas: (canvasId: string) => void
  onSendToBot: (card: MossBotStickyCard, instruction?: string) => void
  onOpenTemplateEditor: (templateId?: string) => void
  onSaveAsCustomTemplate: (card: MossBotStickyCard) => void
  onTogglePinBookmark?: (card: MossBotStickyCard) => void
  onStartLink: (cardId: string) => void
  onUnlink: (fromId: string, toId: string) => void
  onDelete: (cardId: string) => void
}

export interface MossBotStickyInspectorProps {
  card: MossBotStickyCard
  links: readonly MossBotStickyLink[]
  allStickies: readonly MossBotStickyCard[]
  canvases: readonly ProjectCanvas[]
  templates: readonly MossBotStickyTemplate[]
  settings: Settings | null
  linkingFromId: string | null
  pinnedToTop?: boolean
  onUpdate: (patch: Partial<MossBotStickyCard>) => void
  actions: StickyInspectorActions
}

/** Spacious, dead-simple Left Sidebar editor and real MossStudio action launcher for any selected sticky card. */
export function MossBotStickyInspector({
  card,
  links,
  allStickies,
  canvases,
  templates,
  settings,
  linkingFromId,
  pinnedToTop = false,
  onUpdate,
  actions,
}: MossBotStickyInspectorProps): React.JSX.Element {
  const [draftTitle, setDraftTitle] = useState(card.title)
  const [draftBadge, setDraftBadge] = useState(card.badge ?? '')
  const [draftBody, setDraftBody] = useState(card.body)
  const [draftFields, setDraftFields] = useState<MossBotStickyField[]>(card.fields ?? [])
  const [draftNeg, setDraftNeg] = useState(card.negativePrompt ?? '')
  const [draftSize, setDraftSize] = useState(card.sizeHint ?? '')
  const [newCheckText, setNewCheckText] = useState('')
  const [syncedKey, setSyncedKey] = useState(`${card.id}@${card.updatedAt}`)

  const currentKey = `${card.id}@${card.updatedAt}`
  if (currentKey !== syncedKey) {
    setSyncedKey(currentKey)
    setDraftTitle(card.title)
    setDraftBadge(card.badge ?? '')
    setDraftBody(card.body)
    setDraftFields(card.fields ?? [])
    setDraftNeg(card.negativePrompt ?? '')
    setDraftSize(card.sizeHint ?? '')
  }

  const canonicalId = resolveCanonicalTemplateId(card.templateId)
  const binding = getFeatureBinding(card.templateId)
  const tpl = card.templateId ? templates.find((t) => t.id === canonicalId || t.id === card.templateId) : undefined
  const Icon = getTemplateIcon(tpl?.icon)
  const flagOff = Boolean(binding?.featureFlag && settings?.[binding.featureFlag] !== true)
  const isStructured = card.kind === 'custom' || Boolean(card.badge?.trim()) || (card.fields?.length ?? 0) > 0
  const checklist = card.checklist ?? []
  const relatedLinks = links.filter((l) => l.fromId === card.id || l.toId === card.id)

  const buildFieldSummary = (fields: readonly MossBotStickyField[], body: string): string => {
    const preview = fields
      .filter((f) => f.label.trim() && f.value.trim())
      .slice(0, 2)
      .map((f) => `${f.label.trim()}：${f.value.trim()}`)
      .join(' · ')
    return (preview || body.trim().split(/\r?\n/)[0] || card.summary).slice(0, 180)
  }

  const commit = (nextFields = draftFields): void => {
    const title = draftTitle.trim() || card.title
    const badge = draftBadge.trim()
    const summary = isStructured ? buildFieldSummary(nextFields, draftBody) : (draftBody.trim().split(/\r?\n/)[0]?.slice(0, 180) ?? '')
    onUpdate({
      title,
      body: draftBody,
      summary: summary || card.summary,
      ...(isStructured ? { badge, fields: nextFields } : {}),
      ...(card.kind === 'prompt' ? { negativePrompt: draftNeg, sizeHint: draftSize } : {}),
    })
  }

  const resolvePeerTitle = (id: string): string => {
    const s = allStickies.find((c) => c.id === id)
    if (s) return s.title
    const c = canvases.find((item) => item.id === id)
    if (c) return c.title
    return id
  }

  const renderPrimaryActions = (): React.JSX.Element => {
    const send = (instruction: string, label: string) => (
      <Button size="xs" tone="secondary" onClick={() => actions.onSendToBot(card, instruction)}>
        <Send className="size-3.5" strokeWidth={1.6} />
        {label}
      </Button>
    )
    return (
      <div className="flex flex-wrap gap-1.5" data-sticky-inspector-actions>
        {canonicalId === 'tpl-studio-gen' || card.kind === 'prompt' ? (
          <>
            <Button size="xs" tone="primary" onClick={() => actions.onCreateCanvasFromSticky(card)}>
              <Plus className="size-3.5" strokeWidth={1.6} />
              一键新建画面
            </Button>
            {actions.onApplyStickyToCanvas ? (
              <Button size="xs" tone="secondary" onClick={() => actions.onApplyStickyToCanvas?.(card)} data-sticky-apply-canvas>
                应用到当前画面
              </Button>
            ) : null}
            {send('请根据这张画面配方便利贴在当前画板创建或更新画面并生成', '发给 Bot 生成')}
          </>
        ) : canonicalId === 'tpl-studio-style' ? (
          <>
            <Button size="xs" tone="primary" onClick={() => actions.onCreateStyleFromSticky(card)}>
              <Plus className="size-3.5" strokeWidth={1.6} />
              一键新建风格卡
            </Button>
            <Button size="xs" tone="secondary" onClick={() => actions.onOpenRoute('/models')}>
              <ExternalLink className="size-3.5" strokeWidth={1.6} />
              模型库
            </Button>
          </>
        ) : canonicalId === 'tpl-studio-upscale' ? (
          <>
            <Button size="xs" tone="primary" onClick={() => actions.onCreateUpscaleFromSticky(card)}>
              <Plus className="size-3.5" strokeWidth={1.6} />
              一键新建放大卡
            </Button>
            {send('请按这张高清放大便利贴的倍率与幅度配置放大节点', '发给 Bot 放大')}
          </>
        ) : canonicalId === 'tpl-studio-regions' ? (
          <>
            {actions.onApplyRegionsFromSticky ? (
              <Button size="xs" tone="secondary" onClick={() => actions.onApplyRegionsFromSticky?.(card)} data-sticky-apply-regions>
                <Plus className="size-3.5" strokeWidth={1.6} />
                一键写入区域
              </Button>
            ) : null}
            {send('请把这张空间布局便利贴写入当前选中画面的区域和文字框', '发给 Bot 写入区域')}
          </>
        ) : canonicalId === 'tpl-studio-wire' ? (
          <>
            {actions.onPickGalleryFromSticky ? (
              <Button size="xs" tone="secondary" onClick={() => actions.onPickGalleryFromSticky?.(card)} data-sticky-pick-gallery>
                <Plus className="size-3.5" strokeWidth={1.6} />
                从作品库导图
              </Button>
            ) : null}
            {send('请按这张参考与连线便利贴配置当前画面的输入连线', '发给 Bot 连线')}
          </>
        ) : canonicalId === 'tpl-image-edit' ? (
          <>
            <Button size="xs" tone="secondary" onClick={() => actions.onOpenRoute('/settings/image-edit')}>
              <ExternalLink className="size-3.5" strokeWidth={1.6} />
              重绘渠道设置
            </Button>
            {send('请按这张外接重绘便利贴执行外接重绘（执行前向我确认费用）', '发给 Bot 重绘')}
          </>
        ) : canonicalId === 'tpl-gbc-parse' ? (
          <>
            <Button size="xs" tone="primary" disabled={flagOff} onClick={actions.onOpenGbc}>
              <ExternalLink className="size-3.5" strokeWidth={1.6} />
              打开看图拆区域
            </Button>
            {send('请按这张看图拆区域便利贴的参数拆解图片', '发给 Bot 拆图')}
          </>
        ) : canonicalId === 'tpl-manga' ? (
          <>
            <Button size="xs" tone="primary" onClick={() => actions.onOpenRoute('/manga')}>
              <ExternalLink className="size-3.5" strokeWidth={1.6} />
              打开漫画页
            </Button>
            {send('请把这张漫画连载便利贴的规划同步到漫画页', '发给 Bot 同步漫画')}
          </>
        ) : canonicalId === 'tpl-training' ? (
          <>
            <Button size="xs" tone="primary" disabled={flagOff} onClick={() => actions.onOpenRoute('/training')}>
              <ExternalLink className="size-3.5" strokeWidth={1.6} />
              打开训练页
            </Button>
            {send('请根据这张 LoRA 训练便利贴检查并配置训练草稿', '发给 Bot 配置训练')}
          </>
        ) : canonicalId === 'tpl-remote-host' ? (
          <>
            <Button size="xs" tone="secondary" onClick={() => actions.onOpenRoute('/settings/remote')}>
              <ExternalLink className="size-3.5" strokeWidth={1.6} />
              远程主机设置
            </Button>
            {send('请检查这张远程算力便利贴指定的远程主机状态', '发给 Bot 检测')}
          </>
        ) : canonicalId === 'tpl-review' ? (
          send('请把这张审片记录便利贴写入评审系统并提出下轮修正方案', '发给 Bot 记录审片')
        ) : (
          <Button size="xs" tone="secondary" onClick={() => actions.onSendToBot(card)}>
            <Send className="size-3.5" strokeWidth={1.6} />
            发给 Bot
          </Button>
        )}
        {card.studioCanvasId ? (
          <Button size="xs" tone="ghost" onClick={() => actions.onOpenStudioCanvas(card.studioCanvasId!)}>
            定位关联画面
          </Button>
        ) : null}
      </div>
    )
  }

  return (
    <div className="flex min-w-0 flex-col gap-3 p-3 pb-8" data-left-panel="sticky" data-sticky-inspector={card.id}>
      {/* Header identity */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <Icon className="size-4 shrink-0 text-ink-2" strokeWidth={1.6} aria-hidden="true" />
            <span className="truncate text-control font-semibold text-ink">{tpl?.name ?? (card.badge?.trim() || '便利贴')}</span>
            {binding ? <Pill tone="accent">{binding.label}</Pill> : null}
          </div>
          {tpl?.description ? <span className="text-micro text-ink-2">{tpl.description}</span> : null}
        </div>
      </div>

      {flagOff && binding?.featureFlag ? (
        <Notice
          tone="warn"
          title={`「${FEATURE_FLAG_LABEL[binding.featureFlag]}」当前未开启`}
          action={
            <Button size="xs" onClick={() => actions.onOpenRoute('/settings/features')}>
              去开启
            </Button>
          }
        >
          在「设置 › 功能」开启后即可直接调用对应能力。
        </Notice>
      ) : null}

      {/* Primary real MossStudio actions */}
      {renderPrimaryActions()}

      {/* Title, badge, and tone */}
      <div className="flex flex-col gap-2.5 rounded-xl bg-well p-2.5">
        <Field label="标题">
          <Input
            aria-label="便利贴标题"
            value={draftTitle}
            onChange={(e) => setDraftTitle(e.target.value)}
            onBlur={() => commit()}
            placeholder="标题"
          />
        </Field>
        {isStructured ? (
          <Field label="类型标签">
            <Input
              aria-label="卡片类型标签"
              value={draftBadge}
              onChange={(e) => setDraftBadge(e.target.value)}
              onBlur={() => commit()}
              placeholder="如 生成、风格、角色卡"
            />
          </Field>
        ) : null}
        <div className="flex flex-wrap items-center gap-1">
          <span className="mr-0.5 text-micro text-ink-2">色调</span>
          {TEMPLATE_TONES.map((opt) => (
            <button
              key={opt.value}
              type="button"
              title={opt.label}
              aria-label={`色调：${opt.label}`}
              onClick={() => onUpdate({ tone: opt.value })}
              className={cn(
                'flex size-7 items-center justify-center rounded-full bg-surface transition-colors hover:bg-well-hover',
                card.tone === opt.value && 'ring-2 ring-accent',
              )}
            >
              <span className={cn('size-2.5 rounded-full', opt.dot)} />
            </button>
          ))}
        </div>
      </div>

      {/* Checklist or structured fields or freeform body */}
      {card.kind === 'checklist' ? (
        <section className="flex flex-col gap-2 rounded-xl bg-well p-2.5">
          <span className="text-caption font-medium text-ink">清单条目 ({checklist.length})</span>
          {checklist.map((item) => (
            <div key={item.id} className="flex items-center gap-1.5 rounded-lg bg-surface px-2 py-1">
              <button
                type="button"
                className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                onClick={() => {
                  const next: MossBotChecklistItem[] = checklist.map((x) => (x.id === item.id ? { ...x, done: !x.done } : x))
                  onUpdate({ checklist: next, summary: `已完成 ${next.filter((x) => x.done).length}/${next.length} 项` })
                }}
              >
                {item.done ? (
                  <CheckSquare className="size-3.5 shrink-0 text-ok" strokeWidth={1.6} />
                ) : (
                  <Square className="size-3.5 shrink-0 text-ink-3" strokeWidth={1.6} />
                )}
                <span
                  className={cn('min-w-0 flex-1 text-caption text-ink [overflow-wrap:anywhere]', item.done && 'text-ink-3 line-through')}
                >
                  {item.text}
                </span>
              </button>
              <Button
                size="xs"
                tone="ghost"
                aria-label="移除条目"
                onClick={() => {
                  const next = checklist.filter((x) => x.id !== item.id)
                  onUpdate({
                    checklist: next,
                    summary: next.length ? `已完成 ${next.filter((x) => x.done).length}/${next.length} 项` : '空清单',
                  })
                }}
              >
                <X className="size-3.5" strokeWidth={1.6} />
              </Button>
            </div>
          ))}
          <div className="flex items-center gap-1.5">
            <Input
              aria-label="新增清单项"
              value={newCheckText}
              onChange={(e) => setNewCheckText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && newCheckText.trim()) {
                  e.preventDefault()
                  const next: MossBotChecklistItem[] = [
                    ...checklist,
                    { id: `chk-${Date.now().toString(36)}`, text: newCheckText.trim(), done: false },
                  ]
                  setNewCheckText('')
                  onUpdate({ checklist: next, summary: `已完成 ${next.filter((x) => x.done).length}/${next.length} 项` })
                }
              }}
              placeholder="添加待办项…"
            />
            <Button
              size="xs"
              tone="secondary"
              onClick={() => {
                if (!newCheckText.trim()) return
                const next: MossBotChecklistItem[] = [
                  ...checklist,
                  { id: `chk-${Date.now().toString(36)}`, text: newCheckText.trim(), done: false },
                ]
                setNewCheckText('')
                onUpdate({ checklist: next, summary: `已完成 ${next.filter((x) => x.done).length}/${next.length} 项` })
              }}
            >
              添加
            </Button>
          </div>
        </section>
      ) : isStructured ? (
        <section className="flex flex-col gap-2 rounded-xl bg-well p-2.5">
          <div className="flex items-center justify-between">
            <span className="text-caption font-medium text-ink">结构化字段</span>
            <Button
              size="xs"
              tone="ghost"
              data-sticky-add-field
              onClick={() => {
                const next: MossBotStickyField[] = [...draftFields, { id: `fld-${Date.now().toString(36)}`, label: '新字段', value: '' }]
                setDraftFields(next)
                commit(next)
              }}
            >
              <Plus className="size-3.5" strokeWidth={1.6} />
              加字段
            </Button>
          </div>
          {draftFields.map((field) => (
            <div key={field.id} className="flex flex-col gap-1 rounded-lg bg-surface p-2">
              <div className="flex items-center gap-1">
                <Input
                  aria-label="字段名"
                  value={field.label}
                  onChange={(e) => setDraftFields((prev) => prev.map((f) => (f.id === field.id ? { ...f, label: e.target.value } : f)))}
                  onBlur={() => commit()}
                  placeholder="字段名"
                />
                <Button
                  size="xs"
                  tone="ghost"
                  aria-label="移除字段"
                  onClick={() => {
                    const next = draftFields.filter((f) => f.id !== field.id)
                    setDraftFields(next)
                    commit(next)
                  }}
                >
                  <X className="size-3.5" strokeWidth={1.6} />
                </Button>
              </div>
              {field.multiline ? (
                <Textarea
                  aria-label={field.label || '字段内容'}
                  rows={2}
                  value={field.value}
                  onChange={(e) => setDraftFields((prev) => prev.map((f) => (f.id === field.id ? { ...f, value: e.target.value } : f)))}
                  onBlur={() => commit()}
                  placeholder="填写内容…"
                />
              ) : (
                <Input
                  aria-label={field.label || '字段内容'}
                  value={field.value}
                  onChange={(e) => setDraftFields((prev) => prev.map((f) => (f.id === field.id ? { ...f, value: e.target.value } : f)))}
                  onBlur={() => commit()}
                  placeholder="填写内容…"
                />
              )}
            </div>
          ))}
          <Field label="补充备注">
            <Textarea
              aria-label="便利贴内容"
              rows={2}
              value={draftBody}
              onChange={(e) => setDraftBody(e.target.value)}
              onBlur={() => commit()}
              placeholder="补充说明（可选）…"
            />
          </Field>
        </section>
      ) : (
        <section className="flex flex-col gap-2 rounded-xl bg-well p-2.5">
          <Field label={card.kind === 'prompt' ? '画面描述' : '内容'}>
            <Textarea
              aria-label="便利贴内容"
              rows={card.kind === 'prompt' ? 4 : 5}
              value={draftBody}
              onChange={(e) => setDraftBody(e.target.value)}
              onBlur={() => commit()}
              placeholder={card.kind === 'prompt' ? '输入画面描述或提示词…' : '写下灵感、设定或备注…'}
            />
          </Field>
          {card.kind === 'prompt' ? (
            <>
              <Field label="不想出现的内容">
                <Input
                  aria-label="不想出现的内容"
                  value={draftNeg}
                  onChange={(e) => setDraftNeg(e.target.value)}
                  onBlur={() => commit()}
                  placeholder="可选"
                />
              </Field>
              <Field label="画幅尺寸">
                <Input
                  aria-label="画幅与尺寸"
                  value={draftSize}
                  onChange={(e) => setDraftSize(e.target.value)}
                  onBlur={() => commit()}
                  placeholder="如 1024×1536"
                />
              </Field>
            </>
          ) : null}
        </section>
      )}

      {/* Connections */}
      <section className="flex flex-col gap-1.5 rounded-xl bg-well p-2.5">
        <div className="flex items-center justify-between">
          <span className="text-caption font-medium text-ink">连线 ({relatedLinks.length})</span>
          <Button size="xs" tone="ghost" onClick={() => actions.onStartLink(card.id)}>
            <Link2 className="size-3.5" strokeWidth={1.6} />
            {linkingFromId === card.id ? '取消连线' : '添加连线'}
          </Button>
        </div>
        {relatedLinks.map((link) => {
          const peerId = link.fromId === card.id ? link.toId : link.fromId
          return (
            <div key={link.id} className="flex items-center justify-between gap-2 rounded-lg bg-surface px-2 py-1 text-caption">
              <span className="min-w-0 truncate text-ink">{resolvePeerTitle(peerId)}</span>
              <Button size="xs" tone="ghost" aria-label="断开连线" onClick={() => actions.onUnlink(link.fromId, link.toId)}>
                <Unlink className="size-3" strokeWidth={1.6} />
              </Button>
            </div>
          )
        })}
      </section>

      {/* Secondary management actions */}
      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
        {actions.onTogglePinBookmark ? (
          <Button
            size="xs"
            tone={pinnedToTop ? 'secondary' : 'ghost'}
            aria-pressed={pinnedToTop}
            data-sticky-pin-bookmark
            onClick={() => actions.onTogglePinBookmark?.(card)}
          >
            <Pin className="size-3.5" strokeWidth={1.6} />
            {pinnedToTop ? '取消顶端钉选' : '钉到顶端书签'}
          </Button>
        ) : null}
        <Button size="xs" tone="ghost" onClick={() => actions.onOpenTemplateEditor(canonicalId ?? card.templateId)}>
          <Settings2 className="size-3.5" strokeWidth={1.6} />
          管理 / 编辑此种类
        </Button>
        {isStructured ? (
          <Button
            size="xs"
            tone="ghost"
            data-sticky-save-template
            onClick={() => {
              commit()
              actions.onSaveAsCustomTemplate({
                ...card,
                title: draftTitle.trim() || card.title,
                badge: draftBadge.trim() || card.badge,
                fields: draftFields,
                body: draftBody,
              })
            }}
          >
            <BookmarkPlus className="size-3.5" strokeWidth={1.6} />
            存为自定义种类
          </Button>
        ) : null}
        <Button size="xs" tone="ghost-danger" onClick={() => actions.onDelete(card.id)}>
          <Trash2 className="size-3.5" strokeWidth={1.6} />
          删除便利贴
        </Button>
      </div>
    </div>
  )
}

import { Search } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { MossBotSkill } from '@shared/mossBot'
import { Button, ConfirmDialog, EmptyState, Field, Input, Pill, Switch, Textarea, cn } from '../../components/ui'

type SkillTab = 'all' | 'builtin' | 'distilled' | 'custom'

const FILTER_TABS: Array<{ value: SkillTab; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'builtin', label: '内置' },
  { value: 'distilled', label: '提炼' },
  { value: 'custom', label: '自定义' },
]

export interface MossBotSkillPanelProps {
  skills: MossBotSkill[]
  selfEditEnabled?: boolean
  onToggleSelfEdit?: (enabled: boolean) => void
  onToggleSkill: (slug: string, enabled: boolean) => Promise<void>
  onSaveSkill: (input: { slug?: string; name: string; description: string; content: string }) => Promise<void>
  onDeleteSkill: (slug: string) => Promise<void>
  onDistillFromMemory?: () => void
}

/** 320px-clean single-column Skills & Guidelines manager rendered inside the Left Sidebar. */
export function MossBotSkillPanel({
  skills,
  selfEditEnabled = false,
  onToggleSelfEdit,
  onToggleSkill,
  onSaveSkill,
  onDeleteSkill,
  onDistillFromMemory,
}: MossBotSkillPanelProps): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [tab, setTab] = useState<SkillTab>('all')
  const [previewSlug, setPreviewSlug] = useState<string | null>(null)
  const [editingSlug, setEditingSlug] = useState<string | undefined>(undefined)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [content, setContent] = useState('')
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState<MossBotSkill | null>(null)

  const q = query.trim().toLowerCase()
  const filtered = useMemo(() => {
    if (!q) return skills
    return skills.filter((skill) =>
      `${skill.name}\n${skill.slug}\n${skill.description}\n${skill.evidenceSummary ?? ''}\n${(skill.derivedFrom ?? []).join(' ')}`
        .toLowerCase()
        .includes(q),
    )
  }, [q, skills])

  const coreBuiltins = filtered.filter((item) => item.builtin && !item.slug.startsWith('workflow-'))
  const scenarioPlaybooks = filtered.filter((item) => item.builtin && item.slug.startsWith('workflow-'))
  const distilledSkills = filtered.filter((item) => !item.builtin && item.source === 'distilled')
  const customSkills = filtered.filter((item) => !item.builtin && item.source !== 'distilled')

  const renderCard = (skill: MossBotSkill, kind: 'builtin' | 'distilled' | 'custom'): React.JSX.Element => {
    const expanded = previewSlug === skill.slug
    return (
      <div
        key={skill.slug}
        data-distilled-skill={kind === 'distilled' ? skill.slug : undefined}
        className="flex flex-col gap-1.5 rounded-xl bg-well p-2.5"
      >
        <div className="flex items-start gap-2">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex flex-wrap items-center gap-1">
              <span className="text-caption font-medium text-ink [overflow-wrap:anywhere]">{skill.name}</span>
              {kind === 'distilled' ? <Pill tone={skill.enabled ? 'ok' : 'warn'}>{skill.enabled ? '已启用' : '待启用草稿'}</Pill> : null}
            </div>
            <span className="line-clamp-2 text-micro text-ink-2 [overflow-wrap:anywhere]">
              {kind === 'distilled' && skill.evidenceSummary ? skill.evidenceSummary : skill.description}
            </span>
          </div>
          <Switch checked={skill.enabled} onCheckedChange={(checked) => void onToggleSkill(skill.slug, checked)} aria-label={skill.name} />
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <Button size="xs" tone="ghost" onClick={() => setPreviewSlug(expanded ? null : skill.slug)}>
            {expanded ? '收起' : '查看'}
          </Button>
          {!skill.builtin ? (
            <>
              <Button
                size="xs"
                tone="ghost"
                onClick={() => {
                  setEditingSlug(skill.slug)
                  setName(skill.name)
                  setDescription(skill.description)
                  setContent(skill.content)
                }}
              >
                编辑
              </Button>
              <Button size="xs" tone="ghost-danger" onClick={() => setDeleting(skill)}>
                移除
              </Button>
            </>
          ) : null}
        </div>
        {expanded ? (
          <pre className="max-h-48 overflow-y-auto whitespace-pre-wrap rounded-lg bg-surface p-2 font-mono text-micro text-ink-2 [overflow-wrap:anywhere]">
            {skill.content}
          </pre>
        ) : null}
      </div>
    )
  }

  return (
    <div className="flex min-w-0 flex-col gap-3 p-3" data-left-panel="skills">
      <div className="flex flex-col gap-1">
        <span className="text-control font-semibold text-ink">技能与规范</span>
        <span className="text-micro text-ink-2">Moss Bot 会按需读取已启用的技能规范</span>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-well p-2.5 text-micro text-ink-2">
        <span>
          {q ? `匹配 ${filtered.length} / ${skills.length}` : `共 ${skills.length} 项`} · 已启用 {skills.filter((s) => s.enabled).length}
        </span>
        <div className="flex items-center gap-1">
          {onDistillFromMemory ? (
            <Button size="xs" tone="secondary" data-moss-bot-distill-btn onClick={onDistillFromMemory}>
              提炼技能
            </Button>
          ) : null}
          {onToggleSelfEdit ? (
            <Button
              size="xs"
              tone={selfEditEnabled ? 'secondary' : 'ghost'}
              data-skills-self-edit-btn
              onClick={() => onToggleSelfEdit(!selfEditEnabled)}
            >
              {selfEditEnabled ? '退出编辑' : '编辑模式'}
            </Button>
          ) : null}
        </div>
      </div>

      <div className="flex items-center gap-1.5">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-ink-3" strokeWidth={1.6} />
          <Input
            aria-label="搜索技能"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索技能名称或来源…"
            className="pl-8"
            data-skills-search
          />
        </div>
        {query ? (
          <Button size="xs" tone="ghost" onClick={() => setQuery('')}>
            清除
          </Button>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label="技能分类筛选">
        {FILTER_TABS.map((item) => (
          <button
            key={item.value}
            type="button"
            role="tab"
            aria-selected={tab === item.value}
            data-skills-tab={item.value}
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

      {tab === 'all' || tab === 'builtin' ? (
        <>
          <section className="flex flex-col gap-1.5" data-skills-section="core">
            <span className="text-caption font-medium text-ink">核心内置技能 ({coreBuiltins.length})</span>
            {coreBuiltins.length ? (
              coreBuiltins.map((s) => renderCard(s, 'builtin'))
            ) : (
              <EmptyState size="section" title="没有匹配的核心技能" description="清空搜索查看全部。" />
            )}
          </section>
          <section className="flex flex-col gap-1.5" data-skills-section="playbooks">
            <div className="flex items-center justify-between gap-2">
              <span className="text-caption font-medium text-ink">场景工作流剧本 ({scenarioPlaybooks.length})</span>
              <span className="text-micro text-ink-2">单选路由</span>
            </div>
            {scenarioPlaybooks.length ? (
              scenarioPlaybooks.map((s) => renderCard(s, 'builtin'))
            ) : (
              <EmptyState size="section" title="没有匹配的剧本" description="清空搜索查看全部。" />
            )}
          </section>
        </>
      ) : null}

      {tab === 'all' || tab === 'distilled' ? (
        <section className="flex flex-col gap-1.5">
          <span className="text-caption font-medium text-ink">记忆提炼技能 ({distilledSkills.length})</span>
          {distilledSkills.length ? (
            distilledSkills.map((s) => renderCard(s, 'distilled'))
          ) : (
            <EmptyState size="section" title={q ? '没有匹配的提炼技能' : '还没有提炼技能'} description="可从全局记忆整理出待启用草稿。" />
          )}
        </section>
      ) : null}

      {tab === 'all' || tab === 'custom' ? (
        <section className="flex flex-col gap-1.5">
          <span className="text-caption font-medium text-ink">自定义技能 ({customSkills.length})</span>
          {customSkills.length ? (
            customSkills.map((s) => renderCard(s, 'custom'))
          ) : (
            <EmptyState size="section" title={q ? '没有匹配的自定义技能' : '还没有自定义技能'} description="在下方沉淀个人创作 SOP。" />
          )}
        </section>
      ) : null}

      <section className="flex flex-col gap-2 rounded-xl bg-well p-2.5">
        <div className="flex items-center justify-between">
          <span className="text-caption font-medium text-ink">{editingSlug ? '编辑自定义技能' : '新增自定义技能'}</span>
          {editingSlug ? (
            <Button
              size="xs"
              tone="ghost"
              onClick={() => {
                setEditingSlug(undefined)
                setName('')
                setDescription('')
                setContent('')
              }}
            >
              取消
            </Button>
          ) : null}
        </div>
        <Field label="技能名称">
          <Input aria-label="技能名称" value={name} onChange={(e) => setName(e.target.value)} placeholder="如：角色一致性检查" />
        </Field>
        <Field label="适用说明">
          <Input aria-label="适用说明" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="何时读取该技能" />
        </Field>
        <Field label="技能正文">
          <Textarea
            aria-label="技能正文"
            rows={4}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="Markdown 规范…"
          />
        </Field>
        <div className="flex justify-end">
          <Button
            size="xs"
            tone="secondary"
            disabled={saving || !name.trim() || !description.trim() || !content.trim()}
            onClick={() => {
              setSaving(true)
              void onSaveSkill({ slug: editingSlug, name: name.trim(), description: description.trim(), content: content.trim() })
                .then(() => {
                  setEditingSlug(undefined)
                  setName('')
                  setDescription('')
                  setContent('')
                })
                .finally(() => setSaving(false))
            }}
          >
            {editingSlug ? '更新技能' : '添加技能'}
          </Button>
        </div>
      </section>

      <ConfirmDialog
        open={deleting !== null}
        title={`移除技能「${deleting?.name ?? ''}」？`}
        description="移除后该技能文件将从本地删除。"
        confirmLabel="移除"
        onClose={() => setDeleting(null)}
        onConfirm={() => {
          if (!deleting) return
          const slug = deleting.slug
          setDeleting(null)
          void onDeleteSkill(slug)
        }}
      />
    </div>
  )
}

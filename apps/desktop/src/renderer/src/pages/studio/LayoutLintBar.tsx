import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, Lock, Wrench } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { ProjectCanvas } from '@shared/types'
import {
  applyAllSafeLayoutFixes,
  applyLayoutLintFix,
  lintLayoutCanvas,
  safeAutoFix,
  type LayoutLintIssue,
  type LayoutLintApplyResult,
} from '@shared/layoutLint'
import { Button, ConfirmDialog, cn } from '../../components/ui'

/**
 * Compact MOSS layout composition linter & one-click undoable auto-fix bar.
 * Shown at the top of InspectorPanel for editable `layout` canvases.
 */
export function LayoutLintBar({
  canvas,
  effectiveCaption,
  onSelectRegion,
  onApplyCanvas,
}: {
  canvas: ProjectCanvas
  effectiveCaption?: string
  onSelectRegion: (id: string | null) => void
  onApplyCanvas: (update: (current: ProjectCanvas) => ProjectCanvas) => void
}): React.JSX.Element {
  const report = useMemo(() => lintLayoutCanvas(canvas, { effectiveCaption }), [canvas, effectiveCaption])
  const [expanded, setExpanded] = useState(false)
  const [last, setLast] = useState<LayoutLintApplyResult | null>(null)
  const [preview, setPreview] = useState<{ source: ProjectCanvas; result: LayoutLintApplyResult; description: string } | null>(null)
  const feedback =
    last?.canvas === canvas ? (
      <span role="status" className="text-micro text-ink-2">
        已修复 {last.appliedFixIds.length} 项，跳过锁定区域 {last.skippedLockedLayerIds.length} 个，待手动处理{' '}
        {report.issues.filter((i) => !i.blockedByLock && !safeAutoFix(i.fix)).length} 项
      </span>
    ) : null

  if (report.issues.length === 0) {
    return (
      <div
        data-layout-lint
        data-lint-status="ok"
        className="flex items-center gap-2 rounded-lg bg-well/70 px-2.5 py-2 text-caption text-ink-2"
      >
        <CheckCircle2 className="size-3.5 shrink-0 text-ink-2" strokeWidth={1.8} />
        <span>构图体检通过 · 无构图隐患</span>
        {feedback}
      </div>
    )
  }

  const commit = (result: LayoutLintApplyResult): void => {
    setLast(result)
    onApplyCanvas((current) => (current === canvas ? result.canvas : current))
  }

  const applyOne = (issue: LayoutLintIssue): void => {
    if (!issue.fix) return
    const result = applyLayoutLintFix(canvas, issue.id, { effectiveCaption })
    if (safeAutoFix(issue.fix)) return commit(result)
    const after = result.canvas.layers.find((layer) => layer.id === issue.layerId)
    const description = issue.fix.type === 'SET_LAYER_KIND' ? `将「${after?.caption}」从人物改为物体。` : `转换后：${after?.text}`
    setPreview({ source: canvas, result, description })
  }

  return (
    <section
      aria-label="构图体检"
      data-layout-lint
      data-lint-status={report.errorCount > 0 ? 'error' : 'warn'}
      className="flex min-w-0 flex-col gap-2 rounded-lg bg-well px-2.5 py-2"
    >
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          data-lint-toggle
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-caption font-medium text-ink"
        >
          {expanded ? (
            <ChevronDown className="size-3.5 shrink-0 text-ink-2" strokeWidth={1.8} />
          ) : (
            <ChevronRight className="size-3.5 shrink-0 text-ink-2" strokeWidth={1.8} />
          )}
          <AlertTriangle className={cn('size-3.5 shrink-0', report.errorCount > 0 ? 'text-danger' : 'text-ink-2')} strokeWidth={1.8} />
          <span className="truncate">
            构图体检 · {report.errorCount > 0 ? `${report.errorCount} 错误` : ''}
            {report.errorCount > 0 && report.warnCount > 0 ? ' / ' : ''}
            {report.warnCount > 0 ? `${report.warnCount} 建议` : ''}
          </span>
        </button>
        {report.safeAutoFixCount > 0 ? (
          <Button size="xs" data-lint-fix-all onClick={() => commit(applyAllSafeLayoutFixes(canvas, { effectiveCaption }))}>
            <Wrench className="size-3" strokeWidth={1.8} />
            修复布局 ({report.safeAutoFixCount})
          </Button>
        ) : null}
      </div>

      {feedback}
      <ConfirmDialog
        open={preview?.source === canvas}
        title="确认修改区域内容？"
        description={preview?.description ?? ''}
        confirmLabel="确认修改"
        onClose={() => setPreview(null)}
        onConfirm={() => {
          if (preview?.source === canvas) commit(preview.result)
          setPreview(null)
        }}
      />
      {expanded ? (
        <ul className="flex flex-col gap-1.5 pt-0.5">
          {report.issues.map((issue) => (
            <li
              key={issue.id}
              data-lint-issue={issue.code}
              className="flex items-start gap-2 rounded-md bg-canvas/70 px-2 py-1.5 text-caption"
            >
              <div className="min-w-0 flex-1">
                {issue.layerId ? (
                  <button
                    type="button"
                    className="text-left font-medium text-ink hover:underline"
                    onClick={() => onSelectRegion(issue.layerId!)}
                  >
                    {issue.title}
                  </button>
                ) : (
                  <span className="font-medium text-ink">{issue.title}</span>
                )}
                <p className="mt-0.5 text-micro leading-snug text-ink-2">{issue.message}</p>
              </div>
              {issue.fix ? (
                <Button size="xs" data-lint-fix-item={issue.id} onClick={() => applyOne(issue)}>
                  {safeAutoFix(issue.fix) ? '修复' : '预览'}
                </Button>
              ) : issue.blockedByLock ? (
                <span
                  data-lint-locked={issue.id}
                  className="inline-flex shrink-0 items-center gap-1 rounded bg-well px-1.5 py-0.5 text-micro text-ink-2"
                >
                  <Lock className="size-3" strokeWidth={1.8} />
                  已锁定
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  )
}

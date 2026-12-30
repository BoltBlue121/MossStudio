import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, Lock, Wrench } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { ProjectCanvas } from '@shared/types'
import { applyAllSafeLayoutFixes, applyLayoutLintFix, lintLayoutCanvas, type LayoutLintIssue } from '@shared/layoutLint'
import { Button, cn } from '../../components/ui'

/**
 * Compact MOSS layout composition linter & one-click undoable auto-fix bar.
 * Shown at the top of InspectorPanel for editable `layout` canvases.
 */
export function LayoutLintBar({
  canvas,
  onSelectRegion,
  onApplyCanvas,
}: {
  canvas: ProjectCanvas
  onSelectRegion: (id: string | null) => void
  onApplyCanvas: (update: (current: ProjectCanvas) => ProjectCanvas) => void
}): React.JSX.Element {
  const report = useMemo(() => lintLayoutCanvas(canvas), [canvas])
  const [expanded, setExpanded] = useState(false)

  if (report.issues.length === 0) {
    return (
      <div
        data-layout-lint
        data-lint-status="ok"
        className="flex items-center gap-2 rounded-lg bg-well/70 px-2.5 py-2 text-caption text-ink-2"
      >
        <CheckCircle2 className="size-3.5 shrink-0 text-emerald-500" strokeWidth={1.8} />
        <span>构图体检通过 · 无构图隐患</span>
      </div>
    )
  }

  const applyOne = (issue: LayoutLintIssue): void => {
    if (!issue.fix) return
    onApplyCanvas((current) => applyLayoutLintFix(current, issue.id).canvas)
  }

  const applyAll = (): void => {
    onApplyCanvas((current) => applyAllSafeLayoutFixes(current).canvas)
  }

  return (
    <section
      aria-label="构图体检"
      data-layout-lint
      data-lint-status={report.errorCount > 0 ? 'error' : 'warn'}
      className={cn(
        'flex min-w-0 flex-col gap-2 rounded-lg border px-2.5 py-2',
        report.errorCount > 0 ? 'border-rose-500/35 bg-rose-500/5' : 'border-amber-500/35 bg-amber-500/5',
      )}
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
          <AlertTriangle
            className={cn('size-3.5 shrink-0', report.errorCount > 0 ? 'text-rose-500' : 'text-amber-500')}
            strokeWidth={1.8}
          />
          <span className="truncate">
            构图体检 · {report.errorCount > 0 ? `${report.errorCount} 错误` : ''}
            {report.errorCount > 0 && report.warnCount > 0 ? ' / ' : ''}
            {report.warnCount > 0 ? `${report.warnCount} 建议` : ''}
          </span>
        </button>
        {report.fixableCount > 0 ? (
          <Button size="xs" data-lint-fix-all onClick={applyAll}>
            <Wrench className="size-3" strokeWidth={1.8} />
            全部修复 ({report.fixableCount})
          </Button>
        ) : null}
      </div>

      {expanded ? (
        <ul className="flex flex-col gap-1.5 pt-0.5">
          {report.issues.map((issue) => (
            <li
              key={issue.id}
              data-lint-issue={issue.code}
              className="flex items-start gap-2 rounded-md bg-canvas/70 px-2 py-1.5 text-caption"
            >
              <button
                type="button"
                onClick={() => {
                  if (issue.layerId) onSelectRegion(issue.layerId)
                }}
                className={cn('min-w-0 flex-1 text-left', issue.layerId && 'cursor-pointer hover:underline')}
              >
                <div className="flex items-center gap-1.5">
                  <span
                    className={cn(
                      'inline-block size-1.5 shrink-0 rounded-full',
                      issue.severity === 'error' ? 'bg-rose-500' : 'bg-amber-500',
                    )}
                  />
                  <span className="truncate font-medium text-ink">{issue.title}</span>
                </div>
                <p className="mt-0.5 text-micro leading-snug text-ink-2">{issue.message}</p>
              </button>
              {issue.fix ? (
                <Button size="xs" data-lint-fix-item={issue.id} onClick={() => applyOne(issue)}>
                  修复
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

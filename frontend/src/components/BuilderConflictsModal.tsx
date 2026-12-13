import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { motion } from 'motion/react'
import type { CompatibilityStatus } from '../api/generated/model'
import { compatibilityCheckName, compatibilityExplanation, conflictRows } from '../data/compatibilityMessages'
import { FiAlertTriangle, FiX } from 'react-icons/fi'
import { useOverlayMotion } from '../lib/modalMotion'

interface BuilderConflictsModalProps {
  conflicts: CompatibilityStatus[]
  onClose: () => void
}

/**
 * Detailed incompatibility report of one explicit compatibility check.
 *
 * Every conflict shows the affected components, the selected products, the
 * characteristics that were compared and their values, plus a localized
 * explanation. Nothing here is derived from the server's English `message`: the
 * statement is built from the structured `details` of the response.
 */
export function BuilderConflictsModal({ conflicts, onClose }: BuilderConflictsModalProps) {
  const { t, i18n } = useTranslation()
  const language = i18n.resolvedLanguage ?? 'ru'
  const { enter, exit, shift } = useOverlayMotion()

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  // The root wrapper owns the exit fade of the whole dialog. Both inner layers keep
  // their own entry animation, but they must not fade again while leaving: an
  // ancestor and a child animating the same opacity multiply, and the panel would be
  // invisible halfway through its 8 px travel. One fade, on the root, therefore
  // produces the approved 160 ms ease-out fade for the backdrop and the panel alike.
  return (
    <motion.div className="fixed inset-0 z-[130] flex items-center justify-center p-4"
      exit={{ opacity: 0, transition: exit }}
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <motion.div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 bg-black/60"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1, transition: enter }}
      />
      <motion.div role="alertdialog" aria-modal="true" aria-labelledby="builder-conflicts-title"
        aria-describedby="builder-conflicts-desc"
        className="relative flex max-h-[calc(100dvh-32px)] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-border bg-surface shadow-xl"
        initial={{ opacity: 0, y: shift }}
        animate={{ opacity: 1, y: 0, transition: enter }}
        exit={{ y: shift, transition: exit }}>
        <div className="flex items-start justify-between gap-3 border-b border-border px-6 py-4">
          <div className="min-w-0">
            <h2 id="builder-conflicts-title" className="flex items-center gap-2 text-lg font-bold text-text-primary">
              <FiAlertTriangle className="h-5 w-5 shrink-0 text-red-500" aria-hidden="true" />
              {t('builder.conflicts_title')}
            </h2>
            <p id="builder-conflicts-desc" className="mt-1 text-sm text-text-muted">
              {t('builder.conflicts_desc', { count: conflicts.length })}
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label={t('common.close')}
            className="rounded-lg p-2 text-text-muted transition-colors hover:bg-surface-3 hover:text-text-primary">
            <FiX className="h-5 w-5" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
          <ul className="space-y-3">
            {conflicts.map((conflict, index) => (
              <li key={`${conflict.slot}-${index}`} className="rounded-xl border border-red-500/30 bg-red-500/5 p-4">
                <h3 className="text-sm font-bold text-text-primary first-letter:uppercase">{compatibilityCheckName(conflict.slot, t)}</h3>
                <dl className="mt-2 space-y-2">
                  {conflictRows(conflict, t, language).map((row, rowIndex) => (
                    <div key={`${row.component}-${row.characteristic}-${rowIndex}`}
                      className="grid gap-0.5 text-xs sm:grid-cols-[140px_minmax(0,1fr)] sm:gap-3">
                      <dt className="text-text-muted">{row.component}</dt>
                      <dd className="min-w-0 break-words text-text-primary">
                        <span className="font-semibold">{row.product}</span>
                        <span className="text-text-muted"> · {row.characteristic}: </span>
                        <span className="font-medium">{row.value}</span>
                      </dd>
                    </div>
                  ))}
                </dl>
                <p className="mt-3 text-xs leading-relaxed text-red-500">{compatibilityExplanation(conflict.slot, t)}</p>
              </li>
            ))}
          </ul>
        </div>
        <div className="flex justify-end border-t border-border px-6 py-4">
          <button type="button" autoFocus onClick={onClose}
            className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-primary-hover dark:text-[#08090C]">
            {t('builder.conflicts_close')}
          </button>
        </div>
      </motion.div>
    </motion.div>
  )
}

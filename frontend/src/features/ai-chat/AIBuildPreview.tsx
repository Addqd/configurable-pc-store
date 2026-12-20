import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { useFormatPrice } from '../../utils/useFormatPrice'
import type { DemoBuild } from './types'

interface AIBuildPreviewProps {
  build: DemoBuild
  onClose: () => void
}

/**
 * Demonstration preview of a suggested configuration.
 *
 * It is an inline confirmation, not a modal: it contains no scrim, no scroll lock
 * and no focus trap, so it can never compete with the dialogs of the storefront.
 * It shows what the suggestion is made of and states plainly that applying it to
 * the real configurator is not part of this phase — the only navigation is the
 * ordinary "open the configurator" route, which changes nothing.
 */
export function AIBuildPreview({ build, onClose }: AIBuildPreviewProps) {
  const { t } = useTranslation()
  const formatPrice = useFormatPrice()
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    ref.current?.focus({ preventScroll: false })
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // Only the confirmation that owns the keyboard answers Escape.
      if (!ref.current?.contains(document.activeElement)) return
      event.stopPropagation()
      onClose()
    }
    document.addEventListener('keydown', handleKeyDown, true)
    return () => document.removeEventListener('keydown', handleKeyDown, true)
  }, [onClose])

  return (
    <div
      ref={ref}
      className="pc-ai-preview"
      role="group"
      aria-label={t('ai_chat.preview.title')}
      tabIndex={-1}
    >
      <p className="pc-ai-preview__title">{t('ai_chat.preview.title')}</p>
      <p className="pc-ai-preview__note">{t('ai_chat.preview.note')}</p>
      <ul className="pc-ai-preview__items">
        {build.items.map((item) => (
          <li key={item.id} className="pc-ai-preview__item">
            <span className="pc-ai-preview__role">{t(item.roleKey)}</span>
            <span className="pc-ai-preview__name">{item.name}</span>
            <span className="pc-ai-preview__price">{formatPrice(item.priceRub)}</span>
          </li>
        ))}
      </ul>
      <p className="pc-ai-preview__total">
        <span>{t('ai_chat.preview.total')}</span>
        <strong>{formatPrice(build.totalRub)}</strong>
      </p>
      <p className="pc-ai-preview__hint">{t('ai_chat.preview.unavailable')}</p>
      <div className="pc-ai-preview__actions">
        <Link className="pc-ai-button pc-ai-button--ghost" to="/builder" onClick={onClose}>
          {t('ai_chat.preview.openBuilder')}
        </Link>
        <button type="button" className="pc-ai-button" onClick={onClose}>
          {t('ai_chat.preview.dismiss')}
        </button>
      </div>
    </div>
  )
}

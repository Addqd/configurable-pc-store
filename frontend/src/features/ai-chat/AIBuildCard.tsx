import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { DemoBuild } from './types'

interface AIBuildCardProps {
  build: DemoBuild
  /** Streamed answer text of the message, shown as the card's paragraph. */
  text: string
  /** The nested agent activity block, rendered as the last section of the card. */
  children?: ReactNode
}

/**
 * The suggested configuration.
 *
 * Layout follows the expanded reference exactly: title, one explanatory paragraph,
 * three summary tiles and the agent activity block nested at the bottom. The
 * suggestion is a demonstration only — nothing here writes to the configurator.
 */
export function AIBuildCard({ build, text, children }: AIBuildCardProps) {
  const { t } = useTranslation()

  return (
    <article className="pc-ai-build">
      <h3 className="pc-ai-build__title">{t(build.titleKey)}</h3>
      {text.trim().length > 0 && <p className="pc-ai-build__text">{text}</p>}
      <dl className="pc-ai-build__slots">
        {build.slots.map((slot) => (
          <div key={slot.id} className="pc-ai-slot" data-tone={slot.tone}>
            <dt className="pc-ai-slot__label">{t(slot.labelKey)}</dt>
            <dd className="pc-ai-slot__value" data-tone={slot.tone}>
              {t(slot.valueKey)}
            </dd>
          </div>
        ))}
      </dl>
      {children}
    </article>
  )
}

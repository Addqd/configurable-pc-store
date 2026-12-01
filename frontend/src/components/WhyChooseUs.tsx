import { useTranslation } from 'react-i18next'
import whyChooseUsImage from '../assets/home/home-why-choose-us.png'

export function WhyChooseUs() {
  const { t } = useTranslation()
  return (
    <div className="w-full py-8">
      <img
        src={whyChooseUsImage}
        // The artwork carries the claim as text, so the description follows the
        // interface language instead of staying Russian for English visitors.
        alt={t('home.why_choose_us_alt')}
        className="w-full h-auto max-w-full object-contain"
      />
    </div>
  )
}

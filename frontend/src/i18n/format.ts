import i18n from './index'

/**
 * Every public timestamp is presented in the store's time zone, so the calendar
 * day a visitor sees does not depend on the device or browser they use.
 */
const DISPLAY_TIME_ZONE = 'Europe/Moscow'

const activeLocale = (): string => (i18n.resolvedLanguage === 'en' ? 'en-GB' : 'ru-RU')

export function localeDate(timestamp: number): string {
  return new Intl.DateTimeFormat(activeLocale(), { timeZone: DISPLAY_TIME_ZONE }).format(new Date(timestamp))
}

/**
 * Public date and time of a real timestamp: full date, hours and minutes in
 * Moscow time, without seconds.
 *
 * Returns an empty string for anything that is not a parsable timestamp, so a
 * broken value can never leak a raw ISO string into the interface.
 */
export function localeDateTime(value: string | number): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat(activeLocale(), {
    timeZone: DISPLAY_TIME_ZONE,
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(date)
}

/**
 * Moscow calendar day of an instant, as a zone-independent ordinal.
 *
 * The parts are read in `Europe/Moscow` and re-assembled as a UTC midnight, so
 * subtracting two of them counts calendar days — not elapsed 24-hour periods —
 * across month and year boundaries and whatever the host time zone is.
 */
function moscowDayKey(date: Date): number {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: DISPLAY_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date)
  const part = (type: 'year' | 'month' | 'day'): number =>
    Number(parts.find(item => item.type === type)?.value)
  return Date.UTC(part('year'), part('month') - 1, part('day'))
}

export function relativeSavedDate(timestamp: number): string {
  if (!Number.isFinite(timestamp)) return i18n.t('saved_builds.date_unknown')
  const saved = new Date(timestamp)
  if (Number.isNaN(saved.getTime())) return i18n.t('saved_builds.date_unknown')
  const days = Math.round((moscowDayKey(new Date()) - moscowDayKey(saved)) / 86400000)
  // A timestamp in the future is not a count of days ago; it shows as today.
  if (days <= 0) return i18n.t('saved_builds.today')
  if (days === 1) return i18n.t('saved_builds.yesterday')
  if (days <= 6) return i18n.t('saved_builds.days_ago', { count: days })
  return localeDate(timestamp)
}

/**
 * Translation key for a recognized legacy store/server message, or `undefined`.
 *
 * The mapping is pure: it does not translate, so a message can be classified once and
 * translated later, during rendering, in the language that is active at that moment.
 * An unrecognized message has no key and must be displayed exactly as it arrived.
 */
export function knownErrorKey(message: string): string | undefined {
  return ({
    'Введите корректный email': 'auth.validation_email',
    'Email или имя пользователя уже заняты': 'auth.identifier_taken',
    'Неверный email/имя пользователя или пароль': 'auth.invalid_credentials',
    'Минимум 2 символа': 'auth.validation_username_min',
    'Минимум 8 символов': 'auth.validation_password_min',
    'Пароли не совпадают': 'auth.validation_passwords_match',
    'Действие отменено: состояние входа изменилось': 'auth.session_changed',
    'Имя пользователя должно содержать минимум 2 символа': 'auth.validation_username_min',
    'Имя должно содержать минимум 2 символа': 'account.name_min',
    'Пароль должен содержать минимум 8 символов': 'auth.validation_password_min',
    'Не удалось создать аккаунт. Проверьте доступность защищённого контекста браузера.': 'auth.create_failed',
    'Введите логин и пароль': 'auth.validation_check_data',
    'Нет активной сессии': 'auth.no_session',
    'Новый пароль должен содержать минимум 8 символов': 'account.new_password_min',
    'Неверный текущий пароль': 'account.invalid_current_password',
    'Сессия изменилась': 'auth.session_changed',
    'Не удалось выполнить запрос. Попробуйте ещё раз.': 'auth.request_failed',
    'Аккаунт создан, но сессия изменилась. Войдите вручную.': 'auth.registered_session_changed',
    'Аккаунт создан, но войти не удалось. Попробуйте войти позже.': 'auth.registered_sign_in_failed',
    'Не удалось изменить пароль': 'account.password_change_error',
    'Можно загрузить только JPG, PNG или WebP': 'account.avatar_error_type',
    'Изображение должно быть меньше 5 МБ': 'account.avatar_error_size',
    'Файл изображения повреждён': 'account.avatar_error_corrupt',
    'Невозможно обработать изображение': 'account.avatar_error_process',
  } as Record<string, string>)[message]
}

/** The localized text of one message, using the mapping above. */
export function knownError(message: string): string {
  const key = knownErrorKey(message)
  return key ? i18n.t(key) : message
}

import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { FiCheck, FiChevronDown } from 'react-icons/fi'
import { CustomScrollArea } from './custom-scroll-area'

export interface SelectOption {
  value: string
  label: string
  disabled?: boolean
}

export interface SelectProps {
  /** Selected value. A value that matches no option renders an empty control. */
  value: string
  onChange: (value: string) => void
  options: readonly SelectOption[]
  id?: string
  disabled?: boolean
  invalid?: boolean
  /**
   * Classes of the control itself. Sizing, height, padding and the field recipe
   * belong to the call site, so every existing control keeps its own geometry.
   */
  className?: string
  /** Maximum height of the options list before it scrolls. */
  maxHeight?: number
  'aria-label'?: string
  'aria-labelledby'?: string
  'aria-describedby'?: string
  'aria-required'?: boolean
}

/** Distance between the control and its panel. */
const PANEL_GAP = 6
/** Space the panel always leaves free at the viewport edge. */
const VIEWPORT_MARGIN = 8
/** Below this height a panel would be unusable, so the opposite side is preferred. */
const MIN_PANEL_HEIGHT = 120
/** The panel follows its content up to this width, then the labels truncate. */
const MAX_PANEL_WIDTH = 352
const DEFAULT_MAX_HEIGHT = 280
/** Native selects accept typing to jump; the buffer resets after a short pause. */
const TYPEAHEAD_RESET_MS = 500

const defaultTriggerClass =
  'inline-flex h-11 items-center gap-2 rounded-lg border border-border bg-surface px-3.5 text-left text-sm text-text-primary transition-colors hover:border-border-hover focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/25 aria-expanded:border-primary aria-expanded:ring-2 aria-expanded:ring-primary/25 disabled:cursor-not-allowed disabled:opacity-60'

const baseTriggerClass =
  // `pr-3!` replaces the room the old absolute chevron reserved (pr-6/pr-7/pr-10):
  // the chevron is part of the row now, so no control double-reserves its width.
  'inline-flex items-center justify-between gap-2 pr-3! text-left'
const panelClass =
  'rounded-xl border border-border bg-surface p-1.5 shadow-[0_18px_44px_var(--color-shadow-md)]'

interface PanelGeometry {
  left: number
  minWidth: number
  maxWidth: number
  top?: number
  bottom?: number
  maxHeight: number
}

/**
 * The store's single dropdown Select.
 *
 * One control is used everywhere a `<select>` used to be: a `role="combobox"`
 * button plus a portal listbox, so the options panel is fully styleable — the
 * selected row carries the Ice-Blue accent and a right-aligned checkmark, and the
 * list scrolls with the approved custom scrollbar only when it overflows.
 *
 * Keyboard support follows the WAI-ARIA combobox-with-listbox-popup pattern with
 * the focus kept on the trigger and `aria-activedescendant` on the active option:
 * Arrow keys/Home/End move, Enter/Space select, Escape closes, Tab leaves, and
 * typing jumps to the next matching option. Pointer, wheel, trackpad, keyboard
 * and touch scrolling are the browser's own, so the scroll position can never
 * drift from the content.
 */
export function Select({
  value,
  onChange,
  options,
  id,
  disabled = false,
  invalid = false,
  className,
  maxHeight = DEFAULT_MAX_HEIGHT,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
  'aria-describedby': ariaDescribedBy,
  'aria-required': ariaRequired,
}: SelectProps) {
  const [open, setOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(-1)
  const [geometry, setGeometry] = useState<PanelGeometry | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const typeahead = useRef({ text: '', at: 0 })
  const baseId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const listId = `${baseId}-listbox`
  const optionId = (index: number) => `${baseId}-option-${index}`

  const selectedIndex = options.findIndex((option) => option.value === value)
  const selectedLabel = selectedIndex >= 0 ? options[selectedIndex].label : ''

  const firstEnabledIndex = useCallback(() => options.findIndex((option) => !option.disabled), [options])
  const lastEnabledIndex = useCallback(() => {
    for (let index = options.length - 1; index >= 0; index -= 1) {
      if (!options[index].disabled) return index
    }
    return -1
  }, [options])

  const measure = useCallback(() => {
    const trigger = triggerRef.current
    if (!trigger) return
    const rect = trigger.getBoundingClientRect()
    const spaceBelow = window.innerHeight - rect.bottom - PANEL_GAP - VIEWPORT_MARGIN
    const spaceAbove = rect.top - PANEL_GAP - VIEWPORT_MARGIN
    const placeAbove = spaceBelow < MIN_PANEL_HEIGHT && spaceAbove > spaceBelow
    const available = placeAbove ? spaceAbove : spaceBelow
    setGeometry({
      left: rect.left,
      // Never narrower than the control, but wide enough for its own labels: a
      // narrow trigger must not squeeze the options into an ellipsis.
      minWidth: Math.min(rect.width, window.innerWidth - rect.left - VIEWPORT_MARGIN),
      maxWidth: Math.min(MAX_PANEL_WIDTH, Math.max(160, window.innerWidth - rect.left - VIEWPORT_MARGIN)),
      ...(placeAbove
        ? { bottom: window.innerHeight - rect.top + PANEL_GAP }
        : { top: rect.bottom + PANEL_GAP }),
      maxHeight: Math.max(MIN_PANEL_HEIGHT, Math.min(maxHeight, available)),
    })
  }, [maxHeight])

  const openPanel = useCallback(() => {
    if (disabled) return
    const initial = selectedIndex >= 0 ? selectedIndex : firstEnabledIndex()
    setActiveIndex(initial)
    measure()
    setOpen(true)
  }, [disabled, firstEnabledIndex, measure, selectedIndex])

  const closePanel = useCallback(() => setOpen(false), [])

  const choose = useCallback(
    (index: number) => {
      const option = options[index]
      if (!option || option.disabled) return
      setOpen(false)
      if (option.value !== value) onChange(option.value)
      triggerRef.current?.focus()
    },
    [onChange, options, value],
  )

  const moveActive = useCallback(
    (delta: 1 | -1) => {
      setActiveIndex((current) => {
        let next = current
        for (let step = 0; step < options.length; step += 1) {
          next += delta
          if (next < 0 || next >= options.length) return current
          if (!options[next].disabled) return next
        }
        return current
      })
    },
    [options],
  )

  // A control that becomes disabled while open must not keep a live panel.
  // This is React's documented "adjust state when a prop changes" pattern: the
  // state is corrected during the render that receives the new prop, so no
  // effect has to synchronise a second render.
  const [disabledSnapshot, setDisabledSnapshot] = useState(disabled)
  if (disabled !== disabledSnapshot) {
    setDisabledSnapshot(disabled)
    if (disabled) setOpen(false)
  }

  // Panel position: follows the trigger while the panel is open (scroll, resize).
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (panelRef.current?.contains(target)) return
      if (triggerRef.current?.contains(target)) return
      setOpen(false)
    }
    const onViewportChange = () => measure()
    window.addEventListener('mousedown', onPointerDown, true)
    window.addEventListener('resize', onViewportChange)
    window.addEventListener('scroll', onViewportChange, true)
    return () => {
      window.removeEventListener('mousedown', onPointerDown, true)
      window.removeEventListener('resize', onViewportChange)
      window.removeEventListener('scroll', onViewportChange, true)
    }
  }, [measure, open])

  // Keep the active option visible. `scrollIntoView` is absent in jsdom.
  useEffect(() => {
    if (!open || activeIndex < 0) return
    document.getElementById(`${baseId}-option-${activeIndex}`)?.scrollIntoView?.({ block: 'nearest' })
  }, [activeIndex, baseId, open])

  const typeAhead = (char: string) => {
    const now = Date.now()
    const buffer = now - typeahead.current.at > TYPEAHEAD_RESET_MS ? char : typeahead.current.text + char
    typeahead.current = { text: buffer, at: now }
    const needle = buffer.toLocaleLowerCase()
    const start = activeIndex >= 0 ? activeIndex + 1 : 0
    for (let step = 0; step < options.length; step += 1) {
      const index = (start + step) % options.length
      const option = options[index]
      if (!option.disabled && option.label.toLocaleLowerCase().startsWith(needle)) {
        setActiveIndex(index)
        return
      }
    }
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return
    const key = event.key
    if (!open) {
      if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Enter' || key === ' ' || key === 'Spacebar') {
        event.preventDefault()
        openPanel()
      }
      return
    }
    switch (key) {
      case 'ArrowDown':
        event.preventDefault()
        moveActive(1)
        return
      case 'ArrowUp':
        event.preventDefault()
        moveActive(-1)
        return
      case 'Home':
        event.preventDefault()
        setActiveIndex(firstEnabledIndex())
        return
      case 'End':
        event.preventDefault()
        setActiveIndex(lastEnabledIndex())
        return
      case 'Enter':
      case ' ':
      case 'Spacebar':
        event.preventDefault()
        choose(activeIndex)
        return
      case 'Escape':
        // The open panel owns the key: an enclosing drawer or dialog stays open.
        event.preventDefault()
        event.stopPropagation()
        closePanel()
        return
      case 'Tab':
        closePanel()
        return
      default:
        if (key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) typeAhead(key)
    }
  }

  const panel =
    open && geometry
      ? createPortal(
          <div
            ref={panelRef}
            style={{
              position: 'fixed',
              left: geometry.left,
              width: 'max-content',
              minWidth: geometry.minWidth,
              maxWidth: geometry.maxWidth,
              top: geometry.top,
              bottom: geometry.bottom,
              zIndex: 90,
            }}
            className="pointer-events-auto"
          >
            <div className={panelClass}>
              <CustomScrollArea
                id={listId}
                role="listbox"
                tabIndex={-1}
                aria-label={ariaLabelledBy ? undefined : ariaLabel}
                aria-labelledby={ariaLabelledBy ?? (ariaLabel ? undefined : id)}
                maxHeight={geometry.maxHeight}
              >
                {options.map((option, index) => {
                  const isSelected = index === selectedIndex
                  const isActive = index === activeIndex
                  const stateClass = isSelected
                    ? 'bg-primary-light font-medium text-primary'
                    : isActive
                      ? 'bg-surface-3 text-text-primary'
                      : 'text-text-primary hover:bg-surface-3'
                  return (
                    <div
                      key={`${option.value}:${index}`}
                      id={optionId(index)}
                      role="option"
                      aria-selected={isSelected}
                      aria-disabled={option.disabled || undefined}
                      data-value={option.value}
                      data-selected={isSelected ? 'true' : undefined}
                      onMouseDown={(event) => event.preventDefault()}
                      onMouseEnter={() => { if (!option.disabled) setActiveIndex(index) }}
                      onClick={() => choose(index)}
                      className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-sm transition-colors ${
                        option.disabled
                          ? 'cursor-not-allowed text-text-muted opacity-60'
                          : `cursor-pointer ${stateClass}`
                      }`}
                    >
                      <span className="min-w-0 flex-1 truncate">{option.label}</span>
                      {isSelected && (
                        <FiCheck className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                      )}
                    </div>
                  )
                })}
              </CustomScrollArea>
            </div>
          </div>,
          document.body,
        )
      : null

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        id={id}
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && activeIndex >= 0 ? optionId(activeIndex) : undefined}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        aria-describedby={ariaDescribedBy}
        aria-required={ariaRequired ? true : undefined}
        aria-invalid={invalid ? true : undefined}
        disabled={disabled}
        data-value={value}
        onClick={() => (open ? closePanel() : openPanel())}
        onKeyDown={onKeyDown}
        className={`${baseTriggerClass} ${className ?? defaultTriggerClass}`}
      >
        <span className="min-w-0 flex-1 truncate">{selectedLabel}</span>
        <FiChevronDown
          aria-hidden="true"
          className={`h-4 w-4 shrink-0 text-text-muted transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>
      {panel}
    </>
  )
}

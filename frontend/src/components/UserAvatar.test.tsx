import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { UserAvatar } from './UserAvatar'
import { initials } from '../lib/initials'

afterEach(cleanup)

describe('initials — the algorithm shared with the product reviews', () => {
  it('takes the first letter of the first two words', () => {
    expect(initials('Олег Николаев')).toBe('ОН')
    expect(initials('John Smith')).toBe('JS')
  })

  it('takes a single letter from a one-word name', () => {
    expect(initials('Александр')).toBe('А')
    expect(initials('DarkKnight')).toBe('D')
  })

  it('ignores every word after the second', () => {
    expect(initials('Иван Петрович Сидоров')).toBe('ИП')
  })

  it('drops the empty segments that repeated spaces produce', () => {
    expect(initials('  Олег   Николаев ')).toBe('ОН')
    expect(initials(' John  Smith')).toBe('JS')
  })

  it('has no initials for a missing or blank name', () => {
    expect(initials('')).toBe('')
    expect(initials('   ')).toBe('')
  })

  it('uppercases the first letter only', () => {
    expect(initials('олег николаев')).toBe('ОН')
  })
})

describe('UserAvatar', () => {
  it('shows the initials of a name without a photo', () => {
    const { container } = render(<UserAvatar name="Олег Николаев" />)

    expect(screen.getByText('ОН')).toBeTruthy()
    expect(container.querySelector('img')).toBeNull()
  })

  it('shows a single initial for a one-word name', () => {
    render(<UserAvatar name="DarkKnight" />)

    expect(screen.getByText('D')).toBeTruthy()
  })

  it('shows the uploaded photo when there is one', () => {
    render(<UserAvatar name="Олег Николаев" src="data:image/png;base64,avatar" alt="Олег Николаев" />)

    const photo = screen.getByAltText('Олег Николаев') as HTMLImageElement
    expect(photo.getAttribute('src')).toBe('data:image/png;base64,avatar')
    expect(screen.queryByText('ОН')).toBeNull()
  })

  it('replaces a photo that fails to load with initials and never the obsolete placeholder', () => {
    render(<UserAvatar name="Олег Николаев" src="/missing-photo.png" alt="Олег Николаев" />)

    fireEvent.error(screen.getByAltText('Олег Николаев'))

    expect(screen.getByText('ОН')).toBeTruthy()
    // No image element survives, so no fallback URL can be requested at all.
    expect(document.querySelector('img')).toBeNull()
  })

  it('treats a blank URL as no photo', () => {
    render(<UserAvatar name="Александр" src="   " />)

    expect(screen.getByText('А')).toBeTruthy()
    expect(document.querySelector('img')).toBeNull()
  })

  it('tries a newly uploaded photo after an earlier one failed', () => {
    const { rerender } = render(<UserAvatar name="Олег Николаев" src="/broken.png" alt="Олег Николаев" />)
    fireEvent.error(screen.getByAltText('Олег Николаев'))
    expect(screen.getByText('ОН')).toBeTruthy()

    rerender(<UserAvatar name="Олег Николаев" src="/uploaded.png" alt="Олег Николаев" />)
    expect((screen.getByAltText('Олег Николаев') as HTMLImageElement).getAttribute('src')).toBe('/uploaded.png')
  })

  it('renders the review avatar styling, scaled to the slot', () => {
    const { container } = render(<UserAvatar name="Олег Николаев" size="md" />)
    const box = container.firstElementChild as HTMLElement

    // Same shape, background and text colour as the review avatar.
    expect(box.className).toContain('rounded-full')
    expect(box.className).toContain('bg-primary-light')
    expect(box.className).toContain('text-primary')
    expect(box.className).toContain('font-semibold')
    // The profile dropdown slot is the review avatar's own 40px box.
    expect(box.className).toContain('h-10 w-10 text-sm')
  })

  it('keeps the header and profile slots on the same tokens with their own dimensions', () => {
    const { container, rerender } = render(<UserAvatar name="Александр" size="sm" />)
    const header = container.firstElementChild as HTMLElement
    expect(header.className).toContain('h-8 w-8')
    expect(header.className).toContain('bg-primary-light')
    expect(header.className).toContain('text-primary')

    rerender(<UserAvatar name="Александр" size="lg" />)
    const profile = container.firstElementChild as HTMLElement
    expect(profile.className).toContain('h-36 w-36')
    expect(profile.className).toContain('bg-primary-light')
    expect(profile.className).toContain('text-primary')
  })
})

describe('UserAvatar — guest silhouette', () => {
  const silhouette = (container: HTMLElement) => container.querySelector('svg')

  it('draws a filled head and torso for a guest instead of an empty circle', () => {
    const { container } = render(<UserAvatar name="" guest />)
    const svg = silhouette(container)

    expect(svg).toBeTruthy()
    // The head is a filled circle, the shoulders are the approved filled path.
    const head = svg!.querySelector('circle')
    expect(head?.getAttribute('cx')).toBe('50')
    expect(head?.getAttribute('cy')).toBe('40')
    expect(head?.getAttribute('r')).toBe('18')
    expect(head?.getAttribute('fill')).toBe('currentColor')
    expect(svg!.querySelector('path')?.getAttribute('d')).toBe(
      'M 0 87 C 10 75, 19 70, 28 70 C 42 78, 58 78, 72 70 C 81 70, 90 75, 100 87 L 100 110 L 0 110 Z',
    )
    expect(svg!.querySelector('path')?.getAttribute('fill')).toBe('currentColor')
    // Never the outlined react-icons person, and never initials for a guest.
    expect(container.querySelector('img')).toBeNull()
    expect(container.textContent).toBe('')
  })

  it('renders a decorative, non-focusable icon that fills the whole avatar box', () => {
    const { container } = render(<UserAvatar name="" guest size="sm" />)
    const svg = silhouette(container)!
    const box = container.firstElementChild as HTMLElement

    expect(svg.getAttribute('viewBox')).toBe('0 0 100 100')
    expect(svg.getAttribute('width')).toBe('100%')
    expect(svg.getAttribute('height')).toBe('100%')
    // Decorative: the profile button carries the accessible name.
    expect(svg.getAttribute('aria-hidden')).toBe('true')
    expect(svg.getAttribute('focusable')).toBe('false')
    // It fills the circle; the avatar clips it, so no miniature centred icon.
    expect(svg.getAttribute('class')).toContain('h-full')
    expect(svg.getAttribute('class')).toContain('w-full')
    expect(box.className).toContain('overflow-hidden')
    expect(box.className).toContain('rounded-full')
  })

  it('keeps the theme tokens as the only colour source', () => {
    const { container } = render(<UserAvatar name="" guest size="sm" />)
    const box = container.firstElementChild as HTMLElement

    expect(box.className).toContain('bg-primary-light')
    expect(box.className).toContain('text-primary')
    // `currentColor` is what makes the icon follow the token in both themes.
    expect(container.querySelectorAll('[fill="currentColor"]')).toHaveLength(2)
  })

  it('prefers the guest silhouette over a photo and over initials', () => {
    const { container } = render(<UserAvatar name="Олег Николаев" src="/photo.png" alt="Олег Николаев" guest />)

    expect(silhouette(container)).toBeTruthy()
    expect(container.querySelector('img')).toBeNull()
    expect(container.textContent).toBe('')
  })

  it('does not guess a guest from an empty name', () => {
    const { container } = render(<UserAvatar name="" />)

    // An account with an incomplete profile stays on the initials path.
    expect(silhouette(container)).toBeNull()
    expect(container.textContent).toBe('')
  })

  it('keeps initials and photos intact when the guest flag is absent', () => {
    const { container, rerender } = render(<UserAvatar name="Олег Николаев" />)
    expect(screen.getByText('ОН')).toBeTruthy()
    expect(silhouette(container)).toBeNull()

    rerender(<UserAvatar name="Олег Николаев" src="data:image/png;base64,avatar" alt="Олег Николаев" />)
    expect((screen.getByAltText('Олег Николаев') as HTMLImageElement).getAttribute('src')).toBe(
      'data:image/png;base64,avatar',
    )
    expect(silhouette(container)).toBeNull()
  })
})

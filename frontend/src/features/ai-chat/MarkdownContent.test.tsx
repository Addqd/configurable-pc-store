import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MarkdownContent } from './MarkdownContent'

afterEach(() => cleanup())

describe('safe Markdown rendering', () => {
  it('renders paragraphs, bold, italic, headings and lists without raw syntax', () => {
    const { container } = render(
      <MarkdownContent
        content={[
          '## На что обратить внимание',
          '',
          'Для игр важнее **видеокарта**, а *процессор* влияет на стабильность.',
          '',
          '- **Видеокарта:** основной приоритет',
          '- Процессор: важен для высоких FPS',
          '',
          '1. Первый пункт',
          '2. Второй пункт',
        ].join('\n')}
      />,
    )
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('На что обратить внимание')
    expect(container.querySelector('strong')?.textContent).toBe('видеокарта')
    expect(container.querySelector('em')?.textContent).toBe('процессор')
    expect(container.querySelectorAll('ul > li')).toHaveLength(2)
    expect(container.querySelectorAll('ol > li')).toHaveLength(2)
    expect(container.textContent).not.toContain('**')
    expect(container.textContent).not.toContain('##')
    expect(container.textContent).not.toContain('- **')
  })

  it('renders inline code and fenced code blocks as text', () => {
    const { container } = render(
      <MarkdownContent
        content={'Используйте `get_store_info`.\n\n```python\nprint("**not markdown**")\n```'}
      />,
    )
    expect(container.querySelector('.pc-ai-md__inline-code')?.textContent).toBe('get_store_info')
    const code = container.querySelector('pre code')
    expect(code?.textContent).toBe('print("**not markdown**")')
    expect(container.querySelector('strong')).toBeNull()
  })

  it('renders safe links and drops unsafe protocols', () => {
    const { container } = render(
      <MarkdownContent
        content={'[каталог](https://example.test/catalog) и [плохо](javascript:alert(1)) и [относ](/products/x)'}
      />,
    )
    const links = Array.from(container.querySelectorAll('a'))
    expect(links).toHaveLength(2)
    expect(links[0].getAttribute('href')).toBe('https://example.test/catalog')
    expect(links[0].getAttribute('rel')).toContain('noopener')
    expect(links[0].getAttribute('target')).toBe('_blank')
    expect(links[1].getAttribute('href')).toBe('/products/x')
    expect(container.querySelector('a[href^="javascript"]')).toBeNull()
    expect(container.textContent).toContain('плохо')
  })

  it('never interprets raw HTML or scripts', () => {
    const { container } = render(
      <MarkdownContent content={'<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>'} />,
    )
    expect(container.querySelector('script')).toBeNull()
    expect(container.querySelector('img')).toBeNull()
    expect(container.textContent).toContain('<script>alert(1)</script>')
    expect(container.innerHTML).not.toContain('<script')
    expect(container.innerHTML).not.toContain('<img')
  })

  it('preserves single line breaks inside a paragraph', () => {
    const { container } = render(<MarkdownContent content={'Первая строка\nВторая строка'} />)
    expect(container.querySelectorAll('p br')).toHaveLength(1)
  })
})

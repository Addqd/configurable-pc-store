import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '../../i18n'
import { ProductGalleryEditor } from './ProductGalleryEditor'

const droppedFile = () => new File([new Uint8Array([1, 2, 3])], 'photo.png', { type: 'image/png' })

/**
 * Minimal `DataTransfer` double for drag events.
 *
 * `fireEvent` copies the provided `dataTransfer` object onto the event, so a browser
 * drag session is reproduced by keeping one instance for every event of the same
 * drag and letting `setData`/`getData` write into it, exactly like the real API.
 */
const dragTransfer = (types: string[] = [], files: File[] = []) => {
  const data = new Map<string, string>()
  const transfer = {
    files,
    types,
    effectAllowed: 'none',
    dropEffect: 'none',
    setData: (type: string, value: string) => {
      data.set(type, value)
      if (!transfer.types.includes(type)) transfer.types.push(type)
    },
    getData: (type: string) => data.get(type) ?? '',
    clearData: () => {
      data.clear()
      transfer.types.length = 0
    },
  }
  return transfer
}

const fileTransfer = (files: File[]) => dragTransfer(['Files'], files)

function setup(overrides: Partial<React.ComponentProps<typeof ProductGalleryEditor>> = {}) {
  const onAddFiles = vi.fn()
  const onReorder = vi.fn()
  const view = render(
    <ProductGalleryEditor
      items={[]}
      onAddFiles={onAddFiles}
      onRemove={vi.fn()}
      onReorder={onReorder}
      {...overrides}
    />,
  )
  const zone = view.container.querySelector('[data-gallery-dropzone]') as HTMLElement
  return { onAddFiles, onReorder, zone }
}

afterEach(cleanup)

describe('product gallery external file drop', () => {
  it('accepts files dragged from the operating system', () => {
    const { onAddFiles, zone } = setup()
    const file = droppedFile()

    fireEvent.dragEnter(zone, { dataTransfer: fileTransfer([file]) })
    fireEvent.dragOver(zone, { dataTransfer: fileTransfer([file]) })
    fireEvent.drop(zone, { dataTransfer: fileTransfer([file]) })

    expect(onAddFiles).toHaveBeenCalledTimes(1)
    expect(onAddFiles.mock.calls[0]?.[0]).toEqual([file])
  })

  it('highlights the drop area while files hover over it', () => {
    const { zone } = setup()
    const file = droppedFile()

    expect(screen.getByText(/попробуйте перетаскивать картинки/)).toBeTruthy()
    fireEvent.dragEnter(zone, { dataTransfer: fileTransfer([file]) })
    expect(zone.className).toContain('border-primary')
    expect(screen.getByText('Отпустите файлы, чтобы добавить их в галерею')).toBeTruthy()

    fireEvent.dragLeave(zone, { dataTransfer: fileTransfer([file]) })
    expect(zone.className).not.toContain('border-primary')
  })

  it('does not treat internal image reordering as a file drop', () => {
    const { onAddFiles, zone } = setup()
    fireEvent.dragEnter(zone, { dataTransfer: { files: [], types: ['text/plain'] } })
    fireEvent.drop(zone, { dataTransfer: { files: [], types: ['text/plain'] } })
    expect(onAddFiles).not.toHaveBeenCalled()
  })

  it('ignores external files when the gallery is disabled', () => {
    const { onAddFiles, zone } = setup({ disabled: true })
    fireEvent.drop(zone, { dataTransfer: fileTransfer([droppedFile()]) })
    expect(onAddFiles).not.toHaveBeenCalled()
  })

  it('still reorders existing images by dragging', () => {
    const items = [
      { key: 'a', id: 1, url: '/a.png' },
      { key: 'b', id: 2, url: '/b.png' },
    ]
    const { onReorder, zone } = setup({ items })
    const tiles = zone.querySelectorAll('[data-gallery-index]')
    const drag = dragTransfer()
    fireEvent.dragStart(tiles[0] as HTMLElement, { dataTransfer: drag })
    fireEvent.drop(tiles[1] as HTMLElement, { dataTransfer: drag })
    expect(onReorder).toHaveBeenCalledWith(0, 1)
  })
})

describe('gallery internal drag with a browser-native file payload', () => {
  const items = [
    { key: 'a', id: 1, url: '/a.png' },
    { key: 'b', id: 2, url: '/b.png' },
    { key: 'c', id: 3, url: '/c.png' },
  ]

  /**
   * What Chromium reports while a gallery image is dragged: the browser packages the
   * dragged picture as a file, so `Files` appears in `types` even though this is a
   * move inside the gallery, not an import from Explorer.
   */
  const nativeImageDrag = () => {
    const file = new File([new Uint8Array([1, 2, 3])], 'a.png', { type: 'image/png' })
    return dragTransfer(['Files', 'text/uri-list', 'text/html'], [file])
  }

  const tileAt = (zone: HTMLElement, index: number) =>
    zone.querySelectorAll('[data-gallery-index]')[index] as HTMLElement

  it('moves the item without importing it as a file', () => {
    const { onAddFiles, onReorder, zone } = setup({ items })
    const drag = nativeImageDrag()

    fireEvent.dragStart(tileAt(zone, 0), { dataTransfer: drag })
    fireEvent.dragEnter(zone, { dataTransfer: drag })
    fireEvent.dragOver(tileAt(zone, 1), { dataTransfer: drag })
    fireEvent.drop(tileAt(zone, 1), { dataTransfer: drag })

    // One user operation, one callback: the move only.
    expect(onReorder).toHaveBeenCalledTimes(1)
    expect(onReorder).toHaveBeenCalledWith(0, 1)
    expect(onAddFiles).not.toHaveBeenCalled()
  })

  it('never treats the internal drag as an external file hover', () => {
    const { zone } = setup({ items })
    const drag = nativeImageDrag()

    fireEvent.dragStart(tileAt(zone, 0), { dataTransfer: drag })
    fireEvent.dragEnter(zone, { dataTransfer: drag })
    fireEvent.dragOver(zone, { dataTransfer: drag })

    // The gallery keeps its normal border and the hint stays the drag hint.
    expect(zone.className).not.toContain('bg-primary-light/40')
    expect(screen.queryByText('Отпустите файлы, чтобы добавить их в галерею')).toBeNull()
    expect(screen.getByText(/попробуйте перетаскивать картинки/)).toBeTruthy()
  })

  it('drops the file payload for every tile position, adjacent and distant', () => {
    const { onAddFiles, onReorder, zone } = setup({ items })
    const drag = nativeImageDrag()

    fireEvent.dragStart(tileAt(zone, 0), { dataTransfer: drag })
    fireEvent.drop(tileAt(zone, 2), { dataTransfer: drag })
    expect(onReorder).toHaveBeenLastCalledWith(0, 2)

    fireEvent.dragStart(tileAt(zone, 2), { dataTransfer: drag })
    fireEvent.drop(tileAt(zone, 1), { dataTransfer: drag })
    expect(onReorder).toHaveBeenLastCalledWith(2, 1)
    expect(onReorder).toHaveBeenCalledTimes(2)
    expect(onAddFiles).not.toHaveBeenCalled()
  })

  it('ignores a drop on the same tile and a cancelled drag', () => {
    const { onAddFiles, onReorder, zone } = setup({ items })
    const drag = nativeImageDrag()

    fireEvent.dragStart(tileAt(zone, 1), { dataTransfer: drag })
    fireEvent.drop(tileAt(zone, 1), { dataTransfer: drag })
    expect(onReorder).not.toHaveBeenCalled()

    // Escape cancels a drag: dragend fires without a drop, and a later drop must
    // not move anything either.
    fireEvent.dragStart(tileAt(zone, 0), { dataTransfer: drag })
    fireEvent.dragEnd(tileAt(zone, 0), { dataTransfer: drag })
    fireEvent.drop(tileAt(zone, 1), { dataTransfer: drag })
    expect(onReorder).not.toHaveBeenCalled()
    expect(onAddFiles).not.toHaveBeenCalled()
  })

  it('imports a file dropped onto an occupied tile exactly once', () => {
    const { onAddFiles, onReorder, zone } = setup({ items })
    const file = droppedFile()
    const osDrop = dragTransfer(['Files'], [file])

    // A real external drag over a tile: the tile itself must not swallow it, so the
    // gallery shows its file-hover state and receives the drop for importing.
    fireEvent.dragEnter(tileAt(zone, 0), { dataTransfer: osDrop })
    fireEvent.dragOver(tileAt(zone, 0), { dataTransfer: osDrop })
    expect(zone.className).toContain('border-primary')

    fireEvent.drop(tileAt(zone, 0), { dataTransfer: osDrop })

    expect(onAddFiles).toHaveBeenCalledTimes(1)
    expect(onAddFiles.mock.calls[0]?.[0]).toEqual([file])
    expect(onReorder).not.toHaveBeenCalled()
  })

  it('does not append an image when the gallery is already at its maximum', () => {
    const fullGallery = Array.from({ length: 10 }, (_, index) => ({
      key: `item-${index}`,
      id: index + 1,
      url: `/photo-${index}.png`,
    }))
    const { onAddFiles, onReorder, zone } = setup({ items: fullGallery })

    fireEvent.drop(tileAt(zone, 0), { dataTransfer: dragTransfer(['Files'], [droppedFile()]) })

    // The limit is enforced by the gallery before it asks for an upload.
    expect(onAddFiles).not.toHaveBeenCalled()
    expect(onReorder).not.toHaveBeenCalled()
  })

  it('keeps the browser from starting a native file drag on the image', () => {
    const { zone } = setup({ items })
    const image = tileAt(zone, 0).querySelector('img') as HTMLImageElement
    expect(image.getAttribute('draggable')).toBe('false')
    // The tile itself stays draggable, so pressing anywhere on the card moves it.
    expect(tileAt(zone, 0).getAttribute('draggable')).toBe('true')
  })

  it('does not reorder or import when the gallery is disabled', () => {
    const { onAddFiles, onReorder, zone } = setup({ items, disabled: true })
    const drag = nativeImageDrag()

    fireEvent.dragStart(tileAt(zone, 0), { dataTransfer: drag })
    fireEvent.drop(tileAt(zone, 1), { dataTransfer: drag })
    expect(onReorder).not.toHaveBeenCalled()
    expect(onAddFiles).not.toHaveBeenCalled()

    // A genuine external file cannot be imported into a disabled gallery either.
    fireEvent.drop(tileAt(zone, 1), { dataTransfer: dragTransfer(['Files'], [droppedFile()]) })
    expect(onAddFiles).not.toHaveBeenCalled()
    expect(onReorder).not.toHaveBeenCalled()
  })

  it('still imports a genuine operating-system drop onto the gallery', () => {
    const { onAddFiles, onReorder, zone } = setup({ items })
    const files = [droppedFile(), new File(['x'], 'second.png', { type: 'image/png' })]
    const osDrop = dragTransfer(['Files'], files)

    fireEvent.dragEnter(zone, { dataTransfer: osDrop })
    fireEvent.drop(zone, { dataTransfer: osDrop })

    expect(onAddFiles).toHaveBeenCalledTimes(1)
    expect(onAddFiles.mock.calls[0]?.[0]).toEqual(files)
    expect(onReorder).not.toHaveBeenCalled()
  })
})

describe('gallery upload retry', () => {
  const failedItem = { key: 'failed', file: droppedFile(), previewUrl: 'blob:preview', failed: true }
  const retryButton = () => screen.getByRole('button', { name: 'Повторить загрузку' }) as HTMLButtonElement

  it('offers a retry for a failed image', () => {
    const onRetry = vi.fn()
    setup({ items: [failedItem], onRetry })
    expect(screen.getByText('Не удалось загрузить изображение')).toBeTruthy()
    fireEvent.click(retryButton())
    expect(onRetry).toHaveBeenCalledWith('failed')
  })

  it('disables the retry while the gallery is disabled', () => {
    const onRetry = vi.fn()
    setup({ items: [failedItem], onRetry, disabled: true })
    expect(retryButton().disabled).toBe(true)
    fireEvent.click(retryButton())
    expect(onRetry).not.toHaveBeenCalled()
  })

  it('disables the retry while the image is uploading', () => {
    const onRetry = vi.fn()
    setup({ items: [{ ...failedItem, uploading: true }], onRetry })
    // The uploading overlay replaces the failed state, so no retry is offered.
    expect(screen.queryByRole('button', { name: 'Повторить загрузку' })).toBeNull()
  })
})

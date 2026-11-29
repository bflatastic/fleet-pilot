// Images on a message: picking, pasting and dropping them onto a message box, and showing the
// ones a sent message carries (see shared/attachments.ts).

import { ImagePlus, X } from 'lucide-react'
import { useRef, useState, type ClipboardEvent, type DragEvent } from 'react'

import { IMAGE_EXT, MAX_IMAGE_BYTES, MAX_IMAGE_EDGE, withImages } from '../../../shared/attachments'
import { toast } from '../lib/store'

/** A picked image as a data URL: what the preview shows and what gets stored. */
interface Picked {
  id: number
  url: string
}
let picked = 0

const read = (file: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })

/** A file as an image every agent reads: as it is when it fits, else scaled down or re-encoded. */
async function prepare(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(bitmap.width, bitmap.height))
  if (scale === 1 && file.size <= MAX_IMAGE_BYTES && file.type in IMAGE_EXT) return read(file)
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  const png = canvas.toDataURL('image/png')
  // Base64 is a third longer than the bytes. A photo that is too large as PNG fits as JPEG.
  return png.length * 0.75 <= MAX_IMAGE_BYTES ? png : canvas.toDataURL('image/jpeg', 0.85)
}

/** The images picked for one message box, before the message is sent. */
export function useImages() {
  const [images, setImages] = useState<Picked[]>([])
  const sending = useRef(false)
  const add = (files: Iterable<File>) => {
    for (const file of files) {
      if (!file.type.startsWith('image/')) continue
      prepare(file).then(
        (url) => setImages((cur) => [...cur, { id: ++picked, url }]),
        () => toast('error', `Could not read ${file.name || 'the image'}`),
      )
    }
  }
  return {
    images,
    add,
    remove: (id: number) => setImages((cur) => cur.filter((x) => x.id !== id)),
    /** Spread onto the message box: images pasted or dropped on it are picked. */
    box: {
      // Copied text that comes with a picture of itself (a spreadsheet, a document) pastes as text.
      onPaste: (e: ClipboardEvent) => {
        const files = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'))
        if (!files.length || e.clipboardData.getData('text/plain')) return
        e.preventDefault()
        add(files)
      },
      onDragOver: (e: DragEvent) => e.dataTransfer.types.includes('Files') && e.preventDefault(),
      onDrop: (e: DragEvent) => {
        if (!e.dataTransfer.files.length) return
        e.preventDefault()
        add(e.dataTransfer.files)
      },
    },
    /** Stores the picked images and resolves with `text` naming them; null when that failed (they stay picked). */
    attachTo: async (text: string): Promise<string | null> => {
      if (sending.current) return null
      sending.current = true
      try {
        const names = await Promise.all(images.map(({ url }) => window.api.attach({ mime: url.slice(5, url.indexOf(';')), data: url.slice(url.indexOf(',') + 1) })))
        setImages([])
        return withImages(text, names)
      } catch {
        toast('error', 'Could not attach the images')
        return null
      } finally {
        sending.current = false
      }
    },
  }
}
export type Images = ReturnType<typeof useImages>

/** Opens the file picker; on a phone that is the photo library or the camera. */
export function AttachButton({ images }: { images: Images }) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <>
      <input
        ref={input}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(e) => {
          images.add([...(e.target.files ?? [])])
          // So picking the same file again counts as a change.
          e.target.value = ''
        }}
      />
      <button type="button" className="btn btn-ghost btn-sm btn-square shrink-0" title="Attach images (you can also paste or drop them)" aria-label="Attach images" onClick={() => input.current?.click()}>
        <ImagePlus size={15} />
      </button>
    </>
  )
}

/** The picked images, each with a button to take it off again. */
export function PickedImages({ images, className = '' }: { images: Images; className?: string }) {
  if (!images.images.length) return null
  return (
    <div className={`flex flex-wrap gap-2 ${className}`}>
      {images.images.map((x) => (
        <div key={x.id} className="relative">
          <img src={x.url} alt="Attached image" className="size-14 rounded-field border hairline object-cover" />
          <button type="button" className="btn btn-circle absolute -top-1.5 -right-1.5 size-5 min-h-0 border hairline bg-base-100 p-0" title="Remove image" aria-label="Remove image" onClick={() => images.remove(x.id)}>
            <X size={11} />
          </button>
        </div>
      ))}
    </div>
  )
}

/** Under a dialog's message box: the attach button and what is picked. */
export function ImageTray({ images }: { images: Images }) {
  return (
    <div className="mt-1 flex items-center gap-2">
      <AttachButton images={images} />
      {images.images.length ? <PickedImages images={images} /> : <span className="faint text-xs">Attach, paste or drop images</span>}
    </div>
  )
}

/** An image a sent message carries: small in the conversation, at its own size after a click. */
export function AttachedImage({ name }: { name: string }) {
  const [large, setLarge] = useState(false)
  return (
    <button type="button" className={large ? 'cursor-zoom-out' : 'cursor-zoom-in'} title={large ? 'Show smaller' : 'Show larger'} aria-expanded={large} onClick={() => setLarge(!large)}>
      <img src={window.api.attachmentUrl(name)} alt="Attached image" loading="lazy" className={`max-w-full rounded-field border hairline ${large ? '' : 'max-h-40'}`} />
    </button>
  )
}

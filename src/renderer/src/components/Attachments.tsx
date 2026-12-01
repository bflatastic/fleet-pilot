// Images and files on a message: picking (on a phone: the camera, the photo library or files),
// pasting and dropping them onto a message box, and showing the ones a sent message carries (see
// shared/attachments.ts).

import { FileText, Paperclip, X } from 'lucide-react'
import { useRef, useState, type ClipboardEvent, type DragEvent } from 'react'

import { IMAGE_EXT, MAX_FILE_BYTES, MAX_IMAGE_BYTES, MAX_IMAGE_EDGE, fileMark, imageMark, withAttachments } from '../../../shared/attachments'
import { bytes } from '../lib/format'
import { toast } from '../lib/store'
import { REMOTE } from '../lib/web-api'

/** A picked image or file as a data URL: what the preview shows and what gets stored. A file has its name and size. */
interface Picked {
  id: number
  url: string
  file?: { name: string; size: number }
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

/** The images and files picked for one message box, before the message is sent. */
export function useAttachments() {
  const [items, setItems] = useState<Picked[]>([])
  const sending = useRef(false)
  const push = (item: Omit<Picked, 'id'>) => setItems((cur) => [...cur, { ...item, id: ++picked }])
  const asFile = (file: File) => {
    if (file.size > MAX_FILE_BYTES) return toast('error', `${file.name} is larger than ${bytes(MAX_FILE_BYTES)}`)
    read(file).then(
      (url) => push({ url, file: { name: file.name || 'file', size: file.size } }),
      () => toast('error', `Could not read ${file.name || 'the file'}`),
    )
  }
  // An image the page can't decode (a camera's HEIC, say) still goes along, as a file.
  const add = (files: Iterable<File>) => {
    for (const file of files) {
      if (file.type.startsWith('image/')) prepare(file).then((url) => push({ url }), () => asFile(file))
      else asFile(file)
    }
  }
  return {
    images: items,
    add,
    remove: (id: number) => setItems((cur) => cur.filter((x) => x.id !== id)),
    /** Spread onto the message box: images and files pasted or dropped on it are picked. */
    box: {
      // Copied text that comes with a picture of itself (a spreadsheet, a document) pastes as text.
      onPaste: (e: ClipboardEvent) => {
        const files = [...e.clipboardData.files]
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
    /** Stores what is picked and resolves with `text` naming it; null when that failed (it stays picked). */
    attachTo: async (text: string): Promise<string | null> => {
      if (sending.current) return null
      sending.current = true
      try {
        const marks = await Promise.all(
          items.map(async ({ url, file }) => {
            const name = await window.api.attach({ mime: url.slice(5, url.indexOf(';')), data: url.slice(url.indexOf(',') + 1), ...(file && { name: file.name }) })
            return file ? fileMark(file.name, name) : imageMark(name)
          }),
        )
        setItems([])
        return withAttachments(text, marks)
      } catch (e) {
        toast('error', `Could not attach: ${(e as Error).message}`)
        return null
      } finally {
        sending.current = false
      }
    },
  }
}
export type Attachments = ReturnType<typeof useAttachments>

/** Opens the picker: files on a computer; on a phone the system offers the camera, the photo library and files. */
export function AttachButton({ images }: { images: Attachments }) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          images.add([...(e.target.files ?? [])])
          // So picking the same file again counts as a change.
          e.target.value = ''
        }}
      />
      <button type="button" className="btn btn-ghost btn-sm btn-square shrink-0" title="Attach photos or files (you can also paste or drop them)" aria-label="Attach photos or files" onClick={() => input.current?.click()}>
        <Paperclip size={15} />
      </button>
    </>
  )
}

const remove = 'btn btn-circle absolute -top-1.5 -right-1.5 size-5 min-h-0 border hairline bg-base-100 p-0'

/** The picked images and files, each with a button to take it off again. */
export function PickedAttachments({ images, className = '' }: { images: Attachments; className?: string }) {
  if (!images.images.length) return null
  return (
    <div className={`flex flex-wrap gap-2 ${className}`}>
      {images.images.map((x) => (
        <div key={x.id} className="relative">
          {x.file ? (
            <div className="flex h-14 max-w-48 items-center gap-2 rounded-field border hairline px-2.5" title={x.file.name}>
              <FileText size={16} className="muted shrink-0" aria-hidden />
              <div className="min-w-0">
                <div className="truncate text-xs font-medium">{x.file.name}</div>
                <div className="faint text-[11px] tabular-nums">{bytes(x.file.size)}</div>
              </div>
            </div>
          ) : (
            <img src={x.url} alt="Attached image" className="size-14 rounded-field border hairline object-cover" />
          )}
          <button type="button" className={remove} title="Remove" aria-label={`Remove ${x.file?.name ?? 'image'}`} onClick={() => images.remove(x.id)}>
            <X size={11} />
          </button>
        </div>
      ))}
    </div>
  )
}

/** Under a dialog's message box: the attach button and what is picked. */
export function AttachmentTray({ images }: { images: Attachments }) {
  return (
    <div className="mt-1 flex items-center gap-2">
      <AttachButton images={images} />
      {images.images.length ? <PickedAttachments images={images} /> : <span className="faint text-xs">Attach, paste or drop photos and files</span>}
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

/** A file a sent message carries: opens on a phone, shows in its folder on the computer. */
export function AttachedFile({ name, label }: { name: string; label: string }) {
  return (
    <button
      type="button"
      className="inline-flex max-w-full items-center gap-1.5 rounded-field border hairline bg-base-100 px-2 py-1 align-middle text-xs hover:bg-base-content/5"
      title={REMOTE ? `Open ${label}` : `Show ${label} in its folder`}
      onClick={() => window.api.openAttachment(name)}
    >
      <FileText size={13} className="muted shrink-0" aria-hidden />
      <span className="truncate">{label}</span>
    </button>
  )
}

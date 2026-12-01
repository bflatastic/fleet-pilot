// What the developer attaches to a message: images, and files of any kind. Fleet Pilot keeps each
// one as a file in its data folder, and the message names it in Markdown: an image as
// `![image](attachment:<file>)`, a file as `[report.pdf](attachment:<file>)`. So a task's
// instructions, a queued message and the conversation history carry them as plain text; only on
// the way to the agent does an image become an image again, and a file the path to read it from.

/** The image formats every agent reads, by MIME type, with the extension a stored one gets. */
export const IMAGE_EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }
export const MAX_IMAGE_BYTES = 5_000_000
/** Agents scale larger ones down themselves, or refuse them. */
export const MAX_IMAGE_EDGE = 2000
/** Any other file: the agent reads it from disk with its own tools. */
export const MAX_FILE_BYTES = 20_000_000

/** An attachment on its way to be stored: its bytes in base64, and for a file (not an image) its name. */
export interface NewAttachment {
  mime: string
  data: string
  name?: string
}

const IMAGE = '[0-9a-f]{32}\\.(?:png|jpg|gif|webp)'
/** A stored file keeps its own name after the id, so the agent sees what it is (`<id>-report.pdf`). */
const FILE = '[0-9a-f]{32}-[\\w.-]{1,100}'
/** A stored attachment's file name. */
export const isAttachment = (name: string) => new RegExp(`^(?:${IMAGE}|${FILE})$`).test(name)
export const isImageAttachment = (name: string) => new RegExp(`^${IMAGE}$`).test(name)
export const imageMime = (name: string) => Object.keys(IMAGE_EXT).find((mime) => name.endsWith(`.${IMAGE_EXT[mime]}`)) ?? ''
/** The name a file is stored under: its own, made safe for any file system. */
export const storedFileName = (id: string, name: string) => `${id}-${name.replace(/[^\w.-]+/g, '_').replace(/^\.+/, '').slice(-100) || 'file'}`
/** The name a stored file was attached with (as far as it was safe to keep). */
export const fileLabel = (name: string) => name.slice(33)

/** As written in a message; also what shared/markdown.ts reads. */
export const IMAGE_MARK = `!\\[[^\\]\\n]*\\]\\(attachment:(${IMAGE})\\)`
export const FILE_MARK = `\\[([^\\]\\n]*)\\]\\(attachment:(${FILE})\\)`
export const imageMark = (name: string) => `![image](attachment:${name})`
export const fileMark = (label: string, name: string) => `[${label.replace(/[\]\n]/g, ' ')}](attachment:${name})`

/** A message with its attachments' marks after the text. */
export const withAttachments = (text: string, marks: string[]) => [text.trim(), marks.join('\n')].filter(Boolean).join('\n\n')
export const withImages = (text: string, names: string[]) => withAttachments(text, names.map(imageMark))

/**
 * A message's text and the images it names. `label` is what stands in the text where image `n`
 * was: `[Image #n]` for an agent, which gets the images themselves next to the text.
 */
export function splitImages(text: string, label: (n: number) => string = (n) => `[Image #${n}]`): { text: string; images: string[] } {
  const images: string[] = []
  const rest = text.replace(new RegExp(IMAGE_MARK, 'g'), (_mark, name: string) => label(images.push(name)))
  return { text: images.length ? rest.trim() : text, images }
}

/** A message as an agent gets it: each attached file becomes where to read it (`where` gives the path). */
export const withFilePaths = (text: string, where: (name: string) => string) =>
  text.replace(new RegExp(FILE_MARK, 'g'), (_mark, label: string, name: string) => `[Attached file "${label}": ${where(name)}]`)

/** A message as text only, for a title or a one-line preview: images left out, files by their names. */
export const withoutImages = (text: string) => splitImages(text, () => '').text.replace(new RegExp(FILE_MARK, 'g'), '$1')

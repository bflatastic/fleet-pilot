// Images the developer attaches to a message. Fleet Pilot keeps each one as a file in its data
// folder, and the message names it in Markdown (`![image](attachment:<file>)`). So a task's
// instructions, a queued message and the conversation history carry their images as plain text;
// only on the way to the agent do they become images again.

/** The formats every agent reads, by MIME type, with the extension a stored one gets. */
export const IMAGE_EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }
export const MAX_IMAGE_BYTES = 5_000_000
/** Agents scale larger ones down themselves, or refuse them. */
export const MAX_IMAGE_EDGE = 2000

/** An image on its way to be stored: its bytes in base64. */
export interface NewImage {
  mime: string
  data: string
}

const NAME = '[0-9a-f]{32}\\.(?:png|jpg|gif|webp)'
/** A stored image's file name. */
export const isAttachment = (name: string) => new RegExp(`^${NAME}$`).test(name)
export const imageMime = (name: string) => Object.keys(IMAGE_EXT).find((mime) => name.endsWith(`.${IMAGE_EXT[mime]}`)) ?? ''
/** As written in a message; also what shared/markdown.ts reads as an image. */
export const IMAGE_MARK = `!\\[[^\\]\\n]*\\]\\(attachment:(${NAME})\\)`

/** A message with its images named after the text. */
export const withImages = (text: string, names: string[]) => [text.trim(), names.map((name) => `![image](attachment:${name})`).join('\n')].filter(Boolean).join('\n\n')

/**
 * A message's text and the images it names. `label` is what stands in the text where image `n`
 * was: `[Image #n]` for an agent, which gets the images themselves next to the text.
 */
export function splitImages(text: string, label: (n: number) => string = (n) => `[Image #${n}]`): { text: string; images: string[] } {
  const images: string[] = []
  const rest = text.replace(new RegExp(IMAGE_MARK, 'g'), (_mark, name: string) => label(images.push(name)))
  return { text: images.length ? rest.trim() : text, images }
}

/** A message as text only, for a title or a one-line preview. */
export const withoutImages = (text: string) => splitImages(text, () => '').text

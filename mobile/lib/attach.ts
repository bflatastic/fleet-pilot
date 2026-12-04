// Photos for a message: picked from the library, scaled to what agents read (MAX_IMAGE_EDGE) as
// JPEG, which also turns the camera's HEIC into something every agent reads, and stored on the
// computer right away, so sending is instant.

import { ImageManipulator, SaveFormat } from 'expo-image-manipulator'
import * as ImagePicker from 'expo-image-picker'

import { MAX_IMAGE_EDGE } from '@shared/attachments'

import { attach } from './fleet'

export interface Picked {
  /** Where the phone shows it from. */
  uri: string
  /** Its name on the computer, for the message (`imageMark`). */
  name: string
}

async function store(asset: ImagePicker.ImagePickerAsset): Promise<Picked> {
  const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(asset.width, asset.height))
  const context = ImageManipulator.manipulate(asset.uri)
  if (scale < 1) context.resize({ width: Math.round(asset.width * scale), height: Math.round(asset.height * scale) })
  const image = await (await context.renderAsync()).saveAsync({ format: SaveFormat.JPEG, compress: 0.8, base64: true })
  return { uri: image.uri, name: await attach({ mime: 'image/jpeg', data: image.base64! }) }
}

/** Lets the developer pick up to `limit` photos and stores them. Resolves with none when cancelled. */
export async function pickImages(limit: number): Promise<Picked[]> {
  const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsMultipleSelection: true, selectionLimit: limit, quality: 1 })
  return result.canceled ? [] : Promise.all(result.assets.map(store))
}

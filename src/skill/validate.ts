import type { Category } from '../config.js'
import { HttpError } from '../errors.js'

export const APPS = ['Word', 'Excel', 'PowerPoint', 'Outlook'] as const
export type App = (typeof APPS)[number]
export const MAX_TAGS = 8
export const MAX_UPLOADER = 64
// Letters of any script (Hebrew too), digits and hyphens; upper case is lowered before the check.
const TAG = /^[\p{Ll}\p{Lo}\p{N}-]{2,32}$/u

export interface UploadFields {
  apps: App[]
  categories: string[]
  tags: string[]
  uploader: string | null
}

const bad = (code: string, message: string) => new HttpError(400, code, message)
const list = (raw: string | undefined) => [...new Set((raw ?? '').split(',').map((s) => s.trim()).filter(Boolean))]

/** The upload form's fields, checked and normalized. Raw values are the multipart strings (comma-separated lists). */
export function checkFields(raw: Record<string, string | undefined>, categories: Category[]): UploadFields {
  const apps = list(raw.apps)
  const unknownApp = apps.find((a) => !(APPS as readonly string[]).includes(a))
  if (apps.length === 0 || unknownApp) {
    throw bad('bad_apps', unknownApp ? `Unknown app '${unknownApp}'; use ${APPS.join(', ')}.` : 'Choose at least one app the skill works in.')
  }

  const cats = list(raw.categories)
  const unknownCat = cats.find((c) => !categories.some((k) => k.id === c))
  if (cats.length === 0 || unknownCat) {
    throw bad('bad_categories', unknownCat ? `Unknown category '${unknownCat}'.` : 'Choose at least one category.')
  }

  const tags = [...new Set(list(raw.tags).map((t) => t.toLowerCase().replace(/^#/, '').replace(/\s+/g, '-')))]
  const badTag = tags.find((t) => !TAG.test(t))
  if (badTag !== undefined) throw bad('bad_tag', `The tag '${badTag}' must be 2 to 32 letters, digits or hyphens.`)
  if (tags.length > MAX_TAGS) throw bad('too_many_tags', `A skill can have at most ${MAX_TAGS} tags.`)

  const uploader = (raw.uploader ?? '').trim()
  if (uploader.length > MAX_UPLOADER) throw bad('bad_uploader', `The name is longer than ${MAX_UPLOADER} characters.`)

  return { apps: apps as App[], categories: cats, tags, uploader: uploader || null }
}

import yauzl from 'yauzl'
import yazl from 'yazl'
import { HttpError } from '../errors.js'

// The add-in's own limits (SkillCatalog: MaxFiles, MaxFileBytes), so nothing stored here is something it would skip.
export const MAX_FILES = 200
export const MAX_FILE_BYTES = 256 * 1024
// Directories and skipped entries count too, so a zip of a million empty folders is refused before it is walked.
const MAX_ENTRIES = 1000
const S_IFMT = 0o170000
const S_IFLNK = 0o120000

export interface SkillArchive {
  /** SKILL.md's text. */
  skillMd: string
  /** The folder the zip wrapped the skill in, or null when SKILL.md was at the root. */
  folder: string | null
  /** Every other file, '/'-separated relative paths, sorted. */
  files: { path: string; size: number }[]
  /** The archive re-packed from the checked files only, SKILL.md at its root. This is what gets stored. */
  zip: Buffer
}

const bad = (code: string, message: string) => new HttpError(400, code, message)

/**
 * Reads an uploaded zip and refuses anything unsafe or anything the add-in would not load: paths that leave the
 * folder, links, too many files, a file over 256 KB (declared or actually inflated), more than `maxTotalBytes` in all.
 * Dot-entries and __MACOSX are dropped, as the add-in ignores them.
 */
export async function readSkillArchive(buf: Buffer, maxTotalBytes: number): Promise<SkillArchive> {
  const entries = await inflateAll(buf, maxTotalBytes)

  let prefix = ''
  if (!entries.has('SKILL.md')) {
    const tops = new Set([...entries.keys()].map((p) => p.split('/')[0]))
    const [only] = tops
    if (tops.size !== 1 || only === undefined || !entries.has(`${only}/SKILL.md`)) {
      throw bad('no_skill_md', tops.size > 1
        ? 'The zip must hold one skill: SKILL.md at the top, or one folder with SKILL.md in it.'
        : 'The zip has no SKILL.md at the top or in its one folder.')
    }
    prefix = `${only}/`
  }

  const skillMd = entries.get(`${prefix}SKILL.md`)!
  const files: { path: string; size: number }[] = []
  const out = new yazl.ZipFile()
  // A fixed date: the same files always re-pack to the same bytes and so the same sha256.
  const mtime = new Date(Date.UTC(2020, 0, 1))
  for (const [path, data] of [...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const rel = path.slice(prefix.length)
    out.addBuffer(data, rel, { mtime, mode: 0o100644 })
    if (rel !== 'SKILL.md') files.push({ path: rel, size: data.length })
  }
  if (files.length > MAX_FILES) throw bad('too_many_files', `A skill can have at most ${MAX_FILES} files besides SKILL.md.`)
  out.end()

  return {
    skillMd: skillMd.toString('utf8'),
    folder: prefix ? prefix.slice(0, -1) : null,
    files,
    zip: await collect(out.outputStream),
  }
}

/** Every file entry, inflated and checked, keyed by its normalized path. */
function inflateAll(buf: Buffer, maxTotalBytes: number): Promise<Map<string, Buffer>> {
  return new Promise((resolve, reject) => {
    // strictFileNames off: yauzl turns Windows '\' into '/', and checkPath below does the refusing.
    yauzl.fromBuffer(buf, { lazyEntries: true, decodeStrings: true, validateEntrySizes: true, strictFileNames: false }, (err, zip) => {
      if (err || !zip) return reject(bad('bad_zip', 'The file is not a readable zip.'))
      if (zip.entryCount > MAX_ENTRIES) return reject(bad('too_many_files', `The zip has more than ${MAX_ENTRIES} entries.`))
      const files = new Map<string, Buffer>()
      // Lowercased paths seen so far: Windows, where the add-in installs, treats a.md and A.md as one file.
      const seen = new Set<string>()
      let total = 0
      const fail = (e: unknown) => {
        zip.close()
        const message = (e as Error).message
        // yauzl checks names too, before checkPath sees them; keep its refusal but report it as what it is.
        if (!(e instanceof HttpError) && /absolute path|invalid relative path|invalid characters in fileName/.test(message)) {
          return reject(bad('unsafe_path', `The zip has an entry with an unsafe path (${message}).`))
        }
        reject(e instanceof HttpError ? e : bad('bad_zip', 'The zip is damaged: ' + message))
      }
      zip.on('error', fail)
      zip.on('end', () => resolve(files))
      zip.on('entry', (entry: yauzl.Entry) => {
        try {
          const path = checkPath(entry.fileName)
          if (((entry.externalFileAttributes >>> 16) & S_IFMT) === S_IFLNK) throw bad('symlink', `${path} is a link; a skill can only hold real files.`)
          if (path.endsWith('/') || skipped(path)) return zip.readEntry()
          if (seen.has(path.toLowerCase())) throw bad('duplicate_path', `The zip holds ${path} twice (names that differ only in case are the same file on Windows).`)
          seen.add(path.toLowerCase())
          if (entry.uncompressedSize > MAX_FILE_BYTES) throw tooBig(path)
          if (files.size >= MAX_FILES + 1) throw bad('too_many_files', `A skill can have at most ${MAX_FILES} files besides SKILL.md.`)
        } catch (e) {
          return fail(e)
        }
        zip.openReadStream(entry, (err2, stream) => {
          if (err2 || !stream) return fail(err2 ?? new Error('no stream'))
          const chunks: Buffer[] = []
          let size = 0
          stream.on('data', (c: Buffer) => {
            size += c.length
            total += c.length
            // Counted while inflating, so a header that lies about the size can't get past the limits.
            if (size > MAX_FILE_BYTES) return stream.destroy(tooBig(entry.fileName))
            if (total > maxTotalBytes) return stream.destroy(bad('too_large', `The skill is larger than ${Math.floor(maxTotalBytes / 1024 / 1024)} MB unpacked.`))
            chunks.push(c)
          })
          stream.on('error', fail)
          stream.on('end', () => {
            files.set(entry.fileName.replace(/\\/g, '/'), Buffer.concat(chunks))
            zip.readEntry()
          })
        })
      })
      zip.readEntry()
    })
  })
}

const tooBig = (path: string) => bad('file_too_large', `${path} is larger than ${MAX_FILE_BYTES / 1024} KB.`)

/** The path, '/'-separated, or a refusal when it could leave the skill folder. */
function checkPath(raw: string): string {
  const path = raw.replace(/\\/g, '/')
  const segments = path.replace(/\/$/, '').split('/')
  const unsafe =
    path.includes('\0') ||
    path.startsWith('/') ||
    /^[a-zA-Z]:/.test(path) ||
    // A trailing dot or space: Windows (where the add-in installs) drops it, so "SKILL.md." would overwrite SKILL.md.
    segments.some((s) => s === '' || s === '.' || s === '..' || s.includes(':') || s.endsWith('.') || s.endsWith(' '))
  if (unsafe) throw bad('unsafe_path', `The zip has an entry with an unsafe path: ${JSON.stringify(raw)}.`)
  return path
}

// Dot-entries (.git, .DS_Store) and macOS's __MACOSX folder: never part of a skill, ignored by the add-in.
function skipped(path: string): boolean {
  const segments = path.split('/')
  return segments[0] === '__MACOSX' || segments.some((s) => s.startsWith('.'))
}

function collect(stream: NodeJS.ReadableStream): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    stream.on('data', (c: Buffer) => chunks.push(c))
    stream.on('end', () => resolve(Buffer.concat(chunks)))
    stream.on('error', reject)
  })
}

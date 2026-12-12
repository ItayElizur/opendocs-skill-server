import { createHash } from 'node:crypto'
import yauzl from 'yauzl'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { createPool } from '../src/db.js'
import { buildApp } from '../src/server.js'
import { TEST_DATABASE_URL, testConfig } from './helpers.js'
import { rawZip, skillMd, type RawEntry } from './zip.js'

const pool = createPool(TEST_DATABASE_URL)
const app = buildApp({ config: testConfig({ uploadsPerHour: 1000 }), pool })
afterAll(async () => {
  await app.close()
  await pool.end()
})
beforeEach(async () => {
  await pool.query('truncate skills')
})

function upload(zip: Buffer | null, fields: Record<string, string> = { apps: 'Word,Outlook', categories: 'reports', tags: 'Weekly, status' }) {
  const form = new FormData()
  for (const [k, v] of Object.entries(fields)) form.append(k, v)
  if (zip) form.append('archive', new Blob([new Uint8Array(zip)]), 'skill.zip')
  return app.inject({ method: 'POST', url: '/api/v1/skills', payload: form })
}
const zipOf = (...entries: RawEntry[]) => rawZip(entries)

function names(zip: Buffer): Promise<string[]> {
  return new Promise((resolve, reject) =>
    yauzl.fromBuffer(zip, { lazyEntries: false }, (err, z) => {
      if (err || !z) return reject(err)
      const out: string[] = []
      z.on('entry', (e: yauzl.Entry) => out.push(e.fileName))
      z.on('end', () => resolve(out.sort()))
    }),
  )
}

describe('POST /api/v1/skills', () => {
  it('stores a valid skill, normalized, and answers 201 with its id', async () => {
    const res = await upload(zipOf({ name: 'SKILL.md', data: skillMd('weekly-report') }, { name: 'references/template.md', data: '# T' }), { apps: 'Word,Outlook', categories: 'reports', tags: 'Weekly, status, weekly, דוח שבועי', uploader: '  Dana (PMO) ' })
    expect(res.statusCode).toBe(201)
    const { id, name } = res.json()
    expect(name).toBe('weekly-report')
    expect(id).toMatch(/^[0-9a-hjkmnp-tv-z]{10}$/)

    const { rows } = await pool.query('select * from skills where id = $1', [id])
    const row = rows[0]
    expect(row).toMatchObject({ name: 'weekly-report', description: 'Writes the weekly report.', apps: ['Word', 'Outlook'], categories: ['reports'], tags: ['weekly', 'status', 'דוח-שבועי'], uploader: 'Dana (PMO)', body: '1. Read the document.', argument_hint: null })
    expect(row.files).toEqual([{ path: 'references/template.md', size: 3 }])
    expect(row.sha256).toBe(createHash('sha256').update(row.archive).digest('hex'))
    expect(await names(row.archive)).toEqual(['SKILL.md', 'references/template.md'])
  })

  it('strips one top-level folder and drops dot-entries and __MACOSX', async () => {
    const res = await upload(zipOf(
      { name: 'weekly/' },
      { name: 'weekly/SKILL.md', data: skillMd('weekly') },
      { name: 'weekly/refs/a.md', data: 'a' },
      { name: 'weekly/.DS_Store', data: 'x' },
      { name: '__MACOSX/weekly/._SKILL.md', data: 'x' },
    ))
    expect(res.statusCode).toBe(201)
    const { rows } = await pool.query('select archive, files from skills')
    expect(await names(rows[0].archive)).toEqual(['SKILL.md', 'refs/a.md'])
    expect(rows[0].files).toEqual([{ path: 'refs/a.md', size: 1 }])
  })

  it('takes the name from the folder when SKILL.md has none', async () => {
    const res = await upload(zipOf({ name: 'from-folder/SKILL.md', data: '---\ndescription: No name line.\n---\nBody' }))
    expect(res.json()).toMatchObject({ name: 'from-folder' })
  })

  it('refuses a taken name with 409', async () => {
    expect((await upload(zipOf({ name: 'SKILL.md', data: skillMd('dup') }))).statusCode).toBe(201)
    const res = await upload(zipOf({ name: 'SKILL.md', data: skillMd('dup', 'Another one.') }))
    expect(res.statusCode).toBe(409)
    expect(res.json().error).toBe('name_taken')
  })

  const refusals: [string, () => Buffer, string][] = [
    ['zip slip', () => zipOf({ name: 'SKILL.md', data: skillMd('x') }, { name: '../evil.md', data: 'x' }), 'unsafe_path'],
    ['an absolute path', () => zipOf({ name: 'SKILL.md', data: skillMd('x') }, { name: '/etc/x', data: 'x' }), 'unsafe_path'],
    ['a drive letter', () => zipOf({ name: 'SKILL.md', data: skillMd('x') }, { name: 'C:/x.md', data: 'x' }), 'unsafe_path'],
    ['a backslash traversal', () => zipOf({ name: 'SKILL.md', data: skillMd('x') }, { name: 'refs\\..\\..\\x.md', data: 'x' }), 'unsafe_path'],
    ['a symlink', () => zipOf({ name: 'SKILL.md', data: skillMd('x') }, { name: 'link', data: '/etc/passwd', mode: 0o120777 }), 'symlink'],
    ['a file over 256 KB', () => zipOf({ name: 'SKILL.md', data: skillMd('x') }, { name: 'big.md', data: Buffer.alloc(256 * 1024 + 1) }), 'file_too_large'],
    ['a zip bomb (declared small, inflates big)', () => zipOf({ name: 'SKILL.md', data: skillMd('x') }, { name: 'bomb.md', data: Buffer.alloc(5 * 1024 * 1024), declaredSize: 10 }), 'bad_zip'],
    ['201 files besides SKILL.md', () => zipOf({ name: 'SKILL.md', data: skillMd('x') }, ...Array.from({ length: 201 }, (_, i) => ({ name: `f${i}.md`, data: 'x' }))), 'too_many_files'],
    ['a second SKILL.md with a trailing dot', () => zipOf({ name: 'SKILL.md', data: skillMd('x') }, { name: 'SKILL.md.', data: skillMd('y') }), 'unsafe_path'],
    ['a name ending in a space', () => zipOf({ name: 'SKILL.md', data: skillMd('x') }, { name: 'refs /a.md', data: 'a' }), 'unsafe_path'],
    ['two names that differ only in case', () => zipOf({ name: 'SKILL.md', data: skillMd('x') }, { name: 'refs/a.md', data: 'a' }, { name: 'refs/A.md', data: 'A' }), 'duplicate_path'],
    ['the same path twice', () => zipOf({ name: 'SKILL.md', data: skillMd('x') }, { name: 'SKILL.md', data: skillMd('y') }), 'duplicate_path'],
    ['no SKILL.md', () => zipOf({ name: 'README.md', data: 'x' }), 'no_skill_md'],
    ['two top-level folders', () => zipOf({ name: 'a/SKILL.md', data: skillMd('a') }, { name: 'b/SKILL.md', data: skillMd('b') }), 'no_skill_md'],
    ['a bad frontmatter name', () => zipOf({ name: 'SKILL.md', data: skillMd('Bad_Name') }), 'bad_skill_md'],
    ['no name at the root', () => zipOf({ name: 'SKILL.md', data: '---\ndescription: d\n---\n' }), 'bad_skill_md'],
    ['not a zip', () => Buffer.from('hello'), 'bad_zip'],
  ]
  for (const [what, zip, code] of refusals) {
    it(`refuses ${what}`, async () => {
      const res = await upload(zip())
      expect(res.statusCode).toBe(400)
      expect(res.json().error).toBe(code)
      expect((await pool.query('select count(*)::int as n from skills')).rows[0].n).toBe(0)
    })
  }

  it('refuses bad fields', async () => {
    const zip = zipOf({ name: 'SKILL.md', data: skillMd('fields') })
    const cases: [Record<string, string>, string][] = [
      [{ categories: 'reports' }, 'bad_apps'],
      [{ apps: 'Word,Access', categories: 'reports' }, 'bad_apps'],
      [{ apps: 'Word' }, 'bad_categories'],
      [{ apps: 'Word', categories: 'cooking' }, 'bad_categories'],
      [{ apps: 'Word', categories: 'reports', tags: 'ok,a' }, 'bad_tag'],
      [{ apps: 'Word', categories: 'reports', tags: 'a_b' }, 'bad_tag'],
      [{ apps: 'Word', categories: 'reports', tags: 'שלום!' }, 'bad_tag'],
      [{ apps: 'Word', categories: 'reports', tags: 'a1,b2,c3,d4,e5,f6,g7,h8,i9' }, 'too_many_tags'],
      [{ apps: 'Word', categories: 'reports', uploader: 'x'.repeat(65) }, 'bad_uploader'],
    ]
    for (const [fields, code] of cases) {
      const res = await upload(zip, fields)
      expect([res.statusCode, res.json().error]).toEqual([400, code])
    }
  })

  it('refuses a request with no archive', async () => {
    const res = await upload(null)
    expect([res.statusCode, res.json().error]).toEqual([400, 'missing_archive'])
  })

  it('refuses an upload over MAX_UPLOAD_MB with 413', async () => {
    const small = buildApp({ config: testConfig({ maxUploadBytes: 64 * 1024 }), pool })
    const form = new FormData()
    form.append('apps', 'Word')
    form.append('categories', 'reports')
    form.append('archive', new Blob([new Uint8Array(200 * 1024)]), 'big.zip')
    const res = await small.inject({ method: 'POST', url: '/api/v1/skills', payload: form })
    await small.close()
    expect([res.statusCode, res.json().error]).toEqual([413, 'too_large'])
  })

  it('rate-limits uploads per IP', async () => {
    const limited = buildApp({ config: testConfig({ uploadsPerHour: 2 }), pool })
    const codes: number[] = []
    for (let i = 0; i < 3; i++) {
      const form = new FormData()
      form.append('apps', 'Word')
      form.append('categories', 'reports')
      form.append('archive', new Blob([new Uint8Array(zipOf({ name: 'SKILL.md', data: skillMd(`rl-${i}`) }))]), 's.zip')
      codes.push((await limited.inject({ method: 'POST', url: '/api/v1/skills', payload: form })).statusCode)
    }
    await limited.close()
    expect(codes).toEqual([201, 201, 429])
  })
})

import { createHash } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { prefixQuery } from '../src/routes/browse.js'
import { createPool } from '../src/db.js'
import { buildApp } from '../src/server.js'
import { TEST_DATABASE_URL, testConfig } from './helpers.js'
import { rawZip, skillMd } from './zip.js'

const pool = createPool(TEST_DATABASE_URL)
const app = buildApp({ config: testConfig({ uploadsPerHour: 1000 }), pool })
const ids: Record<string, string> = {}

const SEED = [
  { name: 'weekly-report', description: 'Writes the weekly status report.', apps: 'Word,Outlook', categories: 'reports', tags: 'status,weekly', downloads: 50, daysAgo: 3 },
  { name: 'meeting-recap', description: 'Drafts a recap email after a meeting.', apps: 'Outlook', categories: 'meetings,email', tags: 'recap', downloads: 90, daysAgo: 1 },
  { name: 'pivot-summary', description: 'Builds a pivot table summary.', apps: 'Excel', categories: 'data', tags: 'pivot', downloads: 10, daysAgo: 30 },
  { name: 'budget-variance', description: 'Explains 100% of budget variances.', apps: 'Excel', categories: 'finance,data', tags: 'budget', downloads: 10, daysAgo: 5 },
]

beforeAll(async () => {
  await pool.query('truncate skills')
  for (const s of SEED) {
    const form = new FormData()
    form.append('apps', s.apps)
    form.append('categories', s.categories)
    form.append('tags', s.tags)
    form.append('archive', new Blob([new Uint8Array(rawZip([{ name: 'SKILL.md', data: skillMd(s.name, s.description) }, { name: 'refs/a.md', data: 'abc' }]))]), 's.zip')
    const res = await app.inject({ method: 'POST', url: '/api/v1/skills', payload: form })
    expect(res.statusCode).toBe(201)
    ids[s.name] = res.json().id
    await pool.query(`update skills set downloads = $1, created_at = now() - make_interval(days => $2) where name = $3`, [s.downloads, s.daysAgo, s.name])
  }
})
afterAll(async () => {
  await app.close()
  await pool.end()
})

async function list(qs: string) {
  const res = await app.inject({ method: 'GET', url: '/api/v1/skills' + qs })
  return { status: res.statusCode, body: res.json() }
}
const namesOf = async (qs: string) => (await list(qs)).body.items.map((i: { name: string }) => i.name)

describe('GET /api/v1/skills', () => {
  it('lists everything by downloads, then newest', async () => {
    const { status, body } = await list('')
    expect(status).toBe(200)
    expect(body.total).toBe(4)
    expect(body.items.map((i: { name: string }) => i.name)).toEqual(['meeting-recap', 'weekly-report', 'budget-variance', 'pivot-summary'])
    expect(body.items[0]).toEqual({
      id: ids['meeting-recap'], name: 'meeting-recap', description: 'Drafts a recap email after a meeting.', apps: ['Outlook'],
      categories: ['meetings', 'email'], tags: ['recap'], downloads: 90, createdAt: expect.any(String), uploader: null,
    })
  })

  it('sorts by newest and by name', async () => {
    expect(await namesOf('?sort=newest')).toEqual(['meeting-recap', 'weekly-report', 'budget-variance', 'pivot-summary'])
    expect(await namesOf('?sort=name')).toEqual(['budget-variance', 'meeting-recap', 'pivot-summary', 'weekly-report'])
  })

  it('filters by app (OR within the key) and category, ANDed together', async () => {
    expect(await namesOf('?app=Excel&sort=name')).toEqual(['budget-variance', 'pivot-summary'])
    expect(await namesOf('?app=Excel&app=Word&sort=name')).toEqual(['budget-variance', 'pivot-summary', 'weekly-report'])
    expect(await namesOf('?app=Excel&category=finance')).toEqual(['budget-variance'])
    expect(await namesOf('?category=email&category=reports&sort=name')).toEqual(['meeting-recap', 'weekly-report'])
  })

  it('filters by tag, with or without #', async () => {
    expect(await namesOf('?tag=recap')).toEqual(['meeting-recap'])
    expect(await namesOf('?tag=%23pivot')).toEqual(['pivot-summary'])
  })

  it('searches by word prefix over name, description and tags', async () => {
    expect(await namesOf('?q=rec')).toEqual(['meeting-recap'])
    expect(await namesOf('?q=PIVOT')).toEqual(['pivot-summary'])
    expect(await namesOf('?q=status%20weekly')).toEqual(['weekly-report'])
    expect(await namesOf('?q=weekly-rep')).toEqual(['weekly-report'])
    expect(await namesOf('?q=nothing-like-this')).toEqual([])
  })

  it('treats commas as OR between searches', async () => {
    expect(await namesOf('?q=' + encodeURIComponent('pivot, recap') + '&sort=name')).toEqual(['meeting-recap', 'pivot-summary'])
    expect(await namesOf('?q=' + encodeURIComponent('weekly-rep, nothing-like-this'))).toEqual(['weekly-report'])
    expect(await namesOf('?q=' + encodeURIComponent(' , '))).toEqual([])
  })

  it('treats search punctuation as text, not syntax', async () => {
    for (const q of ["'", '&|!', '%', '_', '100%', 'a:*', '\\']) {
      const { status } = await list('?q=' + encodeURIComponent(q))
      expect(status, q).toBe(200)
    }
    expect(await namesOf('?q=' + encodeURIComponent('%'))).toEqual([])
  })

  it('finds an exact name, for the add-in\'s "is this name free" check', async () => {
    expect(await namesOf('?name=pivot-summary')).toEqual(['pivot-summary'])
    expect(await namesOf('?name=pivot')).toEqual([])
  })

  it('pages with offset and limit, keeping the total', async () => {
    const a = await list('?sort=name&limit=2')
    const b = await list('?sort=name&limit=2&offset=2')
    const c = await list('?sort=name&limit=2&offset=10')
    expect(a.body.items.map((i: { name: string }) => i.name)).toEqual(['budget-variance', 'meeting-recap'])
    expect(b.body.items.map((i: { name: string }) => i.name)).toEqual(['pivot-summary', 'weekly-report'])
    expect([a.body.total, b.body.total, c.body.total, c.body.items.length]).toEqual([4, 4, 4, 0])
  })

  it('refuses bad parameters', async () => {
    for (const qs of ['?sort=random', '?sort=toString', '?sort=constructor', '?sort=__proto__', '?limit=0', '?limit=51', '?offset=-1', '?offset=1.5', '?app=Access']) {
      expect((await list(qs)).status, qs).toBe(400)
    }
  })
})

describe('GET /api/v1/skills/:id and its archive', () => {
  it('returns the detail', async () => {
    const res = await app.inject({ method: 'GET', url: `/api/v1/skills/${ids['weekly-report']}` })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ name: 'weekly-report', argumentHint: '', body: '1. Read the document.', files: [{ path: 'refs/a.md', size: 3 }], sha256: expect.stringMatching(/^[0-9a-f]{64}$/) })
  })

  it('serves the archive with its sha256 and counts the download', async () => {
    const id = ids['pivot-summary']!
    const before = (await app.inject({ method: 'GET', url: `/api/v1/skills/${id}` })).json()
    const res = await app.inject({ method: 'GET', url: `/api/v1/skills/${id}/archive` })
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toBe('application/zip')
    expect(res.headers['content-disposition']).toBe('attachment; filename="pivot-summary.zip"')
    expect(res.headers['x-skill-sha256']).toBe(before.sha256)
    expect(createHash('sha256').update(res.rawPayload).digest('hex')).toBe(before.sha256)
    const after = (await app.inject({ method: 'GET', url: `/api/v1/skills/${id}` })).json()
    expect(after.downloads).toBe(before.downloads + 1)
  })

  it('does not count a HEAD request as a download', async () => {
    const id = ids['weekly-report']!
    const before = (await app.inject({ method: 'GET', url: `/api/v1/skills/${id}` })).json().downloads
    const head = await app.inject({ method: 'HEAD', url: `/api/v1/skills/${id}/archive` })
    expect(head.statusCode).toBe(404)
    expect((await app.inject({ method: 'GET', url: `/api/v1/skills/${id}` })).json().downloads).toBe(before)
  })

  it('answers 404 for an unknown or malformed id', async () => {
    for (const url of ['/api/v1/skills/zzzzzzzzzz', '/api/v1/skills/zzzzzzzzzz/archive', '/api/v1/skills/BAD', "/api/v1/skills/'%3B--"]) {
      const res = await app.inject({ method: 'GET', url })
      expect([res.statusCode, res.json().error], url).toEqual([404, 'not_found'])
    }
  })
})

describe('categories and CORS', () => {
  it('lists the fixed categories', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/categories' })
    expect(res.json()).toContainEqual({ id: 'writing', en: 'Writing', he: 'כתיבה' })
  })

  it('allows only the pane origin and exposes X-Skill-Sha256', async () => {
    const ok = await app.inject({ method: 'GET', url: '/api/v1/categories', headers: { origin: 'http://appassets.local' } })
    expect(ok.headers['access-control-allow-origin']).toBe('http://appassets.local')
    expect(ok.headers['access-control-expose-headers']).toBe('X-Skill-Sha256')
    // A fixed origin is always sent, never the caller's: a browser on any other site sees a mismatch and blocks it.
    const other = await app.inject({ method: 'GET', url: '/api/v1/categories', headers: { origin: 'https://evil.example' } })
    expect(other.headers['access-control-allow-origin']).toBe('http://appassets.local')
    const preflight = await app.inject({ method: 'OPTIONS', url: '/api/v1/skills', headers: { origin: 'http://appassets.local', 'access-control-request-method': 'POST' } })
    expect(preflight.statusCode).toBe(204)
    expect(preflight.headers['access-control-allow-methods']).toBe('GET, POST')
  })
})

describe('prefixQuery', () => {
  it('keeps only letters and digits, as prefixes', () => {
    expect(prefixQuery("Week'ly & | rep:*")).toBe('week:* & ly:* & rep:*')
    expect(prefixQuery('דוח שבועי')).toBe('דוח:* & שבועי:*')
    expect(prefixQuery('!!!')).toBeNull()
    expect(prefixQuery('weekly report, recap')).toBe('(weekly:* & report:*) | (recap:*)')
    expect(prefixQuery('!!, recap,')).toBe('recap:*')
  })
})

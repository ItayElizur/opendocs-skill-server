import { writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadCategories, loadConfig } from '../src/config.js'

describe('loadConfig', () => {
  it('fills the defaults', () => {
    const c = loadConfig({ DATABASE_URL: 'postgres://x' })
    expect(c).toMatchObject({ port: 8080, corsOrigin: 'https://appassets.local', adminToken: null, maxUploadBytes: 10 * 1024 * 1024, uploadsPerHour: 20 })
    expect(c.categories.map((x) => x.id)).toContain('writing')
  })

  it('refuses a missing DATABASE_URL, a bad number and a short admin token', () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/)
    expect(() => loadConfig({ DATABASE_URL: 'x', PORT: 'abc' })).toThrow(/PORT/)
    expect(() => loadConfig({ DATABASE_URL: 'x', MAX_UPLOAD_MB: '-1' })).toThrow(/MAX_UPLOAD_MB/)
    expect(() => loadConfig({ DATABASE_URL: 'x', ADMIN_TOKEN: 'short' })).toThrow(/ADMIN_TOKEN/)
  })
})

describe('loadCategories', () => {
  const file = (body: string) => {
    const p = join(mkdtempSync(join(tmpdir(), 'cats-')), 'c.json')
    writeFileSync(p, body)
    return p
  }

  it('refuses an empty list, a bad id and a duplicate', () => {
    expect(() => loadCategories(file('[]'))).toThrow(/non-empty/)
    expect(() => loadCategories(file('[{"id":"Bad Id","en":"a","he":"b"}]'))).toThrow(/id/)
    expect(() => loadCategories(file('[{"id":"a","en":"a","he":"a"},{"id":"a","en":"b","he":"b"}]'))).toThrow(/twice/)
    expect(() => loadCategories(file('not json'))).toThrow(/could not be read/)
  })
})

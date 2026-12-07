import { afterAll, describe, expect, it } from 'vitest'
import { createPool, migrate } from '../src/db.js'
import { buildApp } from '../src/server.js'
import { TEST_DATABASE_URL, testConfig } from './helpers.js'

const pool = createPool(TEST_DATABASE_URL)
const app = buildApp({ config: testConfig(), pool })
afterAll(async () => {
  await app.close()
  await pool.end()
})

describe('healthz', () => {
  it('answers once the database does', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/healthz' })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ ok: true })
  })

  it('gives unknown routes the error shape', async () => {
    const res = await app.inject({ method: 'GET', url: '/nope' })
    expect(res.statusCode).toBe(404)
    expect(res.json()).toMatchObject({ error: 'not_found' })
  })
})

describe('migrate', () => {
  it('is a no-op the second time', async () => {
    expect(await migrate(pool)).toEqual([])
    const { rows } = await pool.query('select name from schema_migrations')
    expect(rows.map((r) => r.name)).toEqual(['001_init.sql'])
  })
})

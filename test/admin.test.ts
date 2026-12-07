import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { createPool } from '../src/db.js'
import { buildApp } from '../src/server.js'
import { loadConfig } from '../src/config.js'
import { TEST_DATABASE_URL, testConfig } from './helpers.js'
import { rawZip, skillMd } from './zip.js'

const TOKEN = 'a-long-admin-token-for-tests'
const pool = createPool(TEST_DATABASE_URL)
const app = buildApp({ config: testConfig({ adminToken: TOKEN, uploadsPerHour: 1000 }), pool })
const open = buildApp({ config: testConfig({ adminToken: null }), pool })
afterAll(async () => {
  await app.close()
  await open.close()
  await pool.end()
})
beforeEach(async () => {
  await pool.query('truncate skills')
})

async function publish(name: string): Promise<string> {
  const form = new FormData()
  form.append('apps', 'Word')
  form.append('categories', 'reports')
  form.append('archive', new Blob([new Uint8Array(rawZip([{ name: 'SKILL.md', data: skillMd(name) }]))]), 's.zip')
  const res = await app.inject({ method: 'POST', url: '/api/v1/skills', payload: form })
  expect(res.statusCode).toBe(201)
  return res.json().id
}
const del = (target: typeof app, id: string, auth?: string) =>
  target.inject({ method: 'DELETE', url: `/api/v1/skills/${id}`, headers: auth === undefined ? {} : { authorization: auth } })

describe('DELETE /api/v1/skills/:id', () => {
  it('deletes with the token and frees the name', async () => {
    const id = await publish('to-delete')
    expect((await del(app, id, `Bearer ${TOKEN}`)).statusCode).toBe(204)
    expect((await app.inject({ method: 'GET', url: `/api/v1/skills/${id}` })).statusCode).toBe(404)
    await publish('to-delete')
  })

  it('refuses a missing or wrong token, and keeps the skill', async () => {
    const id = await publish('kept')
    for (const auth of [undefined, '', TOKEN, `Bearer ${TOKEN}x`, 'Bearer short', `Basic ${TOKEN}`]) {
      const res = await del(app, id, auth)
      expect([res.statusCode, res.json().error], String(auth)).toEqual([401, 'unauthorized'])
    }
    expect((await app.inject({ method: 'GET', url: `/api/v1/skills/${id}` })).statusCode).toBe(200)
  })

  it('answers 404 for an unknown id', async () => {
    expect((await del(app, 'zzzzzzzzzz', `Bearer ${TOKEN}`)).statusCode).toBe(404)
  })

  it('does not exist without ADMIN_TOKEN', async () => {
    const id = await publish('no-admin')
    const res = await del(open, id, `Bearer ${TOKEN}`)
    expect([res.statusCode, res.json().error]).toEqual([404, 'not_found'])
  })
})

describe('TRUST_PROXY', () => {
  it('is off by default, and only true or false', () => {
    expect(loadConfig({ DATABASE_URL: 'x' }).trustProxy).toBe(false)
    expect(loadConfig({ DATABASE_URL: 'x', TRUST_PROXY: 'TRUE' }).trustProxy).toBe(true)
    expect(() => loadConfig({ DATABASE_URL: 'x', TRUST_PROXY: 'yes' })).toThrow(/TRUST_PROXY/)
  })

  it('rate-limits per forwarded client when on', async () => {
    const proxied = buildApp({ config: testConfig({ uploadsPerHour: 1, trustProxy: true }), pool })
    const post = (ip: string, name: string) => {
      const form = new FormData()
      form.append('apps', 'Word')
      form.append('categories', 'reports')
      form.append('archive', new Blob([new Uint8Array(rawZip([{ name: 'SKILL.md', data: skillMd(name) }]))]), 's.zip')
      return proxied.inject({ method: 'POST', url: '/api/v1/skills', payload: form, headers: { 'x-forwarded-for': ip } })
    }
    const codes = [(await post('10.0.0.1', 'p-a')).statusCode, (await post('10.0.0.2', 'p-b')).statusCode, (await post('10.0.0.1', 'p-c')).statusCode]
    await proxied.close()
    expect(codes).toEqual([201, 201, 429])
  })
})

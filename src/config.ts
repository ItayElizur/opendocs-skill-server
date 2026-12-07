import { readFileSync } from 'node:fs'

export interface Category {
  id: string
  en: string
  he: string
}

export interface Config {
  databaseUrl: string
  port: number
  corsOrigin: string
  /** null: the admin routes do not exist. */
  adminToken: string | null
  categories: Category[]
  maxUploadBytes: number
  uploadsPerHour: number
  /** Behind a reverse proxy: take the client's IP from X-Forwarded-For, so the upload rate limit is per user. */
  trustProxy: boolean
}

type Env = Record<string, string | undefined>

/** Reads the server's settings from the environment. Throws on a missing or bad value so the server never starts half-configured. */
export function loadConfig(env: Env = process.env): Config {
  const databaseUrl = env.DATABASE_URL
  if (!databaseUrl) throw new Error('DATABASE_URL is required')
  const adminToken = env.ADMIN_TOKEN || null
  if (adminToken !== null && adminToken.length < 16) throw new Error('ADMIN_TOKEN must be at least 16 characters')
  return {
    databaseUrl,
    port: positiveInt(env, 'PORT', 8080),
    corsOrigin: env.CORS_ORIGIN || 'https://appassets.local',
    adminToken,
    categories: loadCategories(env.CATEGORIES_FILE || './categories.json'),
    maxUploadBytes: positiveInt(env, 'MAX_UPLOAD_MB', 10) * 1024 * 1024,
    uploadsPerHour: positiveInt(env, 'UPLOADS_PER_HOUR', 20),
    trustProxy: flag(env, 'TRUST_PROXY'),
  }
}

function flag(env: Env, key: string): boolean {
  const raw = (env[key] ?? '').toLowerCase()
  if (raw === '' || raw === 'false') return false
  if (raw === 'true') return true
  throw new Error(`${key} must be true or false, got '${env[key]}'`)
}

function positiveInt(env: Env, key: string, fallback: number): number {
  const raw = env[key]
  if (raw === undefined || raw === '') return fallback
  const n = Number(raw)
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${key} must be a positive whole number, got '${raw}'`)
  return n
}

export function loadCategories(path: string): Category[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'))
  } catch (e) {
    throw new Error(`CATEGORIES_FILE ${path} could not be read: ${(e as Error).message}`)
  }
  if (!Array.isArray(parsed) || parsed.length === 0) throw new Error(`CATEGORIES_FILE ${path} must be a non-empty array`)
  const seen = new Set<string>()
  for (const c of parsed) {
    const ok = c && typeof c.id === 'string' && /^[a-z0-9-]{1,32}$/.test(c.id) && typeof c.en === 'string' && typeof c.he === 'string'
    if (!ok) throw new Error(`CATEGORIES_FILE ${path}: each entry needs an id (a-z, 0-9, -), en and he`)
    if (seen.has(c.id)) throw new Error(`CATEGORIES_FILE ${path}: '${c.id}' appears twice`)
    seen.add(c.id)
  }
  return parsed.map(({ id, en, he }: Category) => ({ id, en, he }))
}

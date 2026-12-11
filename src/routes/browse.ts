import type { FastifyInstance } from 'fastify'
import type pg from 'pg'
import type { Config } from '../config.js'
import { HttpError } from '../errors.js'
import { APPS } from '../skill/validate.js'

const SORTS = { downloads: 'downloads desc, created_at desc', newest: 'created_at desc', name: 'name asc' } as const
const MAX_LIMIT = 50
const MAX_OFFSET = 10_000
const ID = /^[0-9a-z]{10}$/
const LIST_COLUMNS = 'id, name, description, apps, categories, tags, downloads, created_at, uploader'

interface Row {
  id: string
  name: string
  description: string
  apps: string[]
  categories: string[]
  tags: string[]
  downloads: number
  created_at: Date
  uploader: string | null
}

const item = (r: Row) => ({
  id: r.id,
  name: r.name,
  description: r.description,
  apps: r.apps,
  categories: r.categories,
  tags: r.tags,
  downloads: r.downloads,
  createdAt: r.created_at.toISOString(),
  uploader: r.uploader,
})

// A query key given once arrives as a string, given twice as an array.
const many = (v: unknown): string[] => (v === undefined ? [] : (Array.isArray(v) ? v : [v]).map(String).filter(Boolean))
const one = (v: unknown): string | undefined => (Array.isArray(v) ? String(v[0]) : v === undefined ? undefined : String(v))

function int(v: unknown, key: string, fallback: number, min: number, max: number): number {
  const raw = one(v)
  if (raw === undefined || raw === '') return fallback
  const n = Number(raw)
  if (!Number.isInteger(n) || n < min || n > max) throw new HttpError(400, 'bad_request', `${key} must be a whole number from ${min} to ${max}.`)
  return n
}

/**
 * The search text as a prefix tsquery: each word must start a word of the name, description or tags, so typing "rec"
 * already finds "recap". Commas separate alternatives: "weekly report, recap" finds skills matching either side.
 * Only letters and digits reach the tsquery, so its syntax can't be injected.
 */
export function prefixQuery(q: string): string | null {
  const groups = searchGroups(q)
    .map((g) => g.match(/[\p{L}\p{N}]+/gu)?.slice(0, 8).map((w) => `${w}:*`).join(' & '))
    .filter((g): g is string => !!g)
  if (!groups.length) return null
  return groups.length === 1 ? groups[0]! : groups.map((g) => `(${g})`).join(' | ')
}

/** The comma-separated parts of a search, lower case, at most 8. */
export function searchGroups(q: string): string[] {
  return q.toLowerCase().split(',').map((g) => g.trim()).filter(Boolean).slice(0, 8)
}

export async function browseRoutes(app: FastifyInstance, { config, pool }: { config: Config; pool: pg.Pool }): Promise<void> {
  app.get('/api/v1/skills', async (req) => {
    const query = req.query as Record<string, unknown>
    const sort = one(query.sort) ?? 'downloads'
    // hasOwn, not `in`: `in` also finds inherited names such as toString, which would put a function into ORDER BY.
    if (!Object.hasOwn(SORTS, sort)) throw new HttpError(400, 'bad_request', `sort must be one of ${Object.keys(SORTS).join(', ')}.`)
    const limit = int(query.limit, 'limit', 20, 1, MAX_LIMIT)
    const offset = int(query.offset, 'offset', 0, 0, MAX_OFFSET)

    const where: string[] = []
    const args: unknown[] = []
    const arg = (v: unknown) => `$${args.push(v)}`

    const q = one(query.q)?.trim()
    if (q) {
      const ts = prefixQuery(q)
      const prefixes = searchGroups(q).map((g) => g.replace(/[\\%_]/g, (c) => '\\' + c) + '%')
      where.push(`(name like any(${arg(prefixes)}::text[])${ts ? ` or skill_search_doc(name, description, tags) @@ to_tsquery('simple', ${arg(ts)})` : ''})`)
    }
    const name = one(query.name)
    if (name) where.push(`name = ${arg(name)}`)
    const apps = many(query.app)
    const unknown = apps.find((a) => !(APPS as readonly string[]).includes(a))
    if (unknown) throw new HttpError(400, 'bad_request', `Unknown app '${unknown}'.`)
    if (apps.length) where.push(`apps && ${arg(apps)}::text[]`)
    const categories = many(query.category)
    if (categories.length) where.push(`categories && ${arg(categories)}::text[]`)
    const tags = many(query.tag).map((t) => t.toLowerCase().replace(/^#/, ''))
    if (tags.length) where.push(`tags && ${arg(tags)}::text[]`)

    const filter = where.length ? 'where ' + where.join(' and ') : ''
    const [count, page] = await Promise.all([
      pool.query<{ n: number }>(`select count(*)::int as n from skills ${filter}`, args),
      pool.query<Row>(
        `select ${LIST_COLUMNS} from skills ${filter} order by ${SORTS[sort as keyof typeof SORTS]}, id limit $${args.length + 1} offset $${args.length + 2}`,
        [...args, limit, offset],
      ),
    ])
    return { total: count.rows[0]!.n, items: page.rows.map(item) }
  })

  app.get('/api/v1/skills/:id', async (req) => {
    const { id } = req.params as { id: string }
    if (!ID.test(id)) throw notFound()
    const { rows } = await pool.query<Row & { body: string; argument_hint: string | null; files: unknown; sha256: string }>(
      `select ${LIST_COLUMNS}, body, argument_hint, files, sha256 from skills where id = $1`,
      [id],
    )
    const r = rows[0]
    if (!r) throw notFound()
    return { ...item(r), argumentHint: r.argument_hint ?? '', body: r.body, files: r.files, sha256: r.sha256 }
  })

  // No automatic HEAD route: it would run this handler and count a download for a link checker's HEAD.
  app.get('/api/v1/skills/:id/archive', { exposeHeadRoute: false }, async (req, reply) => {
    const { id } = req.params as { id: string }
    if (!ID.test(id)) throw notFound()
    const { rows } = await pool.query<{ name: string; archive: Buffer; sha256: string }>(
      'update skills set downloads = downloads + 1 where id = $1 returning name, archive, sha256',
      [id],
    )
    const r = rows[0]
    if (!r) throw notFound()
    return reply
      .header('content-type', 'application/zip')
      .header('content-disposition', `attachment; filename="${r.name}.zip"`)
      .header('x-skill-sha256', r.sha256)
      .header('etag', `"${r.sha256}"`)
      // Nothing behind an id ever changes: a published skill is fixed.
      .header('cache-control', 'public, max-age=31536000, immutable')
      .send(r.archive)
  })

  app.get('/api/v1/categories', async () => config.categories)
}

const notFound = () => new HttpError(404, 'not_found', 'No skill with that id.')

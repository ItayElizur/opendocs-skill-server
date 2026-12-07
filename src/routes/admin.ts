import { createHash, timingSafeEqual } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import type pg from 'pg'
import { HttpError } from '../errors.js'

const digest = (s: string) => createHash('sha256').update(s).digest()

/** Registered only when ADMIN_TOKEN is set; without it these routes are a plain 404. */
export async function adminRoutes(app: FastifyInstance, { adminToken, pool }: { adminToken: string; pool: pg.Pool }): Promise<void> {
  const want = digest(adminToken)

  app.addHook('onRequest', async (req) => {
    const header = req.headers.authorization ?? ''
    const given = header.startsWith('Bearer ') ? header.slice(7) : ''
    // Hashing first gives equal lengths, which timingSafeEqual needs, without leaking the token's length.
    if (!given || !timingSafeEqual(digest(given), want)) throw new HttpError(401, 'unauthorized', 'This needs the admin token: Authorization: Bearer <ADMIN_TOKEN>.')
  })

  // Deleting frees the name: a fixed skill is uploaded again as a new one.
  app.delete('/api/v1/skills/:id', async (req, reply) => {
    const { id } = req.params as { id: string }
    const { rows } = await pool.query<{ name: string }>('delete from skills where id = $1 returning name', [id])
    if (!rows[0]) throw new HttpError(404, 'not_found', 'No skill with that id.')
    req.log.info({ id, name: rows[0].name }, 'skill deleted')
    return reply.status(204).send()
  })
}

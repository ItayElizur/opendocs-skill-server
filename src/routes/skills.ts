import { createHash } from 'node:crypto'
import multipart from '@fastify/multipart'
import rateLimit from '@fastify/rate-limit'
import type { FastifyInstance } from 'fastify'
import type pg from 'pg'
import type { Config } from '../config.js'
import { newId } from '../ids.js'
import { HttpError } from '../errors.js'
import { readSkillArchive } from '../skill/archive.js'
import { parseSkillMd } from '../skill/frontmatter.js'
import { checkFields } from '../skill/validate.js'

const FIELDS = ['apps', 'categories', 'tags', 'uploader'] as const
const UNIQUE_VIOLATION = '23505'

export async function skillRoutes(app: FastifyInstance, { config, pool }: { config: Config; pool: pg.Pool }): Promise<void> {
  await app.register(multipart, {
    limits: { files: 1, fileSize: config.maxUploadBytes, fields: FIELDS.length + 2, fieldSize: 4096, parts: FIELDS.length + 3 },
  })
  // Only the upload route uses it (config.rateLimit below); reads are not limited.
  await app.register(rateLimit, {
    global: false,
    errorResponseBuilder: (_req, ctx) => new HttpError(429, 'rate_limited', `Too many uploads; try again in ${ctx.after}.`),
  })

  app.post('/api/v1/skills', { config: { rateLimit: { max: config.uploadsPerHour, timeWindow: '1 hour' } } }, async (req, reply) => {
    if (!req.isMultipart()) throw new HttpError(400, 'bad_request', 'Send the skill as multipart/form-data.')
    const raw: Record<string, string | undefined> = {}
    let zip: Buffer | null = null
    for await (const part of req.parts()) {
      if (part.type === 'file') {
        if (part.fieldname !== 'archive') throw new HttpError(400, 'bad_request', `Unexpected file field '${part.fieldname}'.`)
        zip = await part.toBuffer()
      } else if ((FIELDS as readonly string[]).includes(part.fieldname)) {
        raw[part.fieldname] = String(part.value)
      }
    }
    if (!zip) throw new HttpError(400, 'missing_archive', "The upload has no 'archive' zip.")

    const fields = checkFields(raw, config.categories)
    const archive = await readSkillArchive(zip, config.maxUploadBytes)
    const parsed = parseSkillMd(archive.skillMd, archive.folder ?? '')
    if (!parsed.ok) {
      const message = archive.folder === null && parsed.error.startsWith("the name ''") ? 'SKILL.md needs a name: line.' : `SKILL.md: ${parsed.error}.`
      throw new HttpError(400, 'bad_skill_md', message)
    }
    const s = parsed.skill
    const sha256 = createHash('sha256').update(archive.zip).digest('hex')

    // An id collision (50 random bits) is retried once; a name collision is the user's to fix.
    for (let attempt = 0; ; attempt++) {
      const id = newId()
      try {
        await pool.query(
          `insert into skills (id, name, description, argument_hint, apps, categories, tags, body, files, archive, sha256, uploader)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [id, s.name, s.description, s.argumentHint || null, fields.apps, fields.categories, fields.tags, s.body,
            JSON.stringify(archive.files), archive.zip, sha256, fields.uploader],
        )
        return reply.status(201).send({ id, name: s.name })
      } catch (e) {
        const err = e as { code?: string; constraint?: string }
        if (err.code !== UNIQUE_VIOLATION) throw e
        if (err.constraint === 'skills_name_key') {
          throw new HttpError(409, 'name_taken', `A skill called ${s.name} is already on the server. Names are unique: change name: in SKILL.md.`)
        }
        if (attempt > 0) throw e
      }
    }
  })
}

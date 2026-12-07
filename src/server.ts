import cors from '@fastify/cors'
import Fastify, { type FastifyInstance } from 'fastify'
import type pg from 'pg'
import type { Config } from './config.js'
import { HttpError } from './errors.js'
import { adminRoutes } from './routes/admin.js'
import { browseRoutes } from './routes/browse.js'
import { skillRoutes } from './routes/skills.js'

export interface AppDeps {
  config: Config
  pool: pg.Pool
}

export function buildApp({ config, pool }: AppDeps): FastifyInstance {
  const app = Fastify({ logger: process.env.NODE_ENV !== 'test', bodyLimit: config.maxUploadBytes, trustProxy: config.trustProxy })

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) return reply.status(err.status).send({ error: err.code, message: err.message })
    const { statusCode: status, message } = err as { statusCode?: number; message?: string }
    if (status === 413) return reply.status(413).send({ error: 'too_large', message: `The upload is larger than ${config.maxUploadBytes / 1024 / 1024} MB.` })
    if (status && status >= 400 && status < 500) return reply.status(status).send({ error: 'bad_request', message: message ?? 'Bad request.' })
    req.log.error(err)
    return reply.status(500).send({ error: 'internal', message: 'Something went wrong on the server.' })
  })
  app.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: 'not_found', message: 'No such route.' }))

  // Only the add-in's pane may call from a browser. It must be able to read X-Skill-Sha256 to check a download before
  // handing it to the host.
  app.register(cors, { origin: config.corsOrigin, methods: ['GET', 'POST'], exposedHeaders: ['X-Skill-Sha256'] })

  app.get('/api/v1/healthz', async () => {
    await pool.query('select 1')
    return { ok: true }
  })
  app.register(skillRoutes, { config, pool })
  app.register(browseRoutes, { config, pool })
  if (config.adminToken) app.register(adminRoutes, { adminToken: config.adminToken, pool })

  return app
}

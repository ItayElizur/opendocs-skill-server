import Fastify, { type FastifyInstance } from 'fastify'
import type pg from 'pg'
import type { Config } from './config.js'

/** A refusal the client caused or should see: becomes `{ error: code, message }` with this status. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

export interface AppDeps {
  config: Config
  pool: pg.Pool
}

export function buildApp({ config, pool }: AppDeps): FastifyInstance {
  const app = Fastify({ logger: process.env.NODE_ENV !== 'test', bodyLimit: config.maxUploadBytes })

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) return reply.status(err.status).send({ error: err.code, message: err.message })
    const { statusCode: status, message } = err as { statusCode?: number; message?: string }
    if (status && status >= 400 && status < 500) return reply.status(status).send({ error: 'bad_request', message: message ?? 'Bad request.' })
    req.log.error(err)
    return reply.status(500).send({ error: 'internal', message: 'Something went wrong on the server.' })
  })
  app.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: 'not_found', message: 'No such route.' }))

  app.get('/api/v1/healthz', async () => {
    await pool.query('select 1')
    return { ok: true }
  })

  return app
}

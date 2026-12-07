import { loadConfig } from './config.js'
import { createPool, migrate } from './db.js'
import { buildApp } from './server.js'

const config = loadConfig()
const pool = createPool(config.databaseUrl)
const applied = await migrate(pool)
const app = buildApp({ config, pool })
if (applied.length) app.log.info({ applied }, 'migrations applied')

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    await app.close()
    await pool.end()
    process.exit(0)
  })
}

await app.listen({ port: config.port, host: '0.0.0.0' })

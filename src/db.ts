import { readdir, readFile } from 'node:fs/promises'
import pg from 'pg'

const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url)
// Any fixed number: it makes two servers starting at once take turns migrating instead of racing.
const MIGRATION_LOCK = 4_271_985

export function createPool(databaseUrl: string): pg.Pool {
  return new pg.Pool({ connectionString: databaseUrl, max: 10 })
}

/** Runs every migrations/*.sql not yet recorded in schema_migrations, in name order, each in its own transaction. */
export async function migrate(pool: pg.Pool): Promise<string[]> {
  const client = await pool.connect()
  const applied: string[] = []
  try {
    await client.query('select pg_advisory_lock($1)', [MIGRATION_LOCK])
    await client.query('create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())')
    const done = new Set((await client.query<{ name: string }>('select name from schema_migrations')).rows.map((r) => r.name))
    const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort()
    for (const file of files) {
      if (done.has(file)) continue
      const sql = await readFile(new URL(file, MIGRATIONS_DIR), 'utf8')
      await client.query('begin')
      try {
        await client.query(sql)
        await client.query('insert into schema_migrations (name) values ($1)', [file])
        await client.query('commit')
      } catch (e) {
        await client.query('rollback')
        throw new Error(`migration ${file} failed: ${(e as Error).message}`)
      }
      applied.push(file)
    }
  } finally {
    await client.query('select pg_advisory_unlock($1)', [MIGRATION_LOCK]).catch(() => {})
    client.release()
  }
  return applied
}

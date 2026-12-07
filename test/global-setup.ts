import { createPool, migrate } from '../src/db.js'
import { TEST_DATABASE_URL } from './helpers.js'

// Every run starts from an empty database: drop everything, then apply the migrations the way the server does.
export default async function setup(): Promise<void> {
  const pool = createPool(TEST_DATABASE_URL)
  try {
    await pool.query('drop schema public cascade; create schema public')
    await migrate(pool)
  } finally {
    await pool.end()
  }
}

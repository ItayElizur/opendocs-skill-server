import { loadConfig, type Config } from '../src/config.js'

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:55433/skills_test'

export function testConfig(overrides: Partial<Config> = {}): Config {
  return { ...loadConfig({ DATABASE_URL: TEST_DATABASE_URL }), ...overrides }
}

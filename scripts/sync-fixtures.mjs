// Replaces test/fixtures/frontmatter with OpenDocs' copy (OfficeAi.Shared.Tests/Fixtures/skill-frontmatter), which is
// the real one: the add-in's parser decides what a valid SKILL.md is, and this server's parser must agree.
// Usage: npm run sync-fixtures [-- <OpenDocs branch, tag or commit>]   (default: main)
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ref = process.argv[2] ?? 'main'
const SOURCE = 'OfficeAi.Shared.Tests/Fixtures/skill-frontmatter'
const TARGET = 'test/fixtures/frontmatter'

const res = await fetch(`https://codeload.github.com/ItayElizur/opendocs/tar.gz/${ref}`)
if (!res.ok) throw new Error(`Could not download OpenDocs at '${ref}': HTTP ${res.status}`)
const dir = mkdtempSync(join(tmpdir(), 'opendocs-'))
try {
  // The archive goes in on stdin and paths stay relative, so no Windows drive letter reaches tar.
  execFileSync('tar', ['-xz', '--strip-components=1'], { cwd: dir, input: Buffer.from(await res.arrayBuffer()) })
  rmSync(TARGET, { recursive: true, force: true })
  cpSync(join(dir, SOURCE), TARGET, { recursive: true })
} finally {
  rmSync(dir, { recursive: true, force: true })
}
console.log(`${TARGET} now matches OpenDocs ${ref}. Run npm test.`)

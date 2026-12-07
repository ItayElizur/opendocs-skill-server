import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parseSkillMd } from '../src/skill/frontmatter.js'

// The same folder OpenDocs runs through SkillCatalog.Parse (OfficeAi.Shared.Tests/Fixtures/skill-frontmatter).
const DIR = new URL('./fixtures/frontmatter/', import.meta.url)
type Expected = { dir?: string; error?: string; name?: string; description?: string; argumentHint?: string; modelInvocable?: boolean; userInvocable?: boolean; body?: string }
const expected: Record<string, Expected> = JSON.parse(readFileSync(new URL('expected.json', DIR), 'utf8'))

describe('frontmatter fixtures shared with OpenDocs', () => {
  it('has an expectation for every fixture', () => {
    const files = readdirSync(DIR).filter((f) => f.endsWith('.md') && f !== 'README.md').sort()
    expect(Object.keys(expected).sort()).toEqual(files)
  })

  for (const [file, want] of Object.entries(expected)) {
    it(file, () => {
      const result = parseSkillMd(readFileSync(new URL(file, DIR), 'utf8'), want.dir ?? file.replace(/\.md$/, ''))
      if (want.error !== undefined) {
        expect(result).toEqual({ ok: false, error: want.error })
        return
      }
      const { dir: _dir, ...fields } = want
      expect(result).toEqual({ ok: true, skill: fields })
    })
  }
})

// A line-for-line port of OpenDocs' SkillCatalog.Parse / ReadFrontmatter (OfficeAi.Shared/SkillCatalog.cs), so a skill
// this server accepts is one the add-in loads. test/fixtures/frontmatter is shared with OpenDocs' tests: change the
// rules there first.

export interface ParsedSkill {
  name: string
  description: string
  argumentHint: string
  body: string
  modelInvocable: boolean
  userInvocable: boolean
}

export type ParseResult = { ok: true; skill: ParsedSkill } | { ok: false; error: string }

const NAME_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/
export const MAX_NAME = 64
export const MAX_DESCRIPTION = 1024

/** Parses SKILL.md text. `folderName` is the name used when the frontmatter has none, as the add-in does. */
export function parseSkillMd(text: string, folderName: string): ParseResult {
  const lines = text.replace(/^﻿+/, '').replace(/\r\n/g, '\n').split('\n')
  const meta = new Map<string, string>()
  let bodyStart = 0
  if (lines.length > 0 && lines[0]!.trim() === '---') {
    const end = lines.findIndex((l, i) => i >= 1 && l.trim() === '---')
    if (end < 0) return { ok: false, error: 'the frontmatter has no closing ---' }
    readFrontmatter(lines, 1, end, meta)
    bodyStart = end + 1
  }

  let name = meta.get('name') ?? ''
  if (name === '') name = folderName
  if (name.length > MAX_NAME || !NAME_PATTERN.test(name)) {
    return { ok: false, error: `the name '${name}' must be lowercase letters, digits and hyphens (at most ${MAX_NAME})` }
  }
  const description = meta.get('description') ?? ''
  if (description === '') return { ok: false, error: 'the frontmatter has no description' }
  if (description.length > MAX_DESCRIPTION) return { ok: false, error: `the description is longer than ${MAX_DESCRIPTION} characters` }

  return {
    ok: true,
    skill: {
      name,
      description,
      argumentHint: meta.get('argument-hint') ?? '',
      body: lines.slice(bodyStart).join('\n').trim(),
      modelInvocable: !isTrue(meta, 'disable-model-invocation'),
      userInvocable: !meta.has('user-invocable') || isTrue(meta, 'user-invocable'),
    },
  }
}

// Flat "key: value" lines. A value of "", ">", "|" (or their "-" forms) takes the indented lines below it, folded
// with spaces (">") or kept as lines ("|"). Nested maps and lists are skipped, as in the add-in.
function readFrontmatter(lines: string[], from: number, to: number, meta: Map<string, string>): void {
  const startsWithSpace = (s: string) => s.length > 0 && /\s/.test(s[0]!)
  for (let i = from; i < to; i++) {
    const line = lines[i]!
    if (line.length === 0 || startsWithSpace(line) || line.trimStart().startsWith('#')) continue
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    const key = line.slice(0, colon).trim()
    let value = line.slice(colon + 1).trim()
    if (value === '' || value === '>' || value === '|' || value === '>-' || value === '|-') {
      const block: string[] = []
      while (i + 1 < to && (lines[i + 1]!.length === 0 || startsWithSpace(lines[i + 1]!))) block.push(lines[++i]!.trim())
      value = block.join(value.startsWith('|') ? '\n' : ' ').trim()
    } else if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value[value.length - 1] === value[0]) {
      value = value.slice(1, -1)
    }
    meta.set(key, value)
  }
}

function isTrue(meta: Map<string, string>, key: string): boolean {
  return meta.get(key)?.toLowerCase() === 'true'
}

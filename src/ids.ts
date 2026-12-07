import { randomBytes } from 'node:crypto'

// Crockford-style base32 in lowercase: no i, l, o or u, so an id read aloud or retyped is hard to get wrong.
const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz'

/** A new skill id: 10 characters, 50 random bits. */
export function newId(): string {
  const bytes = randomBytes(10)
  let id = ''
  for (const b of bytes) id += ALPHABET[b & 31]
  return id
}

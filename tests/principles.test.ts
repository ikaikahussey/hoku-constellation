import { describe, expect, it } from 'vitest'
import { PRINCIPLES } from '@/lib/principles'

describe('data principles', () => {
  it('have unique, URL-safe anchors and complete text', () => {
    expect(PRINCIPLES.length).toBeGreaterThan(0)
    expect(new Set(PRINCIPLES.map(p => p.id)).size).toBe(PRINCIPLES.length)
    for (const p of PRINCIPLES) {
      expect(p.id).toMatch(/^[a-z][a-z0-9-]*$/)
      expect(p.title.trim(), p.id).not.toBe('')
      expect(p.body.trim(), p.id).toMatch(/\.$/)
    }
  })
})

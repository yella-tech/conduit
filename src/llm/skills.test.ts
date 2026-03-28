import { describe, it, expect } from 'vitest'
import { loadSkills } from './skills.js'
import { mkdtempSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

describe('loadSkills', () => {
  it('loads markdown files from a directory', () => {
    const dir = mkdtempSync(join(tmpdir(), 'skills-'))
    writeFileSync(join(dir, 'support.md'), '# Support\nAlways check tier first.')
    writeFileSync(join(dir, 'escalation.md'), '# Escalation\nEscalate P1 immediately.')
    writeFileSync(join(dir, 'readme.txt'), 'Not a skill')

    const skills = loadSkills([dir])
    expect(skills).toHaveLength(2)
    expect(skills).toContain('# Support\nAlways check tier first.')
    expect(skills).toContain('# Escalation\nEscalate P1 immediately.')
  })

  it('treats plain strings as inline skills', () => {
    const skills = loadSkills(['Always be concise.', 'Check customer tier.'])
    expect(skills).toEqual(['Always be concise.', 'Check customer tier.'])
  })

  it('mixes directories and inline strings', () => {
    const dir = mkdtempSync(join(tmpdir(), 'skills-'))
    writeFileSync(join(dir, 'policy.md'), '# Policy\nBe nice.')

    const skills = loadSkills([dir, 'Extra instruction.'])
    expect(skills).toHaveLength(2)
    expect(skills).toContain('# Policy\nBe nice.')
    expect(skills).toContain('Extra instruction.')
  })

  it('returns empty array for no inputs', () => {
    expect(loadSkills([])).toEqual([])
    expect(loadSkills(undefined)).toEqual([])
  })

  it('loads a single markdown file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'skills-'))
    const file = join(dir, 'single.md')
    writeFileSync(file, '# Single skill')

    const skills = loadSkills([file])
    expect(skills).toEqual(['# Single skill'])
  })

  it('ignores non-existent paths and treats as inline text', () => {
    const skills = loadSkills(['/nonexistent/path/to/nowhere'])
    expect(skills).toEqual(['/nonexistent/path/to/nowhere'])
  })

  it('sorts markdown files alphabetically within a directory', () => {
    const dir = mkdtempSync(join(tmpdir(), 'skills-'))
    writeFileSync(join(dir, 'c.md'), 'C')
    writeFileSync(join(dir, 'a.md'), 'A')
    writeFileSync(join(dir, 'b.md'), 'B')

    const skills = loadSkills([dir])
    expect(skills).toEqual(['A', 'B', 'C'])
  })

  it('handles empty directory', () => {
    const dir = mkdtempSync(join(tmpdir(), 'skills-'))
    const skills = loadSkills([dir])
    expect(skills).toEqual([])
  })
})

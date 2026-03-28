import { readdirSync, readFileSync, statSync } from 'fs'
import { join } from 'path'

/**
 * Load skill texts from file paths, directories, or inline strings.
 *
 * Directories are scanned for `.md` files (sorted alphabetically).
 * Non-path strings are treated as inline skill text.
 *
 * @param inputs - Array of file paths, directory paths, or inline skill strings.
 * @returns Array of skill text contents.
 */
export function loadSkills(inputs?: string[]): string[] {
  if (!inputs || inputs.length === 0) return []

  const skills: string[] = []

  for (const input of inputs) {
    try {
      const stat = statSync(input)
      if (stat.isDirectory()) {
        const files = readdirSync(input)
          .filter((f) => f.endsWith('.md'))
          .sort()
        for (const file of files) {
          skills.push(readFileSync(join(input, file), 'utf-8'))
        }
      } else if (stat.isFile()) {
        skills.push(readFileSync(input, 'utf-8'))
      }
    } catch {
      // Not a path, treat as inline skill text
      skills.push(input)
    }
  }

  return skills
}

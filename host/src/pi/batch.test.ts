import { describe, expect, it } from 'vitest'
import { covers, granted, grantKey, sitesOf, subjectOf, titleOf } from './batch.ts'

const script = [
  '// @options: {"timeout_ms": 60000}',
  "const a = await tools.bash({ command: 'git status --short' })",
  'const b = await tools.bash({ command: "npm test -- \\"unit\\"", timeout: 60 })',
  `for (const file of files) await tools.bash({ command: \`wc -l \${file}\` })`,
  "await tools.edit({ path: 'src/a.ts', edits: [] })",
  'await tools.bash({ command })',
  'await tools.bash({ command: "wc -l \\"" + path + "\\"" })',
  "await tools.read({ path: 'README.md' })",
].join('\n')

describe('sitesOf', () => {
  it('reads the commands and edits a script spells out, and counts the ones it builds', () => {
    const { sites, unknown } = sitesOf(script)
    expect(sites.map((site) => site.label)).toEqual(['git status --short', 'npm test -- "unit"', 'wc -l …', 'src/a.ts'])
    expect(sites.map((site) => site.literal)).toEqual(['git status --short', 'npm test -- "unit"', null, 'src/a.ts'])
    expect(unknown).toBe(2)
  })
})

describe('covers', () => {
  const [status, , count, edit] = sitesOf(script).sites
  it('matches a literal exactly and a template by its fixed parts', () => {
    expect(status && covers(status, 'bash', { command: 'git status --short' })).toBe(true)
    expect(status && covers(status, 'bash', { command: 'git status --short; rm -rf /' })).toBe(false)
    expect(count && covers(count, 'bash', { command: 'wc -l src/x.ts' })).toBe(true)
    expect(count && covers(count, 'bash', { command: 'rm -rf /' })).toBe(false)
    expect(count && covers(count, 'bash', { command: 'wc -l a.ts; rm -rf /' })).toBe(false)
    expect(count && covers(count, 'bash', { command: 'wc -l $(rm -rf /)' })).toBe(false)
    expect(edit && covers(edit, 'edit', { path: 'src/a.ts' })).toBe(true)
    expect(edit && covers(edit, 'bash', { command: 'src/a.ts' })).toBe(false)
  })
})

describe('grants', () => {
  it('lets a thread grant of a template allow the calls it matches', () => {
    const count = sitesOf(`await tools.bash({ command: \`wc -l \${f}\` })`).sites[0]
    const keys = new Set(count === undefined ? [] : [grantKey(count, '/repo')])
    expect(granted(keys, 'bash', { command: 'wc -l a.ts' }, '/repo')).toBe(true)
    expect(granted(keys, 'bash', { command: 'ls' }, '/repo')).toBe(false)
    expect(granted(new Set(['file:/repo/src/a.ts']), 'edit', { path: 'src/a.ts' }, '/repo')).toBe(true)
    expect(granted(new Set(), 'read', { path: 'x' }, '/repo')).toBe(true)
  })
})

describe('subjectOf and titleOf', () => {
  it('shows paths inside the folder relative and names the work', () => {
    expect(subjectOf('write', { path: '/repo/src/b.ts' }, '/repo')).toEqual({
      key: 'file:/repo/src/b.ts',
      label: 'src/b.ts',
      kind: 'file',
    })
    expect(subjectOf('grep', { pattern: 'x' }, '/repo')).toBeNull()
    expect(titleOf(['command', 'command', 'file'])).toBe('Run 2 commands, edit 1 file')
  })
})

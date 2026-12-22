import { assert, it } from '@effect/vitest'
import { nameOfSource, resourceName, statusOf, withResource } from './installed.ts'

it('turning a resource off adds a -path filter and keeps the other entries as they were', () => {
  const packages = ['npm:pi-mcp-adapter', { source: 'git:github.com/a/b', skills: ['+skills/x'] }]
  const changed = withResource(packages, 'npm:pi-mcp-adapter', 'extensions', 'index.ts', false)
  assert.deepStrictEqual(changed, [
    { source: 'npm:pi-mcp-adapter', extensions: ['-index.ts'] },
    { source: 'git:github.com/a/b', skills: ['+skills/x'] },
  ])
})

it('turning a resource back on replaces its earlier filter instead of stacking another', () => {
  const packages = [{ source: 'git:github.com/a/b', skills: ['-skills/x', '+skills/y', '!skills/z'] }]
  assert.deepStrictEqual(withResource(packages, 'git:github.com/a/b', 'skills', 'skills/x', true), [
    { source: 'git:github.com/a/b', skills: ['+skills/y', '!skills/z', '+skills/x'] },
  ])
  assert.deepStrictEqual(withResource(packages, 'git:github.com/a/b', 'skills', 'skills/z', true), [
    { source: 'git:github.com/a/b', skills: ['-skills/x', '+skills/y', '+skills/z'] },
  ])
})

it('a source that is not in the list changes nothing', () => {
  assert.isNull(withResource(['npm:a'], 'npm:b', 'skills', 'skills/x', true))
})

it('a package is off only when it has resources and every one is off', () => {
  const resource = (enabled: boolean) => ({ kind: 'skills' as const, path: 'skills/x', name: 'x', enabled })
  assert.strictEqual(statusOf(false, [resource(true)]), 'missing')
  assert.strictEqual(statusOf(true, []), 'works')
  assert.strictEqual(statusOf(true, [resource(false), resource(true)]), 'works')
  assert.strictEqual(statusOf(true, [resource(false), resource(false)]), 'off')
})

it('skills are named by their folder, prompts by their command, index extensions by their folder', () => {
  assert.strictEqual(resourceName('skills', 'skills/review/SKILL.md'), 'review')
  assert.strictEqual(resourceName('skills', './skills/notes.md'), 'notes')
  assert.strictEqual(resourceName('prompts', 'prompts/commit.md'), 'commit')
  assert.strictEqual(resourceName('extensions', 'extensions/auto-mode/index.ts'), 'auto-mode')
  assert.strictEqual(resourceName('extensions', 'extensions/auto-mode.ts'), 'auto-mode.ts')
  assert.strictEqual(resourceName('themes', 'themes/dusk.json'), 'dusk.json')
})

it('a source is named by its npm package without scope or version, or by its repo or folder', () => {
  assert.strictEqual(nameOfSource('npm:pi-mcp-adapter'), 'pi-mcp-adapter')
  assert.strictEqual(nameOfSource('npm:@scope/tool@1.2.0'), 'tool')
  assert.strictEqual(nameOfSource('git:github.com/owner/repo@v1'), 'repo')
  assert.strictEqual(nameOfSource('https://github.com/owner/repo.git'), 'repo')
  assert.strictEqual(nameOfSource('git@github.com:owner/repo.git'), 'repo')
  assert.strictEqual(nameOfSource('/Users/me/workspace/my-pkg/'), 'my-pkg')
})

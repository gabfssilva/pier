import { assert, it } from '@effect/vitest'
import { Effect, Option } from 'effect'
import { importable, type MarketplaceEntry, parseMarketplace, partsOf, transportOf, withPluginPaths } from './plugin.ts'

const marketplace = (value: unknown) => Option.getOrThrow(parseMarketplace(JSON.stringify(value)))

it('marketplace sources become local folders, git repos, or a reason pier cannot fetch them', () => {
  const file = marketplace({
    name: 'tools',
    metadata: { pluginRoot: './plugins' },
    plugins: [
      { name: 'local', source: 'review' },
      { name: 'relative', source: './elsewhere/review' },
      { name: 'github', source: { source: 'github', repo: 'owner/repo', ref: 'v2' } },
      { name: 'subdir', source: { source: 'git-subdir', url: 'owner/mono', path: './plugins/x/' } },
      { name: 'url', source: 'https://example.com/plugin.git' },
      { name: 'npm', source: { source: 'npm', package: '@x/y' } },
      { name: 'command', source: { source: 'command', command: 'fetch' } },
      { name: 'other', source: { source: 'svn' } },
      { name: 42, source: 'unreadable' },
    ],
  })
  const sources = Object.fromEntries(file.plugins.map((plugin) => [plugin.name, plugin.source]))
  assert.deepStrictEqual(sources.local, { _tag: 'Local', path: 'plugins/review' })
  assert.deepStrictEqual(sources.relative, { _tag: 'Local', path: 'elsewhere/review' })
  assert.deepStrictEqual(sources.github, {
    _tag: 'Git',
    url: 'https://github.com/owner/repo.git',
    ref: 'v2',
    sha: null,
    path: '',
  })
  assert.deepStrictEqual(sources.subdir, {
    _tag: 'Git',
    url: 'https://github.com/owner/mono.git',
    ref: null,
    sha: null,
    path: 'plugins/x',
  })
  assert.deepStrictEqual(sources.url, {
    _tag: 'Git',
    url: 'https://example.com/plugin.git',
    ref: null,
    sha: null,
    path: '',
  })
  assert.strictEqual(sources.npm?._tag, 'Blocked')
  assert.strictEqual(sources.command?._tag === 'Blocked' ? sources.command.reason : '', 'Unsupported source: command')
  assert.strictEqual(sources.other?._tag === 'Blocked' ? sources.other.reason : '', 'Unsupported source: svn')
  assert.lengthOf(file.plugins, 8)
})

it('a marketplace with null metadata still reads', () => {
  const file = marketplace({ name: 'tools', metadata: null, plugins: [{ name: 'a', source: './a' }] })
  assert.deepStrictEqual(file.plugins[0]?.source, { _tag: 'Local', path: 'a' })
})

it('a file that is not a marketplace reads as none', () => {
  assert.isTrue(Option.isNone(parseMarketplace('{"plugins": []}')))
  assert.isTrue(Option.isNone(parseMarketplace('not json')))
})

const entry = (fields: Readonly<Record<string, unknown>> = {}): MarketplaceEntry => ({
  name: 'review',
  source: { _tag: 'Local', path: 'review' },
  version: null,
  description: null,
  fields,
})

const read = (texts: Readonly<Record<string, string>>) => (file: string) =>
  Effect.succeed(Option.fromNullishOr(texts[file]))

it.effect('a plugin is read from its default folders, its manifest and its MCP config', () =>
  Effect.gen(function* () {
    const texts = {
      '.claude-plugin/plugin.json': JSON.stringify({
        version: '1.4.0',
        description: 'Reviews code',
        skills: './extra-skills',
        hooks: { PreToolUse: [] },
      }),
      '.mcp.json': JSON.stringify({ mcpServers: { github: { command: 'gh-mcp', args: ['--stdio'] }, broken: {} } }),
    }
    const files = [
      ...Object.keys(texts),
      'skills/review/SKILL.md',
      'skills/review/notes.md',
      'skills/deep/nested/SKILL.md',
      'extra-skills/lint/SKILL.md',
      'commands/check.md',
      'commands/git/push.md',
      'agents/reviewer.md',
      'agents/README.md',
      'com.github.copilot/agents/helper.agent.md',
      'hooks/hooks.json',
      'com.github.copilot/extensions/one/index.js',
      'com.github.copilot/extensions/one/lib.js',
    ]
    const parts = yield* partsOf(files, read(texts), entry())
    assert.strictEqual(parts.version, '1.4.0')
    assert.strictEqual(parts.description, 'Reviews code')
    assert.deepStrictEqual(parts.skills, ['skills/review', 'extra-skills/lint'])
    assert.deepStrictEqual(
      parts.commands.map((command) => command.name),
      ['check', 'git:push'],
    )
    assert.deepStrictEqual(
      parts.agents.map((agent) => agent.name),
      ['reviewer', 'helper'],
    )
    assert.strictEqual(parts.hooks, 2)
    assert.strictEqual(parts.extensions, 1)
    assert.deepStrictEqual(Object.keys(parts.servers), ['github'])
    assert.isTrue(importable(parts))
  }),
)

it.effect('a commands or agents key replaces the default folder, and commands may be written inline', () =>
  Effect.gen(function* () {
    const texts = {
      '.claude-plugin/plugin.json': JSON.stringify({
        commands: {
          status: { source: './extra/status.md', description: 'Show the status' },
          about: { content: 'Explain this plugin.' },
          broken: { description: 'Neither source nor content' },
        },
        agents: ['./custom/tester.md'],
      }),
    }
    const files = [
      ...Object.keys(texts),
      'commands/ignored.md',
      'extra/status.md',
      'more/deploy.md',
      'agents/ignored.md',
      'custom/tester.md',
    ]
    const parts = yield* partsOf(files, read(texts), entry({ commands: './more/deploy.md' }))
    assert.deepStrictEqual(parts.commands, [
      { _tag: 'File', name: 'status', file: 'extra/status.md' },
      { _tag: 'Inline', name: 'about', content: 'Explain this plugin.' },
      { _tag: 'File', name: 'deploy', file: 'more/deploy.md' },
    ])
    assert.deepStrictEqual(parts.agents, [{ file: 'custom/tester.md', name: 'tester' }])
  }),
)

it.effect('an entry at the marketplace root that lists skills loads only those', () =>
  Effect.gen(function* () {
    const files = ['skills/xlsx/SKILL.md', 'skills/docx/SKILL.md', 'skills/art/SKILL.md']
    const root: MarketplaceEntry = {
      ...entry({ skills: ['./skills/xlsx', './skills/docx'] }),
      source: { _tag: 'Local', path: '' },
    }
    assert.deepStrictEqual((yield* partsOf(files, read({}), root)).skills, ['skills/xlsx', 'skills/docx'])
    const nested = entry({ skills: ['./skills/xlsx'] })
    assert.deepStrictEqual((yield* partsOf(files, read({}), nested)).skills, [
      'skills/xlsx',
      'skills/docx',
      'skills/art',
    ])
  }),
)

it.effect('a root SKILL.md with no skills folder is one skill, and servers merge from every declaration', () =>
  Effect.gen(function* () {
    const parts = yield* partsOf(
      ['SKILL.md', 'mcp/servers.json'],
      read({ 'mcp/servers.json': JSON.stringify({ local: { command: 'srv' } }) }),
      entry({ mcpServers: ['./mcp/servers.json', { docs: { url: 'https://docs.example.com/mcp' } }] }),
    )
    assert.deepStrictEqual(parts.skills, [''])
    assert.deepStrictEqual(Object.keys(parts.servers), ['local', 'docs'])
  }),
)

it.effect('a plugin of only hooks and Copilot extensions has nothing to import', () =>
  Effect.gen(function* () {
    const parts = yield* partsOf(['hooks/hooks.json', 'com.github.copilot/extensions/x/index.js'], read({}), entry())
    assert.isFalse(importable(parts))
  }),
)

it('a server shows its URL, or its command line', () => {
  assert.strictEqual(transportOf({ url: 'https://x.dev/mcp', command: 'ignored' }), 'https://x.dev/mcp')
  assert.strictEqual(transportOf({ command: 'npx', args: ['-y', 'server', 3] }), 'npx -y server')
})

it('plugin root and data placeholders are replaced everywhere in a server', () => {
  const variable = (name: string) => `\${${name}}`
  const server = {
    command: `${variable('CLAUDE_PLUGIN_ROOT')}/bin/server`,
    args: ['--data', variable('PLUGIN_DATA'), variable('COPILOT_PLUGIN_ROOT')],
    env: { HOME_DIR: `${variable('CLAUDE_PLUGIN_DATA')}/home` },
    timeout: 5,
  }
  assert.deepStrictEqual(withPluginPaths(server, '/plugins/x', '/data/x'), {
    command: '/plugins/x/bin/server',
    args: ['--data', '/data/x', '/plugins/x'],
    env: { HOME_DIR: '/data/x/home' },
    timeout: 5,
  })
})

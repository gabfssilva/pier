import { assert, it } from '@effect/vitest'
import type { McpServer, ServerCheck } from '@pier/protocol'
import { formatDuration, formatPairs, joinCommand, parsePairs, splitCommand, toolsText } from './mcp.ts'

it('a command line splits like a shell splits it', () => {
  assert.deepStrictEqual(splitCommand('npx -y  @modelcontextprotocol/server-memory'), [
    'npx',
    '-y',
    '@modelcontextprotocol/server-memory',
  ])
  assert.deepStrictEqual(splitCommand(`node "my server.js" --name 'a b' it\\'s ""`), [
    'node',
    'my server.js',
    '--name',
    'a b',
    "it's",
    '',
  ])
  assert.deepStrictEqual(splitCommand('echo "say \\"hi\\" \\n"'), ['echo', 'say "hi" \\n'])
})

it('joined words read back as the same words', () => {
  const words = ['node', 'my server.js', "it's", '', '$HOME', '--flag=a,b']
  assert.deepStrictEqual(splitCommand(joinCommand(words)), words)
  assert.strictEqual(joinCommand(['npx', '-y', 'pkg@1.0']), 'npx -y pkg@1.0')
})

it('pairs are read one per line, trimmed, with blank lines skipped', () => {
  const env = parsePairs('API_URL = https://x.dev/a=b\n\n  DEBUG\n', '=')
  assert.deepStrictEqual(env, [
    { name: 'API_URL', value: 'https://x.dev/a=b' },
    { name: 'DEBUG', value: '' },
  ])
  const headers = parsePairs('Authorization: Bearer t:1', ':')
  assert.deepStrictEqual(headers, [{ name: 'Authorization', value: 'Bearer t:1' }])
  assert.strictEqual(formatPairs(env, '='), 'API_URL=https://x.dev/a=b\nDEBUG=')
  assert.strictEqual(formatPairs(headers, ':'), 'Authorization: Bearer t:1')
})

it('call times read as ms, tenths of a second, seconds, then minutes', () => {
  assert.strictEqual(formatDuration(38), '38ms')
  assert.strictEqual(formatDuration(4210), '4.2s')
  assert.strictEqual(formatDuration(41_200), '41s')
  assert.strictEqual(formatDuration(125_000), '2m 5s')
})

const server = (check: ServerCheck | null): McpServer => ({
  name: 'memory',
  transport: { _tag: 'Stdio', command: 'npx', args: [], env: [], cwd: null },
  description: null,
  enabled: true,
  exposure: 'codemode',
  check,
})

it('the server row tells the tool count, or why there is none', () => {
  const tool = { name: 'read', exposure: 'codemode' } as const
  assert.strictEqual(toolsText(server(null), false), 'Not checked')
  assert.strictEqual(toolsText(server(null), true), 'Checking…')
  assert.strictEqual(toolsText(server({ state: 'connected', tools: [tool], error: null }), false), '1 tool')
  assert.strictEqual(toolsText(server({ state: 'connected', tools: [tool, tool], error: null }), false), '2 tools')
  assert.strictEqual(toolsText(server({ state: 'needs-auth', tools: [], error: null }), false), 'Needs sign-in')
  assert.strictEqual(toolsText(server({ state: 'failed', tools: [], error: 'spawn ENOENT' }), false), 'Failed')
  assert.strictEqual(toolsText(server({ state: 'closed', tools: [], error: null }), true), 'Checking…')
})

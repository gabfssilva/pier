import { assert, it } from '@effect/vitest'
import { Option } from 'effect'
import {
  exposureOf,
  fromInput,
  parseMcpFile,
  renderMcpFile,
  toolExposureOf,
  transportOf,
  withExposure,
  withToolExposure,
} from './config.ts'

it('exposure is read from pi fields first, then from pi-mcp-adapter fields', () => {
  assert.strictEqual(exposureOf({ command: 'x' }), 'codemode')
  assert.strictEqual(exposureOf({ command: 'x', directTools: true }), 'direct')
  assert.strictEqual(exposureOf({ command: 'x', exposure: 'deferred', directTools: true }), 'deferred')
})

it("a tool's exposure falls back from its own entry to the adapter lists to the server's", () => {
  const server = {
    command: 'x',
    exposure: 'deferred',
    toolExposure: { search: 'direct' },
    excludeTools: ['delete', 'search'],
    directTools: ['read'],
  }
  assert.strictEqual(toolExposureOf(server, 'search'), 'direct')
  assert.strictEqual(toolExposureOf(server, 'delete'), 'hidden')
  assert.strictEqual(toolExposureOf(server, 'read'), 'direct')
  assert.strictEqual(toolExposureOf(server, 'write'), 'deferred')
})

it('a direct server tells the adapter to register all its tools; codemode is the default and not written', () => {
  assert.deepStrictEqual(withExposure({ command: 'x', directTools: ['a'] }, 'direct'), {
    command: 'x',
    exposure: 'direct',
    directTools: true,
  })
  assert.deepStrictEqual(withExposure({ command: 'x', exposure: 'direct', directTools: true }, 'codemode'), {
    command: 'x',
  })
})

it('tools set to direct or hidden are listed for the adapter, and setting one back to the default clears it', () => {
  const direct = withToolExposure({ command: 'x' }, 'read', 'direct')
  assert.deepStrictEqual(direct, { command: 'x', toolExposure: { read: 'direct' }, directTools: ['read'] })
  const hidden = withToolExposure(direct, 'delete', 'hidden')
  assert.deepStrictEqual(hidden, {
    command: 'x',
    toolExposure: { read: 'direct', delete: 'hidden' },
    directTools: ['read'],
    excludeTools: ['delete'],
  })
  const shown = withToolExposure(hidden, 'delete', 'codemode')
  assert.deepStrictEqual(shown, { command: 'x', toolExposure: { read: 'direct' }, directTools: ['read'] })
  assert.strictEqual(toolExposureOf(shown, 'delete'), 'codemode')
})

it('the form replaces the transport and keeps the fields it does not show', () => {
  const previous = {
    command: 'old',
    args: ['--old'],
    env: { OLD: '1' },
    description: 'Old',
    lifecycle: 'eager',
    toolExposure: { read: 'direct' },
  }
  const server = fromInput(
    {
      name: 'files',
      transport: { _tag: 'Http', url: 'https://x.dev/mcp', headers: [{ name: 'Authorization', value: 'Bearer t' }] },
      description: null,
      exposure: 'deferred',
    },
    previous,
  )
  assert.deepStrictEqual(server, {
    url: 'https://x.dev/mcp',
    headers: { Authorization: 'Bearer t' },
    lifecycle: 'eager',
    exposure: 'deferred',
    toolExposure: { read: 'direct' },
    directTools: ['read'],
  })
  assert.deepStrictEqual(transportOf(server), {
    _tag: 'Http',
    url: 'https://x.dev/mcp',
    headers: [{ name: 'Authorization', value: 'Bearer t' }],
  })
})

it('a stdio server drops empty args and env', () => {
  const server = fromInput(
    {
      name: 'files',
      transport: { _tag: 'Stdio', command: 'npx', args: [], env: [], cwd: null },
      description: 'Files',
      exposure: 'codemode',
    },
    null,
  )
  assert.deepStrictEqual(server, { command: 'npx', description: 'Files' })
})

it('rendering keeps the other keys of the file', () => {
  const file = Option.getOrThrow(
    parseMcpFile('{"settings":{"toolPrefix":"short"},"mcpServers":{"a":{"command":"x"},"b":3}}'),
  )
  assert.deepStrictEqual(Object.keys(file.servers), ['a'])
  assert.deepStrictEqual(JSON.parse(renderMcpFile(file, { c: { url: 'https://c' } })), {
    settings: { toolPrefix: 'short' },
    mcpServers: { c: { url: 'https://c' } },
  })
})

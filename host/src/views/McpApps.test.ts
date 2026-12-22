import { assert, it } from '@effect/vitest'
import { findCall, htmlOf, uiOf } from './McpApps.ts'

const lines = [
  JSON.stringify({ type: 'session', id: 's' }),
  JSON.stringify({
    type: 'message',
    message: {
      role: 'assistant',
      content: [
        { type: 'text', text: 'Charting.' },
        { type: 'toolCall', id: 'call-1', name: 'mcp__demo__chart', arguments: { metric: 'ci' } },
      ],
    },
  }),
  JSON.stringify({
    type: 'message',
    message: {
      role: 'toolResult',
      toolCallId: 'call-1',
      content: [{ type: 'text', text: '4 jobs' }],
      details: { server: 'demo', tool: 'chart' },
      isError: false,
    },
  }),
].join('\n')

it('a call to an MCP server is found with its server, tool, input and result', () => {
  assert.deepStrictEqual(findCall(lines, 'call-1'), {
    server: 'demo',
    tool: 'chart',
    input: { metric: 'ci' },
    result: { content: [{ type: 'text', text: '4 jobs' }], isError: false },
  })
})

it('a call still running has no result, and an unknown call is not found', () => {
  assert.deepStrictEqual(findCall(lines.split('\n').slice(0, 2).join('\n'), 'call-1'), {
    server: null,
    tool: 'mcp__demo__chart',
    input: { metric: 'ci' },
    result: null,
  })
  assert.isNull(findCall(lines, 'call-2'))
})

it('a tool names its UI resource in the current shape or the earlier flat key', () => {
  const tool = (meta: Record<string, unknown>) => ({
    name: 'chart',
    inputSchema: { type: 'object' as const },
    _meta: meta,
  })
  assert.strictEqual(uiOf(tool({ ui: { resourceUri: 'ui://demo/chart' } })), 'ui://demo/chart')
  assert.strictEqual(uiOf(tool({ 'ui/resourceUri': 'ui://demo/old' })), 'ui://demo/old')
  assert.isNull(uiOf(tool({})))
  assert.isNull(uiOf(undefined))
})

it('a UI resource gives its HTML and the domains its CSP allows', () => {
  assert.deepStrictEqual(
    htmlOf({
      contents: [
        {
          uri: 'ui://demo/chart',
          mimeType: 'text/html;profile=mcp-app',
          text: '<p>chart</p>',
          _meta: { ui: { csp: { connectDomains: ['https://api.example'] } } },
        },
      ],
    }),
    { html: '<p>chart</p>', connectDomains: ['https://api.example'], resourceDomains: [] },
  )
  assert.deepStrictEqual(
    htmlOf({
      contents: [{ uri: 'ui://demo/chart', mimeType: 'text/html', blob: Buffer.from('<p>b</p>').toString('base64') }],
    })?.html,
    '<p>b</p>',
  )
  assert.isNull(htmlOf({ contents: [{ uri: 'ui://demo/x', mimeType: 'application/json', text: '{}' }] }))
})

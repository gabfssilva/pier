import { assert, it } from '@effect/vitest'
import { withPolicy } from './McpAppFrame.tsx'

it('the policy comes before the app’s own markup, in standards mode', () => {
  const html = withPolicy({
    html: '<!DOCTYPE html><script>1</script><head></head>',
    connectDomains: [],
    resourceDomains: [],
  })
  assert.match(html, /^<!doctype html><meta http-equiv="Content-Security-Policy" content="[^"]+"><script>/)
  assert.include(html, "connect-src 'none'")
})

it('only origins the server named are allowed, and nothing can add a directive', () => {
  const html = withPolicy({
    html: '<p>x</p>',
    connectDomains: ['https://api.example', "https://x.example; script-src 'unsafe-eval'"],
    resourceDomains: ['https://cdn.example'],
  })
  assert.include(html, 'connect-src https://api.example')
  assert.include(html, "script-src 'unsafe-inline' https://cdn.example")
  assert.notInclude(html, 'unsafe-eval')
})

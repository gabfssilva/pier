import { assert, it } from '@effect/vitest'
import { routeOf, type Tailnet } from './serve.ts'

const tailnet: Tailnet = { dnsName: 'mac.tail1234.ts.net', ports: { 'ci-pulse': 8443 } }

it('an app on this Mac is the subdomain of localhost, with its own origin', () => {
  assert.deepStrictEqual(routeOf('ci-pulse.localhost:4318', '/app.js', null), {
    id: 'ci-pulse',
    file: '/app.js',
    origin: 'http://ci-pulse.localhost:4318',
  })
})

it('two apps on this Mac have different origins', () => {
  const one = routeOf('ci-pulse.localhost:4318', '/', null)
  const other = routeOf('watchlist.localhost:4318', '/', null)
  assert.notStrictEqual(one?.origin, other?.origin)
})

it('a subdomain that is not an app name is not an app', () => {
  assert.isNull(routeOf('-x.localhost:4318', '/', null))
})

it('a page whose DNS name was rebound to loopback reaches nothing', () => {
  assert.isNull(routeOf('attacker.example:4318', '/t/ci-pulse/', tailnet))
  assert.isNull(routeOf('attacker.example:4318', '/', tailnet))
})

it('tailscale reaches an app by its path, whatever Host it forwards, with the app’s tailnet origin', () => {
  const expected = { id: 'ci-pulse', file: '/api', origin: 'https://mac.tail1234.ts.net:8443' }
  assert.deepStrictEqual(routeOf('mac.tail1234.ts.net:8443', '/t/ci-pulse/api', tailnet), expected)
  assert.deepStrictEqual(routeOf('127.0.0.1:4318', '/t/ci-pulse/api', tailnet), expected)
})

it('the root of an app in the tailnet is its page', () => {
  assert.strictEqual(routeOf('127.0.0.1:4318', '/t/ci-pulse', tailnet)?.file, '/')
  assert.strictEqual(routeOf('127.0.0.1:4318', '/t/ci-pulse/', tailnet)?.file, '/')
})

it('an app that was never installed is not served in the tailnet', () => {
  assert.isNull(routeOf('127.0.0.1:4318', '/t/watchlist/', tailnet))
  assert.isNull(routeOf('127.0.0.1:4318', '/t/ci-pulse/', null))
})

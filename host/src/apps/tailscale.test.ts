import { assert, it } from '@effect/vitest'
import { APP_CLI, freePort, tailnetUrl, tailscaleBinary } from './tailscale.ts'

it('an app gets the first port from 8443 up that is free', () => {
  assert.strictEqual(freePort(new Set()), 8443)
  assert.strictEqual(freePort(new Set([443, 8443, 8444])), 8445)
})

it('PIER_TAILSCALE names the CLI, then the Mac app’s, then the PATH’s', () => {
  assert.strictEqual(tailscaleBinary('/tmp/fake', true), '/tmp/fake')
  assert.strictEqual(tailscaleBinary(undefined, true), APP_CLI)
  assert.strictEqual(tailscaleBinary('', false), 'tailscale')
})

it('an app’s tailnet address is its port on the Mac’s name', () => {
  assert.strictEqual(tailnetUrl('mac.tail1234.ts.net', 8443), 'https://mac.tail1234.ts.net:8443/')
})

import { assert, it } from '@effect/vitest'
import { rpcUrl } from './connection.ts'

it('the RPC URL swaps the scheme for ws and carries the token', () => {
  assert.strictEqual(rpcUrl({ url: 'http://127.0.0.1:4317/', token: 'a b' }), 'ws://127.0.0.1:4317/rpc?token=a%20b')
  assert.strictEqual(rpcUrl({ url: 'https://mac.tailnet.ts.net', token: 't' }), 'wss://mac.tailnet.ts.net/rpc?token=t')
})

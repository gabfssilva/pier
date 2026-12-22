import { assert, it } from '@effect/vitest'
import { allowedNames, isWebhook, sameSite } from './guard.ts'

const loopback = allowedNames('127.0.0.1')

it('a request to the loopback address from the page the host serves is allowed', () => {
  assert.isTrue(sameSite({ host: '127.0.0.1:4317', origin: 'http://127.0.0.1:4317' }, loopback))
})

it('a request through a tunnel on another local port is allowed', () => {
  assert.isTrue(sameSite({ host: '127.0.0.1:52011', origin: 'http://127.0.0.1:52011' }, loopback))
})

it('a client without an Origin, such as the desktop shell, is allowed', () => {
  assert.isTrue(sameSite({ host: 'localhost:4317', origin: undefined }, loopback))
})

it('a page whose DNS name was rebound to the loopback address is refused by its Host', () => {
  assert.isFalse(sameSite({ host: 'attacker.example:4317', origin: 'http://attacker.example:4317' }, loopback))
})

it('a page on another site that reaches the loopback address is refused by its Origin', () => {
  assert.isFalse(sameSite({ host: '127.0.0.1:4317', origin: 'https://attacker.example' }, loopback))
})

it('an opaque origin is refused', () => {
  assert.isFalse(sameSite({ host: '127.0.0.1:4317', origin: 'null' }, loopback))
})

it('a request without a Host is refused', () => {
  assert.isFalse(sameSite({ host: undefined, origin: undefined }, loopback))
})

it('IPv6 loopback is allowed', () => {
  assert.isTrue(sameSite({ host: '[::1]:4317', origin: 'http://[::1]:4317' }, loopback))
})

it('a specific bind address, such as a tailnet one, is allowed besides loopback', () => {
  const tailnet = allowedNames('100.101.102.103')
  assert.isTrue(sameSite({ host: '100.101.102.103:4317', origin: undefined }, tailnet))
  assert.isFalse(sameSite({ host: '100.101.102.104:4317', origin: undefined }, tailnet))
})

it('a wildcard bind address allows only loopback names', () => {
  assert.isFalse(sameSite({ host: '0.0.0.0:4317', origin: undefined }, allowedNames('0.0.0.0')))
})

it('webhook paths are told apart from the rest', () => {
  assert.isTrue(isWebhook('/hooks/s3cret/ci-failed'))
  assert.isFalse(isWebhook('/rpc'))
  assert.isFalse(isWebhook('/hooksy'))
})

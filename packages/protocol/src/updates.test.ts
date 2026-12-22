import { assert, it } from '@effect/vitest'
import { isNewer } from './updates.ts'

it('versions compare by their numbers, not as text', () => {
  assert.isTrue(isNewer('0.10.0', '0.9.3'))
  assert.isFalse(isNewer('0.9.3', '0.10.0'))
  assert.isFalse(isNewer('1.2.0', '1.2.0'))
  assert.isTrue(isNewer('1.2.1', '1.2'))
})

it('a release is newer than its own pre-release', () => {
  assert.isTrue(isNewer('1.0.0', '1.0.0-beta.1'))
  assert.isFalse(isNewer('1.0.0-beta.1', '1.0.0'))
  assert.isTrue(isNewer('1.0.0-beta.2', '1.0.0-beta.1'))
})

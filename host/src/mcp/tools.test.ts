import { assert, it } from '@effect/vitest'
import { Result, Schema } from 'effect'
import { GROUPS, inputSchemaOf, inputs, piToolName, TOOLS } from './tools.ts'

it('every tool belongs to a listed group and pi registers it under a pier_ name', () => {
  const groups = new Set(GROUPS.map((group) => group.name))
  for (const tool of TOOLS) assert.isTrue(groups.has(tool.group), tool.name)
  assert.strictEqual(piToolName('agent.spawn'), 'pier_agent_spawn')
  assert.strictEqual(piToolName('notify'), 'pier_notify')
})

it('a tool input schema is a JSON Schema object with its required fields and limits', () => {
  const schema = inputSchemaOf('agent.wait')
  assert.strictEqual(schema.type, 'object')
  assert.deepStrictEqual(schema.required, ['thread'])
  assert.include(JSON.stringify(schema.properties), '"maximum":240')
})

it('trigger.create takes a prompt or a workflow under one of the trigger sources', () => {
  const decode = Schema.decodeUnknownResult(inputs['trigger.create'])
  assert.isTrue(Result.isSuccess(decode({ name: 'nightly', on: { cron: '0 3 * * *' }, prompt: 'Run the checks' })))
  assert.isTrue(Result.isFailure(decode({ name: 'nightly', on: { never: true }, prompt: 'Run the checks' })))
  assert.include(JSON.stringify(inputSchemaOf('trigger.create')), 'cron')
})

it('limits outside a tool input range are refused', () => {
  const decode = Schema.decodeUnknownResult(inputs['thread.list'])
  assert.isTrue(Result.isSuccess(decode({ limit: 50 })))
  assert.isTrue(Result.isFailure(decode({ limit: 51 })))
  assert.isTrue(Result.isFailure(Schema.decodeUnknownResult(inputs['agent.steer'])({ thread: 't', message: '' })))
})

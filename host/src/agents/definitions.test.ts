import { assert, it } from '@effect/vitest'
import { Result } from 'effect'
import type { AgentDefinition } from './definitions.ts'
import { parseAgent, piTools, spawnOf } from './definitions.ts'

it('an agent file gives its name, model and tools from the front matter and its body as instructions', () => {
  assert.deepStrictEqual(
    parseAgent(
      'reviewer',
      '---\nname: "Code reviewer"\ndescription: Reviews a diff\nmodel: omlx/qwen\ntools: Read, Grep, Glob, WebFetch\n---\n\nReview the diff.\n',
    ),
    {
      name: 'Code reviewer',
      description: 'Reviews a diff',
      model: 'omlx/qwen',
      tools: ['read', 'grep', 'find'],
      instructions: 'Review the diff.',
    },
  )
  assert.deepStrictEqual(parseAgent('scout', 'Find the files.'), {
    name: 'scout',
    description: '',
    model: null,
    tools: null,
    instructions: 'Find the files.',
  })
  assert.deepStrictEqual(parseAgent('scout', '---\nmodel:\n---\nLook around.').model, null)
})

it("Claude Code's tool names map to pi's built-ins, once each, and others are dropped", () => {
  assert.deepStrictEqual(piTools(['Bash', 'Edit', 'MultiEdit', 'LS', 'mcp__x__y', 'write']), [
    'bash',
    'edit',
    'ls',
    'write',
  ])
})

const bisect: AgentDefinition = {
  name: 'bisect',
  description: 'Finds the commit that broke something',
  model: 'omlx/laguna',
  tools: ['bash', 'read'],
  instructions: 'Use git bisect.',
}
const claude: AgentDefinition = { ...bisect, name: 'reviewer', model: 'sonnet', tools: null, instructions: 'Review.' }
const request = { prompt: 'Find the slow commit', agent: null, name: null, model: null, worktree: false }

it('a child takes its instructions, tools and model from its agent, and its name from the call first', () => {
  const spawn = spawnOf({ parent: 'p', call: 'c1', request: { ...request, agent: 'bisect' }, definitions: [bisect] })
  assert.deepStrictEqual(
    spawn,
    Result.succeed({
      link: { parent: 'p', call: 'c1', name: 'bisect', instructions: 'Use git bisect.', tools: ['bash', 'read'] },
      prompt: 'Find the slow commit',
      model: { provider: 'omlx', id: 'laguna' },
      worktree: false,
    }),
  )
  const named = spawnOf({ parent: 'p', call: null, request: { ...request, name: 'profile' }, definitions: [] })
  assert.strictEqual(Result.isSuccess(named) && named.success.link.name, 'profile')
  const unnamed = spawnOf({ parent: 'p', call: null, request, definitions: [] })
  assert.strictEqual(Result.isSuccess(unnamed) && unnamed.success.link.name, 'Find the slow commit')
})

it("a model pi cannot resolve runs on the parent's, and a model the call names must be provider/id", () => {
  const spawn = spawnOf({ parent: 'p', call: null, request: { ...request, agent: 'reviewer' }, definitions: [claude] })
  assert.strictEqual(Result.isSuccess(spawn) && spawn.success.model, null)
  assert.deepStrictEqual(
    spawnOf({ parent: 'p', call: null, request: { ...request, model: 'sonnet' }, definitions: [] }),
    Result.fail('sonnet is not a provider/id model.'),
  )
  assert.deepStrictEqual(
    spawnOf({ parent: 'p', call: null, request: { ...request, agent: 'nope' }, definitions: [bisect] }),
    Result.fail('No agent is named nope. Agents: bisect.'),
  )
  assert.deepStrictEqual(
    spawnOf({ parent: 'p', call: null, request: { ...request, prompt: ' ' }, definitions: [] }),
    Result.fail('Give the child a prompt.'),
  )
})

// What makes a thread a child thread, shared by the host and the pier extension. The host passes the link to the child's
// pi with `--pier-agent`; the extension records it in the session, so it holds when pi starts again on the file.
import type { ModelRef } from '@pier/protocol'
import { Schema } from 'effect'

export const AGENT_FLAG = 'pier-agent'
export const AGENT_ENTRY = 'pier-agent'
/** The system prompt section that carries an agent's instructions. */
export const AGENT_SECTION = 'agent_instructions'

export const AgentLink = Schema.Struct({
  /** The session id of the parent. */
  parent: Schema.String,
  /** The parent's tool call that started the child. */
  call: Schema.NullOr(Schema.String),
  name: Schema.String,
  /** The agent's instructions, added to the child's system prompt; empty without an agent. */
  instructions: Schema.String,
  /** The pi built-in tools the agent may use; null for all of them. */
  tools: Schema.NullOr(Schema.Array(Schema.String)),
})
export type AgentLink = typeof AgentLink.Type

export const decodeAgentLink = Schema.decodeUnknownOption(AgentLink)
export const decodeAgentFlag = Schema.decodeUnknownOption(Schema.fromJsonString(AgentLink))

/** A child thread to start: its link to the parent, its first prompt, and what it runs on. */
export type Spawn = {
  readonly link: AgentLink
  readonly prompt: string
  /** null: the parent's model and level. */
  readonly model: ModelRef | null
  /** The child works in a worktree of its own, branched from the parent's checkout. */
  readonly worktree: boolean
}

/** How many children of one parent run at a time; the others wait for a slot. */
export const CHILD_SLOTS = 2

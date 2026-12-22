// The question tool: pi asks the user something in the thread and waits. pier draws the question as a card with the
// options as buttons; the answer comes back in the tool's result, which the thread also reads to say what was chosen.
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { ASK_ANSWERED, ASK_CHOSE, ASK_SKIPPED, ASK_TOOL } from '@pier/protocol'
import { Type } from 'typebox'

export function registerViews(pi: ExtensionAPI) {
  pi.registerTool({
    name: ASK_TOOL,
    label: 'Ask',
    description:
      'Asks the user a question in the thread and waits for the answer. Give options for a choice between a few answers; without options the user types the answer. The user may skip the question.',
    parameters: Type.Object({
      question: Type.String({ description: 'The question, short: "Which version?".' }),
      options: Type.Optional(
        Type.Array(Type.String(), { minItems: 2, maxItems: 6, description: 'The answers to choose from.' }),
      ),
      placeholder: Type.Optional(Type.String({ description: 'A hint in the empty answer field, without options.' })),
    }),
    exposure: 'direct',
    annotations: { readOnlyHint: true },
    async execute(_id, params, signal, _onUpdate, ctx) {
      const options = params.options ?? []
      const dialog = signal === undefined ? {} : { signal }
      const answer =
        options.length > 0
          ? await ctx.ui.select(params.question, options, dialog)
          : await ctx.ui.input(params.question, params.placeholder, dialog)
      const text =
        answer === undefined || answer === ''
          ? ASK_SKIPPED
          : `${options.length > 0 ? ASK_CHOSE : ASK_ANSWERED}${answer}`
      return { content: [{ type: 'text', text }], details: undefined }
    },
  })
}

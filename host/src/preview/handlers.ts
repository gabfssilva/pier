import { PreviewRpcs } from '@pier/protocol'
import { Effect, Layer } from 'effect'
import { Preview } from './Preview.ts'

/** Every RPC of `PreviewRpcs`. */
export const PreviewHandlers = PreviewRpcs.toLayer(
  Effect.gen(function* () {
    const preview = yield* Preview
    return PreviewRpcs.of({
      WatchPreview: ({ threadId }) => preview.watch(threadId),
      SelectTarget: ({ threadId, target }) => preview.select(threadId, target),
      TakeControl: ({ threadId, target }) => preview.takeControl(threadId, target),
      HandBack: ({ threadId, target }) => preview.handBack(threadId, target),
      WatchFrames: ({ threadId, target }) => preview.frames(threadId, target),
      ResizeView: ({ threadId, target, width, height, scale }) =>
        preview.resize(threadId, target, { width, height, scale }),
      SendInput: ({ threadId, target, input }) => preview.input(threadId, target, input),
      InstallTool: ({ threadId, target, retry }) => preview.install(threadId, target, retry),
      RunAgentCall: ({ threadId, call }) => preview.run(threadId, call),
      BuiltinBridge: () => preview.bridge,
      BuiltinReply: ({ id, result }) => preview.reply(id, result),
    })
  }),
).pipe(Layer.provide(Preview.layer))

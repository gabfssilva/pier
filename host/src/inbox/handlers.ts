import { InboxRpcs } from '@pier/protocol'
import { Effect, Layer } from 'effect'
import { Inbox } from './Inbox.ts'

/** Every RPC of `InboxRpcs`. */
export const InboxHandlers = InboxRpcs.toLayer(
  Effect.gen(function* () {
    const inbox = yield* Inbox
    return InboxRpcs.of({
      WatchInbox: () => inbox.items,
      MarkInboxRead: ({ ids }) => inbox.markRead(ids),
      MarkAllInboxRead: () => inbox.markAllRead,
      SeenThread: ({ threadId }) => inbox.seenThread(threadId),
      InboxAct: ({ id, action }) => inbox.act(id, action),
    })
  }),
).pipe(Layer.provide(Inbox.layer))

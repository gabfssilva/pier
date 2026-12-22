import { Schema } from 'effect'
import { ThreadStatus, TurnStatus } from './model.ts'
import { View } from './ui.ts'

// The app API: what an app's page asks its own server with `POST ./api`, one method per scope. Apps bundle this file,
// so it imports nothing beyond the schemas it needs.

/** What an app may ask pier for, granted in its `app.json`; each is one method of the app API. */
export const AppScope = Schema.Literals([
  'view.read',
  'thread.list',
  'thread.read',
  'thread.continue',
  'run.list',
  'notify',
])
export type AppScope = typeof AppScope.Type

const Limit = Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })))

export const AppCall = Schema.Union([
  Schema.Struct({
    method: Schema.Literal('view.read'),
    args: Schema.Struct({ thread: Schema.String, view: Schema.String }),
  }),
  Schema.Struct({
    method: Schema.Literal('thread.list'),
    args: Schema.Struct({ query: Schema.optionalKey(Schema.String), limit: Limit }),
  }),
  Schema.Struct({
    method: Schema.Literal('thread.read'),
    args: Schema.Struct({ thread: Schema.String, turns: Limit }),
  }),
  Schema.Struct({
    method: Schema.Literal('thread.continue'),
    args: Schema.Struct({ thread: Schema.String, message: Schema.NonEmptyString }),
  }),
  Schema.Struct({
    method: Schema.Literal('run.list'),
    args: Schema.Struct({ workflow: Schema.optionalKey(Schema.String), limit: Limit }),
  }),
  Schema.Struct({
    method: Schema.Literal('notify'),
    args: Schema.Struct({ message: Schema.NonEmptyString, title: Schema.optionalKey(Schema.String) }),
  }),
])
export type AppCall = typeof AppCall.Type

export const AppThreadLine = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  status: ThreadStatus,
  folder: Schema.String,
  /** Unix milliseconds. */
  updatedAt: Schema.Number,
})
export type AppThreadLine = typeof AppThreadLine.Type

export const AppThreadRead = Schema.Struct({
  title: Schema.String,
  running: Schema.Boolean,
  turns: Schema.Array(
    Schema.Struct({
      prompt: Schema.String,
      answer: Schema.String,
      status: TurnStatus,
      error: Schema.NullOr(Schema.String),
    }),
  ),
})
export type AppThreadRead = typeof AppThreadRead.Type

export const AppRunLine = Schema.Struct({
  workflow: Schema.String,
  number: Schema.Number,
  /** A workflow run's status. */
  status: Schema.Literals(['running', 'needs-you', 'done', 'failed']),
  /** Unix milliseconds. */
  startedAt: Schema.Number,
  endedAt: Schema.NullOr(Schema.Number),
  summary: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
})
export type AppRunLine = typeof AppRunLine.Type

/** What each method answers. */
export const AppResults = {
  'view.read': Schema.NullOr(View),
  'thread.list': Schema.Array(AppThreadLine),
  'thread.read': AppThreadRead,
  'thread.continue': Schema.Struct({ queued: Schema.Boolean }),
  'run.list': Schema.Array(AppRunLine),
  notify: Schema.Null,
} as const satisfies Record<AppScope, Schema.Top>

export type AppMethod = AppCall['method']
export type AppArgs<M extends AppMethod> = Extract<AppCall, { readonly method: M }>['args']
export type AppResult<M extends AppMethod> = (typeof AppResults)[M]['Type']

/** The answer of `POST ./api`. */
export const AppAnswer = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true), result: Schema.Unknown }),
  Schema.Struct({ ok: Schema.Literal(false), error: Schema.String }),
])
export type AppAnswer = typeof AppAnswer.Type

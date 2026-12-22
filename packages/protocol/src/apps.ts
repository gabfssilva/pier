import { Schema } from 'effect'
import { Rpc, RpcGroup } from 'effect/rpc'
import { AppScope } from './appApi.ts'
import { ProjectColor, ThreadId } from './model.ts'
import { View } from './ui.ts'

/** The folder name of an app in pier's `apps` folder, which is also its path: `ci-pulse`. */
export const AppId = Schema.String.pipe(Schema.brand('AppId'))
export type AppId = typeof AppId.Type

export const AppInfo = Schema.Struct({
  id: AppId,
  name: Schema.String,
  color: ProjectColor,
  /** The thread the app was made from. */
  from: Schema.NullOr(Schema.Struct({ thread: ThreadId, title: Schema.String })),
  scopes: Schema.Array(AppScope),
  /** The app's source folder, where pi edits it. */
  folder: Schema.String,
  /** Changes with every change to the app's files, so an open app reloads. */
  version: Schema.String,
  /** Unix milliseconds the app was made. */
  createdAt: Schema.Number,
})
export type AppInfo = typeof AppInfo.Type

export const AppsBoard = Schema.Struct({
  /** Oldest first. */
  apps: Schema.Array(AppInfo),
  /** The port of the server apps run on, a separate origin from pier's; null while it is not listening. */
  port: Schema.NullOr(Schema.Number),
  /** Why the apps server is not listening. */
  error: Schema.NullOr(Schema.String),
})
export type AppsBoard = typeof AppsBoard.Type

export class AppError extends Schema.TaggedError<AppError>()('AppError', { message: Schema.String }) {}

/** Custom apps in TypeScript + React (Apps board). */
export class AppsRpcs extends RpcGroup.make(
  Rpc.make('WatchApps', { success: AppsBoard, stream: true }),
  /** Save as app: a new app that shows the view and follows it as pi shows it again. */
  Rpc.make('SaveViewAsApp', {
    payload: {
      threadId: ThreadId,
      threadTitle: Schema.String,
      color: ProjectColor,
      /** The id the view goes by in its thread. */
      viewId: Schema.String,
      view: View,
    },
    success: AppId,
    error: AppError,
  }),
  Rpc.make('OpenAppInEditor', { payload: { id: AppId }, error: AppError }),
  /** Install on phone: serves the apps over HTTPS in the tailnet and answers the app's address there. */
  Rpc.make('InstallApp', { payload: { id: AppId }, success: Schema.String, error: AppError }),
) {}

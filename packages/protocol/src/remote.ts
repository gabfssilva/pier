import { Schema } from 'effect'
import { Rpc, RpcGroup } from 'effect/rpc'

/** The steps of connecting a remote, in order: reach it, install or update pi and pier, start its host, tunnel to it. */
export const RemoteStep = Schema.Literals(['connect', 'pi', 'pier', 'start', 'tunnel'])
export type RemoteStep = typeof RemoteStep.Type

export const RemoteState = Schema.TaggedUnion({
  /** Working on `step`. */
  Connecting: { step: RemoteStep },
  /** The remote's host answers at `url` on this machine, through the tunnel. */
  Connected: { url: Schema.String, token: Schema.String, version: Schema.String },
  /** `step` failed; pier tries again on its own after a while. */
  Failed: { step: RemoteStep, message: Schema.String },
})
export type RemoteState = typeof RemoteState.Type

/** A machine pier reaches over SSH, by its host alias in the SSH config. */
export const Remote = Schema.Struct({ alias: Schema.String, state: RemoteState })
export type Remote = typeof Remote.Type

export const Remotes = Schema.Struct({
  /** The SSH config's host aliases that aren't remotes yet. */
  hosts: Schema.Array(Schema.String),
  remotes: Schema.Array(Remote),
})
export type Remotes = typeof Remotes.Type

export class RemoteError extends Schema.TaggedError<RemoteError>()('RemoteError', {
  message: Schema.String,
}) {}

/** Remote machines reached over an SSH tunnel. */
export class RemoteRpcs extends RpcGroup.make(
  Rpc.make('WatchRemotes', { success: Remotes, stream: true }),
  /** Adds the machine at an SSH host alias, or connects it again: pi, the pier package, its host, then a tunnel. */
  Rpc.make('AddRemote', { payload: { alias: Schema.String }, error: RemoteError }),
  /** Closes the tunnel and forgets the remote; its host keeps running there. */
  Rpc.make('RemoveRemote', { payload: { alias: Schema.String }, error: RemoteError }),
) {}

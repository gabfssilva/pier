import { PiError } from '@pier/protocol'
import { Effect } from 'effect'
import { run } from './command.ts'

/** Runs a shell command in a new Terminal window. */
export const openTerminal = Effect.fn('openTerminal')(function* (command: string) {
  const script = `tell application "Terminal"\n  activate\n  do script "${command.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"\nend tell`
  const output = yield* run('osascript', ['-e', script]).pipe(
    Effect.mapError((cause) => new PiError({ message: `Could not open Terminal: ${cause.message}` })),
  )
  if (output.code !== 0) return yield* new PiError({ message: output.stderr.trim() || 'Could not open Terminal' })
})

export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`
}

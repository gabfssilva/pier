import { useAtomMount } from '@effect/atom-react'
import { builtinBridgeAtom, shellCdp } from '../../state/preview.ts'
import { runBuiltin } from './builtinPool.ts'

/** Lets pi drive the built-in browser while a desktop window is open; renders nothing. */
export function BuiltinBridge() {
  return shellCdp() === null ? null : <Mounted />
}

function Mounted() {
  useAtomMount(builtinBridgeAtom(runBuiltin))
  return null
}

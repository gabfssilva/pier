import { Inter_400Regular, Inter_500Medium, Inter_600SemiBold } from '@expo-google-fonts/inter'
import { Effect } from 'effect'
import { Atom } from 'effect/reactivity'
import { Asset } from 'expo-asset'

const WEIGHTS = [
  ['400', Inter_400Regular],
  ['500', Inter_500Medium],
  ['600', Inter_600SemiBold],
] as const

/** Inter from the app bundle, under the family name the stylesheet uses, so the window looks the same offline. */
export const interAtom = Atom.make(
  Effect.forEach(
    WEIGHTS,
    ([weight, font]) =>
      Effect.promise(async () => {
        const face = new FontFace('Inter', `url(${Asset.fromModule(font).uri})`, { weight, style: 'normal' })
        document.fonts.add(await face.load())
      }),
    { concurrency: 'unbounded', discard: true },
  ),
)

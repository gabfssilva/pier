// `@pier/app`: what pier bundles with every app. It mounts the app's page and calls the app API on the app's own
// server, the only place the sandboxed page can reach.
import '../../design/tokens.css'
import '../../design/bundle.css'
import './page.css'
import { AppAnswer, type AppArgs, type AppMethod, type AppResult, AppResults } from '@pier/protocol/appApi'
import { Option, Schema } from 'effect'
import { type ComponentType, useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'

/** Renders the app's page; pier calls it with the default export of `App.tsx`. */
export function mount(App: ComponentType) {
  const root = document.getElementById('root')
  if (root === null) throw new Error('The page has no #root')
  createRoot(root).render(<App />)
  if ('serviceWorker' in navigator && window.isSecureContext && window.top === window) {
    void navigator.serviceWorker.register('sw.js').catch(() => undefined)
  }
}

/** Calls a method of the app API; it fails when `app.json` does not grant the method or pier answers an error. */
export async function call<M extends AppMethod>(method: M, args: AppArgs<M>): Promise<AppResult<M>> {
  const response = await fetch('api', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ method, args }),
  })
  const answer = decodeAnswer(await response.text())
  if (answer === null) throw new Error(`pier answered ${response.status}`)
  if (!answer.ok) throw new Error(answer.error)
  return decodeResult(method, answer.result)
}

function decodeResult<M extends AppMethod>(method: M, value: unknown): AppResult<M> {
  const schema: Schema.Decoder<AppResult<M>> = AppResults[method]
  return Schema.decodeUnknownSync(schema)(value)
}

const decodeAnswerOption = Schema.decodeUnknownOption(Schema.fromJsonString(AppAnswer))

function decodeAnswer(text: string): AppAnswer | null {
  return Option.getOrNull(decodeAnswerOption(text))
}

export type Call<A> = {
  readonly data: A | null
  readonly error: string | null
  readonly loading: boolean
  readonly refresh: () => void
}

/** Calls a method when the component mounts and whenever its arguments change; `every` asks again on an interval. */
export function useCall<M extends AppMethod>(
  method: M,
  args: AppArgs<M>,
  options: { readonly every?: number } = {},
): Call<AppResult<M>> {
  const [state, setState] = useState<{ readonly data: AppResult<M> | null; readonly error: string | null }>({
    data: null,
    error: null,
  })
  const [loading, setLoading] = useState(true)
  const [tick, setTick] = useState(0)
  const key = JSON.stringify(args)
  const refresh = useCallback(() => setTick((value) => value + 1), [])

  // `key` stands for `args`, which is a new object each render.
  useEffect(() => {
    let live = true
    setLoading(true)
    call(method, args)
      .then(
        (data) => {
          if (live) setState({ data, error: null })
        },
        (error: unknown) => {
          if (live) setState((previous) => ({ data: previous.data, error: messageOf(error) }))
        },
      )
      .finally(() => {
        if (live) setLoading(false)
      })
    return () => {
      live = false
    }
  }, [method, key, tick])

  useEffect(() => {
    if (options.every === undefined) return
    const timer = setInterval(refresh, Math.max(1000, options.every))
    return () => clearInterval(timer)
  }, [options.every, refresh])

  return { ...state, loading, refresh }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

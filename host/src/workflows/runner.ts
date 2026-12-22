// Runs one workflow file in its own process, under bun or Node (≥ 23.6, which strips types itself), so a workflow
// cannot block or crash the host and stopping a run is ending this process. `describe <file>` reports the file's
// exports; `run <file>` also waits for the host's `Start` and runs the default export. The protocol is in `wire.ts`.
// The workflow API is a Promise API, since it is what workflow files are written against.
import { execFile } from 'node:child_process'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import { Option, Result, Schema } from 'effect'
import type { AskOptions, StepContext, ThreadOptions, ThreadResult, WorkflowContext } from './api.ts'
import type { HostMessage, RunnerMessage } from './wire.ts'
import { decodeHostLine, Exports } from './wire.ts'

type Start = Extract<HostMessage, { readonly _tag: 'Start' }>
type Reply = Exclude<HostMessage, { readonly _tag: 'Start' | 'ThreadStarted' }>

const [mode, file] = process.argv.slice(2)

// stdout carries the protocol, so what the workflow logs goes to stderr, where the host keeps the tail for errors.
console.log = console.error
console.info = console.error
console.debug = console.error

/** Replies the host owes, by request id. */
const pending = new Map<string, (reply: Reply) => void>()
/** Thread ids by request, which the host reports before the thread's run ends. */
const started = new Map<string, string>()
let counter = 0
let failedStep: string | null = null

main().then(
  () => process.exit(0),
  (cause) => {
    send({ _tag: 'Failed', error: messageOf(cause), step: failedStep })
    process.exit(1)
  },
)

async function main(): Promise<void> {
  if (file === undefined || (mode !== 'describe' && mode !== 'run'))
    throw new Error('usage: runner.ts describe|run <file>')
  const module: unknown = await import(pathToFileURL(file).href)
  if (typeof module !== 'object' || module === null) throw new Error(`${file} is not a module`)
  const exports = Schema.decodeUnknownResult(Exports)(
    Object.fromEntries(
      ['steps', 'budget', 'concurrency'].flatMap((name) => {
        const value = exportOf(module, name)
        return value === undefined ? [] : [[name, value]]
      }),
    ),
  )
  if (Result.isFailure(exports)) throw new Error(`Invalid exports: ${exports.failure.message}`)
  send({ _tag: 'Describe', exports: exports.success })
  const run = exportOf(module, 'default')
  if (typeof run !== 'function') throw new Error('The file has no default export to run')
  if (mode === 'describe') return
  const summary: unknown = await run(context(await listen()))
  send({ _tag: 'Done', summary: summary === undefined || summary === null ? null : String(summary) })
}

/** Reads the host's messages; resolves with `Start` and routes every later reply to its request. */
function listen(): Promise<Start> {
  return new Promise((resolve) => {
    createInterface({ input: process.stdin }).on('line', (line) => {
      const decoded = decodeHostLine(line)
      if (Option.isNone(decoded)) return
      const message = decoded.value
      switch (message._tag) {
        case 'Start':
          return resolve(message)
        case 'ThreadStarted':
          started.set(message.id, message.threadId)
          return
        default: {
          const waiting = pending.get(message.id)
          pending.delete(message.id)
          waiting?.(message)
        }
      }
    })
  })
}

function context(start: Start): WorkflowContext {
  function stepContext(title: string): StepContext {
    return {
      async thread(label: string, options: ThreadOptions): Promise<ThreadResult> {
        const ended = await request((id) => ({
          _tag: 'Thread',
          id,
          step: title,
          label,
          prompt: options.prompt,
          model: options.model ?? null,
          level: options.level ?? null,
          permission: options.permission ?? null,
          cwd: options.cwd ?? null,
          working: options.working ?? null,
        }))
        if (ended._tag !== 'ThreadEnded') throw new Error(`The host answered a thread with ${ended._tag}`)
        if (ended.error !== null) throw new Error(`${label}: ${ended.error}`)
        return {
          threadId: started.get(ended.id) ?? '',
          text: ended.text,
          mark: (text, tone) => send({ _tag: 'Mark', id: ended.id, text, tone: tone ?? null }),
        }
      },
      note: (text) => send({ _tag: 'StepNote', title, text }),
    }
  }

  return {
    event: start.event,
    cwd: start.cwd,
    project: start.project,
    async step(title, body) {
      send({ _tag: 'StepStart', title })
      try {
        const result = await body(stepContext(title))
        send({ _tag: 'StepEnd', title, error: null })
        return result
      } catch (cause) {
        failedStep ??= title
        send({ _tag: 'StepEnd', title, error: messageOf(cause) })
        throw cause
      }
    },
    async ask(title: string, options: AskOptions = {}) {
      const answer = await request((id) => ({
        _tag: 'Ask',
        id,
        title,
        detail: options.detail ?? null,
        approve: options.approve ?? 'Approve',
        skip: options.skip ?? 'Skip',
      }))
      return answer._tag === 'Answer' && answer.approved
    },
    sh: (command, options = {}) =>
      new Promise((resolve, reject) => {
        execFile(
          '/bin/sh',
          ['-c', command],
          { cwd: options.cwd ?? start.cwd, maxBuffer: 64 * 1024 * 1024 },
          (error, stdout, stderr) => {
            if (error === null) resolve(stdout)
            else reject(new Error(stderr.trim() === '' ? error.message : stderr.trim()))
          },
        )
      }),
  }
}

function request(message: (id: string) => RunnerMessage): Promise<Reply> {
  counter += 1
  const id = `r${counter}`
  return new Promise((resolve) => {
    pending.set(id, resolve)
    send(message(id))
  })
}

function send(message: RunnerMessage) {
  process.stdout.write(`${JSON.stringify({ pier: message })}\n`)
}

function exportOf(module: object, name: string): unknown {
  return Reflect.get(module, name)
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

import type { BadgeTone, PermissionMode, ThinkingLevel } from '@pier/protocol'
import type { DeclaredBudget, DeclaredStep, WorkflowEvent } from './wire.ts'

// The API of a workflow file, `<project>/.pi/workflows/<name>.ts`:
//
//   export const steps = [{ title: 'Review', threads: true }, { ask: 'Post review to the PR?' }]
//   export const budget = { minutes: 30, tokens: 200_000 }
//   export const concurrency = 2
//   export default async function (wf: WorkflowContext) { … return '2 confirmed' }
//
// The default export runs the workflow; what it returns is the run's line in the history. `steps` lays out the run
// before it reaches them; steps the code never reaches end as skipped, and steps it runs that `steps` does not list are
// added in order.

export type { DeclaredBudget, DeclaredStep, WorkflowEvent }

export type WorkflowContext = {
  /** What started the run. */
  readonly event: WorkflowEvent
  /** The folder the run works in: the project, or the folder of the thread a command was typed in. */
  readonly cwd: string
  readonly project: string
  /** Runs `body` as the step `title`; a step that throws fails the run unless the workflow catches it. */
  step<T>(title: string, body: (step: StepContext) => Promise<T> | T): Promise<T>
  /** Waits for the user to approve or skip; true when approved. */
  ask(title: string, options?: AskOptions): Promise<boolean>
  /** Runs a shell command in `cwd` and returns its standard output; it throws when the command fails. */
  sh(command: string, options?: { readonly cwd?: string }): Promise<string>
}

export type StepContext = {
  /** Starts a thread as a row of the step and waits for its run to end; it throws when the run fails. */
  thread(label: string, options: ThreadOptions): Promise<ThreadResult>
  /** Replaces the line under the step's title. */
  note(text: string): void
}

export type ThreadOptions = {
  readonly prompt: string
  /** `provider/id`; the thread starts on pi's default model otherwise, and `pier/auto` routes it as a trigger's run. */
  readonly model?: string
  readonly level?: ThinkingLevel
  /** `ask` unless set. */
  readonly permission?: PermissionMode
  readonly cwd?: string
  /** What the row says while the thread works: `Reviewing`. */
  readonly working?: string
}

export type ThreadResult = {
  readonly threadId: string
  /** The thread's answer: the text of its last response. */
  readonly text: string
  /** Shows the row's outcome: a note on its right, or a badge when `tone` is given. */
  mark(text: string, tone?: BadgeTone): void
}

export type AskOptions = {
  readonly detail?: string
  readonly approve?: string
  readonly skip?: string
}

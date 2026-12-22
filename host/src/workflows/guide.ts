import { join } from 'node:path'
import { ThreadGuide } from '@pier/protocol'
import { Schema } from 'effect'
import { TRIGGERS_FILE, WORKFLOWS_DIR } from './definitions.ts'

// What pi needs to write pier's workflows and triggers without reading pier's source. A thread started from the
// Workflows or Triggers page gets it in its system prompt: the host passes `--pier-guide`, and the pier extension
// records it in the session so it holds when pi starts again on the file.

export const GUIDE_FLAG = 'pier-guide'
export const GUIDE_ENTRY = 'pier-guide'
/** The system prompt section that carries the guide. */
export const GUIDE_SECTION = 'pier_automation'

export const GuideData = Schema.Struct({ guide: ThreadGuide })
export type GuideData = typeof GuideData.Type

export const EXAMPLE_WORKFLOW_NAME = 'release-notes'

/** A workflow that uses each part of the API; the guide shows it, and a test runs it through the describe runner. */
export const EXAMPLE_WORKFLOW = String.raw`import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export const steps = [
  { title: 'Collect' },
  { title: 'Draft', threads: true },
  { ask: 'Add the notes to CHANGELOG.md?' },
]

export const budget = { minutes: 15 }

export default async function (wf) {
  const tag = (await wf.sh('git describe --tags --abbrev=0 2>/dev/null || true')).trim()
  const log = await wf.step('Collect', async (step) => {
    const commits = await wf.sh(tag === '' ? 'git log --oneline' : 'git log --oneline ' + tag + '..HEAD')
    step.note(commits.split('\n').filter(Boolean).length + ' commits since ' + (tag || 'the first one'))
    return commits
  })
  if (log.trim() === '') return 'Nothing to release'

  const notes = await wf.step('Draft', async (step) => {
    const thread = await step.thread('Release notes', {
      prompt: 'Without using tools, write release notes for these commits as a short Markdown list. Reply with the list only.\n\n' + log,
      working: 'Writing',
    })
    thread.mark('Drafted')
    return thread.text
  })

  if (!(await wf.ask('Add the notes to CHANGELOG.md?', { detail: notes }))) return 'Notes not saved'
  const file = join(wf.cwd, 'CHANGELOG.md')
  const current = await readFile(file, 'utf8').catch(() => '')
  await writeFile(file, '## Unreleased\n\n' + notes.trim() + '\n\n' + current)
  return 'CHANGELOG.md updated'
}
`

export const EXAMPLE_TRIGGERS = `{
  "triggers": [
    { "name": "Release notes", "on": { "command": "/release-notes" }, "workflow": "${EXAMPLE_WORKFLOW_NAME}" },
    { "name": "Morning brief", "on": { "cron": "30 8 * * 1-5" }, "prompt": "List the open TODO comments in this project." }
  ]
}
`

const FENCE = '```'

const INTRO: Record<ThreadGuide, readonly string[]> = {
  workflow: [
    "The user started this thread from pier's Workflows page. Their message describes a workflow: create it in the project.",
    'A workflow runs only when a trigger starts it. When the message says when or on what it runs, also add a trigger that starts the workflow by its name (`"workflow": "<name>"`), not a prompt that repeats its work.',
  ],
  trigger: [
    "The user started this thread from pier's Triggers page. Their message describes a trigger: add it to the project.",
    'Give it a `prompt` by default: the thread it starts has the tools of pi and does the task itself. Write a workflow for it to start only when the user asks for one or the work is several steps that must run in order.',
  ],
}

const BODY: readonly string[] = [
  'pier, the desktop app the user runs pi in, watches these files and lists what they define as soon as they are saved. Everything needed to write them is below; do not look for pier on disk.',
  '',
  '## Workflows',
  '',
  `A workflow is a TypeScript module at \`${WORKFLOWS_DIR}/<name>.ts\`, with a kebab-case name; triggers refer to it by that name. pier runs it in a process of its own with bun or Node, which strip types without checking them, so the file must stand alone: no imports from pier, and only \`node:\` modules when it needs any.`,
  '',
  'Exports:',
  '- `export default async function (wf) { ... }`, required. It runs the workflow; the string it returns is the line of the run in its history.',
  '- `export const steps = [...]`, optional. It lays out the run before it starts: `{ title, detail?, threads? }` for a step (`threads: true` when it starts threads) or `{ ask, detail? }` for a question. Run each of them with `wf.step` or `wf.ask` under the same title; a step the run never reaches ends as skipped.',
  '- `export const budget = { minutes?, tokens? }`, optional limits for one run.',
  '- `export const concurrency = 2`, optional: how many threads of a run work at once.',
  '',
  'The `wf` argument:',
  '- `wf.step(title, async (step) => value)` runs a step and returns what its body returns. A step that throws fails the run unless the workflow catches it.',
  "- `step.thread(label, { prompt, model?, level?, permission?, cwd?, working? })` starts a pi thread as a row of the step, waits for its run to end and returns `{ threadId, text, mark(text, tone?) }`. `text` is its final answer. `model` is `provider/id` (pi's default model when left out), `level` one of off, minimal, low, medium, high, xhigh or max, `permission` `ask` (the default) or `auto`, and `working` what the row says while the thread works. The thread has the tools of pi, and under `ask` it waits for the user to approve each command or edit. `mark` shows the outcome of the row: a note, or a badge with `tone` neutral, working, needs, done or failed.",
  '- `step.note(text)` sets the line under the title of the step.',
  '- `wf.sh(command, { cwd? })` runs a shell command in `wf.cwd` and returns its standard output; it throws when the command fails.',
  '- `wf.ask(title, { detail?, approve?, skip? })` waits for the user to approve in pier and returns true when approved.',
  "- `wf.event` is what started the run: `{ _tag: 'Manual' }`, `{ _tag: 'Cron', scheduledAt }`, `{ _tag: 'Git', branch, remote, sha }`, `{ _tag: 'Webhook', name, body, headers }`, `{ _tag: 'File', path }`, `{ _tag: 'Settled', threadId, title, status }` or `{ _tag: 'Command', name, args, threadId }`.",
  '- `wf.cwd` is the folder the run works in and `wf.project` the project.',
  '',
  'Do deterministic work with `wf.sh` or `node:` modules, and give a thread only what needs a model, with everything it needs in its prompt. When a thread only has to write text from its prompt, say in the prompt that it must not use tools.',
  '',
  `Example, \`${WORKFLOWS_DIR}/${EXAMPLE_WORKFLOW_NAME}.ts\`:`,
  '',
  `${FENCE}ts`,
  EXAMPLE_WORKFLOW.trimEnd(),
  FENCE,
  '',
  '## Triggers',
  '',
  `Triggers live in \`${TRIGGERS_FILE}\`, an object with a \`triggers\` array. Keep the triggers already there when you add one. Each trigger has:`,
  '- `name`, unique in the file.',
  '- `on`, exactly one of:',
  '  - `{ "cron": "0 9 * * 1-5", "timezone"?: "Area/City" }`: a five-field cron, in the timezone of the Mac unless set.',
  '  - `{ "git": "push" }`: after a push from this project.',
  '  - `{ "webhook": "name" }`: a POST to the URL pier shows for the trigger; the body reaches the prompt or `wf.event`.',
  '  - `{ "file": "docs/**/*.md" }`: a file matching the glob, relative to the project, changes.',
  '  - `{ "event": "settled" }`: a thread in this project finishes its work.',
  '  - `{ "command": "/name" }`: the user types `/name` in a thread.',
  '- what it starts, exactly one of:',
  '  - `"prompt": "..."`: a new thread with that prompt, with optional `"model": "provider/id"`, `"level"` and `"permission": "ask" | "auto"`.',
  `  - \`"workflow": "<name>"\`: the workflow \`${WORKFLOWS_DIR}/<name>.ts\` of this project.`,
  '- optional `"budget": { "minutes"?, "tokens"?, "turns"? }`, `"missedRuns": "skip" | "wake"` (cron runs missed while the Mac slept: skipped, or run once on wake) and `"loopGuard": false` to let a trigger fire on its own runs.',
  '',
  'Example:',
  '',
  `${FENCE}json`,
  EXAMPLE_TRIGGERS.trimEnd(),
  FENCE,
  '',
  '## When done',
  '',
  'Write the files, then say in one or two sentences what you created and when it runs. Do not run the workflow or the prompt yourself: the user runs them from pier with Run now.',
]

/** The system prompt section of a thread started in `project` to create a workflow or a trigger. */
export function guideText(guide: ThreadGuide, project: string): string {
  const files = `The project is \`${project}\`, the folder this thread works in. Workflows go in \`${join(project, WORKFLOWS_DIR)}/<name>.ts\` and triggers in \`${join(project, TRIGGERS_FILE)}\`; create the folder when it is missing.`
  return [...INTRO[guide], files, '', ...BODY].join('\n')
}

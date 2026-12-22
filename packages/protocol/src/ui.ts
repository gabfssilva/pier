import { Schema } from 'effect'

// The `@pi/ui` blocks: what the model sends with the `show` tool and what pier draws natively in the thread, in the
// Preview tab and in apps. Blocks are data, never code; code runs only in MCP Apps and custom apps, both sandboxed.

/** The run states a block row can be in; the same five a thread has. */
export const UiStatus = Schema.Literals(['done', 'working', 'needs-you', 'failed', 'queued']).annotate({
  description: 'done, working, needs-you (waits on the user), failed or queued.',
})
export type UiStatus = typeof UiStatus.Type

const Title = Schema.optionalKey(Schema.String.annotate({ description: 'The heading of the block.' }))
const Label = Schema.String.annotate({ description: 'Plain text; `backticks` set code in monospace.' })

export const StepsBlock = Schema.Struct({
  type: Schema.Literal('steps'),
  title: Title,
  items: Schema.Array(
    Schema.Struct({
      label: Label,
      status: UiStatus,
      meta: Schema.optionalKey(
        Schema.String.annotate({ description: 'Short text at the right end: a duration, `Approval`.' }),
      ),
    }),
  ),
}).annotate({ description: 'A checklist of steps on a rail, each with its state; the header counts the done ones.' })

export const MatrixBlock = Schema.Struct({
  type: Schema.Literal('matrix'),
  title: Title,
  corner: Schema.optionalKey(Schema.String.annotate({ description: 'The label over the row labels: `Python`.' })),
  columns: Schema.Array(Schema.String),
  rows: Schema.Array(
    Schema.Struct({
      label: Schema.String,
      cells: Schema.Array(UiStatus).annotate({ description: 'One state per column.' }),
    }),
  ),
}).annotate({ description: 'A grid of states, such as a test matrix of operating systems by versions.' })

export const ChangesBlock = Schema.Struct({
  type: Schema.Literal('changes'),
  title: Title,
  files: Schema.Array(Schema.Struct({ path: Schema.String, added: Schema.Number, removed: Schema.Number })),
}).annotate({ description: 'Files with the lines each added and removed; the header sums them.' })

export const BarsBlock = Schema.Struct({
  type: Schema.Literal('bars'),
  title: Title,
  subtitle: Schema.optionalKey(Schema.String),
  items: Schema.Array(
    Schema.Struct({
      label: Schema.String,
      value: Schema.Number.annotate({ description: 'Sets the length of the bar.' }),
      display: Schema.optionalKey(
        Schema.String.annotate({ description: 'The value as it reads at the end of the bar: `9m 02s`.' }),
      ),
    }),
  ),
}).annotate({ description: 'A horizontal bar chart; the largest value stands out.' })

export const ListBlock = Schema.Struct({
  type: Schema.Literal('list'),
  title: Title,
  items: Schema.Array(
    Schema.Struct({
      label: Label,
      status: Schema.optionalKey(UiStatus),
      badge: Schema.optionalKey(
        Schema.String.annotate({ description: 'A word at the right end; its colour follows the status.' }),
      ),
    }),
  ),
  empty: Schema.optionalKey(Schema.String.annotate({ description: 'What the list says when it has no items.' })),
}).annotate({ description: 'Rows of things with a state, such as open blockers.' })

export const TableBlock = Schema.Struct({
  type: Schema.Literal('table'),
  title: Title,
  columns: Schema.Array(Schema.String),
  rows: Schema.Array(Schema.Array(Schema.String)),
}).annotate({ description: 'A table of text cells.' })

export const StatsBlock = Schema.Struct({
  type: Schema.Literal('stats'),
  title: Title,
  items: Schema.Array(
    Schema.Struct({
      label: Schema.String,
      value: Schema.String,
      note: Schema.optionalKey(Schema.String.annotate({ description: 'A line under the value: `+12% this week`.' })),
    }),
  ),
}).annotate({ description: 'A row of numbers with their labels.' })

export const TextBlock = Schema.Struct({
  type: Schema.Literal('text'),
  text: Schema.String.annotate({ description: 'Markdown.' }),
}).annotate({ description: 'A paragraph of Markdown.' })

/** A block that holds no other blocks. */
export const LeafBlock = Schema.Union([
  StepsBlock,
  MatrixBlock,
  ChangesBlock,
  BarsBlock,
  ListBlock,
  TableBlock,
  StatsBlock,
  TextBlock,
])
export type LeafBlock = typeof LeafBlock.Type

export const ColumnsBlock = Schema.Struct({
  type: Schema.Literal('columns'),
  blocks: Schema.Array(LeafBlock),
}).annotate({ description: 'Two blocks or more side by side.' })

export const Block = Schema.Union([LeafBlock, ColumnsBlock])
export type Block = typeof Block.Type

/** Where a view shows: in the reading column, or in the Preview tab beside it. */
export const ViewPlace = Schema.Literals(['inline', 'preview'])
export type ViewPlace = typeof ViewPlace.Type

/** What the `show` tool takes, and what a Tool step of it carries. */
export const View = Schema.Struct({
  id: Schema.optionalKey(
    Schema.String.annotate({
      description:
        'Name the view to update it later: showing a view with the id of an earlier one replaces that one where it is.',
    }),
  ),
  title: Schema.optionalKey(
    Schema.String.annotate({ description: 'A titled view reads as a figure the user can open in Preview or save.' }),
  ),
  subtitle: Schema.optionalKey(Schema.String),
  where: Schema.optionalKey(
    ViewPlace.annotate({
      description:
        'inline (the default) shows it in the thread; preview shows it in the Preview tab beside the thread.',
    }),
  ),
  blocks: Schema.Array(Block),
})
export type View = typeof View.Type

/** pi's name of the `show` tool of the pier server. */
export const SHOW_TOOL = 'pier_show'

/** The tool that asks the user a question in the thread. */
export const ASK_TOOL = 'pier_ask'
/** How `pier_ask` reports the answer to the model; the thread reads the line after it back from the result. */
export const ASK_CHOSE = 'The user chose: '
export const ASK_ANSWERED = 'The user answered: '
export const ASK_SKIPPED = 'The user skipped the question.'

import { Schema } from 'effect'
import { Rpc, RpcGroup } from 'effect/rpc'
import { ThreadId } from './model.ts'

/**
 * Something the Preview tab shows in its one frame viewer and pi drives with its tools. `id` stays the same across
 * discoveries. Other kinds of content (generated views, app previews) join as further cases.
 */
export const PreviewTarget = Schema.TaggedUnion({
  /** The native webview inside the pier window, one per thread. */
  /** `profile` names the thread's project; each project's built-in browser keeps its own cookies and storage. */
  Builtin: { id: Schema.String, profile: Schema.String },
  /** A Chromium-family browser installed on the Mac, driven over the DevTools protocol. */
  Chromium: {
    id: Schema.String,
    name: Schema.String,
    /** The profile pier gives it, or null when the browser only runs with the user's own (Arc). */
    profile: Schema.NullOr(Schema.String),
  },
  /** Safari, driven over WebDriver; it runs automation in a window of its own. */
  Safari: { id: Schema.String },
  /** An iOS simulator, driven with simctl and AXe. */
  Simulator: { id: Schema.String, name: Schema.String, udid: Schema.String },
  /** An Android emulator or device, driven with adb. `serial` is null while the emulator is off. */
  Android: {
    id: Schema.String,
    name: Schema.String,
    serial: Schema.NullOr(Schema.String),
    avd: Schema.NullOr(Schema.String),
  },
})
export type PreviewTarget = typeof PreviewTarget.Type

/** The name of a target, as the Preview tab, pi's tools and their messages give it. */
export function targetLabel(target: PreviewTarget): string {
  switch (target._tag) {
    case 'Builtin':
      return 'In-app browser'
    case 'Safari':
      return 'Safari'
    case 'Chromium':
    case 'Simulator':
    case 'Android':
      return target.name
  }
}

/** Who holds a target: pi while a run uses it, or the user after Take control. */
export const Holder = Schema.Literals(['agent', 'user'])
export type Holder = typeof Holder.Type

export const PageInfo = Schema.Struct({
  url: Schema.String,
  title: Schema.String,
  loading: Schema.Boolean,
})
export type PageInfo = typeof PageInfo.Type

/** Whether a target is running, for this thread. */
export const TargetState = Schema.TaggedUnion({
  Off: {},
  /** Booting a device or opening a browser. */
  Starting: {},
  On: {
    /** The page a browser shows; null for devices. */
    page: Schema.NullOr(PageInfo),
    /** The app file last installed on a device, such as `gradientmail.apk`. */
    app: Schema.NullOr(Schema.String),
  },
  Failed: { message: Schema.String },
})
export type TargetState = typeof TargetState.Type

/** A program a target needs for input and reading its screen, such as AXe for iOS simulators, that is missing. */
export const ToolSetup = Schema.TaggedUnion({
  /** pier installs it with Homebrew. */
  Installable: { tool: Schema.String },
  /** Homebrew is missing; `command` installs it, after which pier installs the tool. */
  Manual: { tool: Schema.String, command: Schema.String },
  /** `step` is what the installer is doing, such as `Downloading`. */
  Installing: { tool: Schema.String, step: Schema.String },
  Failed: { tool: Schema.String, message: Schema.String },
})
export type ToolSetup = typeof ToolSetup.Type

export const TargetView = Schema.Struct({
  target: PreviewTarget,
  holder: Schema.NullOr(Holder),
  state: TargetState,
  /** What the target still needs before it takes input; null when nothing. */
  setup: Schema.NullOr(ToolSetup),
})
export type TargetView = typeof TargetView.Type

/** The Preview tab of a thread. */
export const PreviewState = Schema.Struct({
  targets: Schema.Array(TargetView),
  /** The id of the target the frame viewer shows. */
  selected: Schema.NullOr(Schema.String),
})
export type PreviewState = typeof PreviewState.Type

/** One picture of a target's screen or page. */
export const Frame = Schema.Struct({
  /** Base64 of the image. */
  data: Schema.String,
  mimeType: Schema.String,
  width: Schema.Number,
  height: Schema.Number,
})
export type Frame = typeof Frame.Type

/** A point in a frame, each coordinate a fraction of its width or height. */
export const FramePoint = Schema.Struct({ x: Schema.Number, y: Schema.Number })
export type FramePoint = typeof FramePoint.Type

/** What the user does on a frame, forwarded to the target. */
export const UserInput = Schema.TaggedUnion({
  Tap: { at: FramePoint },
  Drag: { from: FramePoint, to: FramePoint },
  /** `dx` and `dy` are fractions of the frame's width and height. */
  Scroll: { at: FramePoint, dx: Schema.Number, dy: Schema.Number },
  Key: { key: Schema.String },
  Text: { text: Schema.String },
})
export type UserInput = typeof UserInput.Type

export const Point = Schema.Struct({ x: Schema.Number, y: Schema.Number })
export type Point = typeof Point.Type

/** Where on a page or screen an action lands. Points are in the coordinates of the last screenshot pi took. */
export const Locator = Schema.TaggedUnion({
  /** A reference such as `e12` from the last read. */
  Ref: { ref: Schema.String },
  Selector: { selector: Schema.String },
  /** The first element whose label or visible text contains it. */
  Text: { text: Schema.String },
  Point: { x: Schema.Number, y: Schema.Number },
})
export type Locator = typeof Locator.Type

export const TabsOp = Schema.Struct({
  open: Schema.NullOr(Schema.String),
  select: Schema.NullOr(Schema.Number),
  close: Schema.NullOr(Schema.Number),
})
export type TabsOp = typeof TabsOp.Type

export const BrowserAction = Schema.TaggedUnion({
  Navigate: { url: Schema.String },
  History: { go: Schema.Literals(['back', 'forward', 'reload']) },
  Read: {},
  Click: { at: Locator },
  Type: { at: Schema.NullOr(Locator), text: Schema.String, clear: Schema.Boolean, submit: Schema.Boolean },
  Press: { key: Schema.String },
  Scroll: { at: Schema.NullOr(Locator), dy: Schema.Number },
  Screenshot: {},
  Evaluate: { expression: Schema.String },
  Tabs: { op: TabsOp },
})
export type BrowserAction = typeof BrowserAction.Type

export const DeviceButton = Schema.Literals(['home', 'back', 'lock', 'enter', 'delete'])
export type DeviceButton = typeof DeviceButton.Type

export const DeviceAction = Schema.TaggedUnion({
  Install: { path: Schema.String },
  Open: { app: Schema.NullOr(Schema.String), url: Schema.NullOr(Schema.String) },
  Tap: { at: Locator },
  Type: { text: Schema.String },
  Swipe: { from: Point, to: Point, durationMs: Schema.Number },
  Press: { button: DeviceButton },
  Read: {},
  Screenshot: {},
})
export type DeviceAction = typeof DeviceAction.Type

/** A call of one of pi's preview tools. `target` names a target by id or name; null picks the thread's own. */
export const AgentCall = Schema.TaggedUnion({
  Browser: { target: Schema.NullOr(Schema.String), action: BrowserAction },
  Device: { target: Schema.NullOr(Schema.String), action: DeviceAction },
})
export type AgentCall = typeof AgentCall.Type

export const Image = Schema.Struct({ data: Schema.String, mimeType: Schema.String })
export type Image = typeof Image.Type

/** What a call reports while it runs, then its result. */
export const AgentEvent = Schema.TaggedUnion({
  Progress: { text: Schema.String },
  /** `target` is the label of the target the call ran on, such as `In-app browser` or `iPhone 17 Pro`. */
  Done: { text: Schema.String, image: Schema.NullOr(Image), target: Schema.String },
})
export type AgentEvent = typeof AgentEvent.Type

/** What the host asks of the built-in browser, which lives in the pier window. */
export const BuiltinCommand = Schema.TaggedUnion({
  /** A DevTools protocol command for the thread's current tab, opening the browser when it has none. */
  Cdp: { method: Schema.String, params: Schema.Json },
  /** Opens, selects or closes a tab, then answers with the tabs. */
  Tabs: { op: TabsOp },
})
export type BuiltinCommand = typeof BuiltinCommand.Type

/** `profile` is the Builtin target's. */
export const BuiltinRequest = Schema.Struct({
  id: Schema.String,
  threadId: ThreadId,
  profile: Schema.String,
  command: BuiltinCommand,
})
export type BuiltinRequest = typeof BuiltinRequest.Type

export const BuiltinTab = Schema.Struct({ url: Schema.String, title: Schema.String, active: Schema.Boolean })
export type BuiltinTab = typeof BuiltinTab.Type

export const BuiltinResult = Schema.TaggedUnion({
  /** A `Cdp` command's result. */
  Ok: { value: Schema.Json },
  Tabs: { tabs: Schema.Array(BuiltinTab) },
  Failed: { message: Schema.String },
})
export type BuiltinResult = typeof BuiltinResult.Type

/** A target could not be found, started or driven; `message` says why in words the user and pi can act on. */
export class PreviewError extends Schema.TaggedError<PreviewError>()('PreviewError', {
  message: Schema.String,
}) {}

/** Preview targets: browsers, simulators and devices (Browser board). */
export class PreviewRpcs extends RpcGroup.make(
  Rpc.make('WatchPreview', { payload: { threadId: ThreadId }, success: PreviewState, stream: true }),
  Rpc.make('SelectTarget', { payload: { threadId: ThreadId, target: Schema.String }, error: PreviewError }),
  Rpc.make('TakeControl', { payload: { threadId: ThreadId, target: Schema.String }, error: PreviewError }),
  Rpc.make('HandBack', { payload: { threadId: ThreadId, target: Schema.String }, error: PreviewError }),
  Rpc.make('WatchFrames', {
    payload: { threadId: ThreadId, target: Schema.String },
    success: Frame,
    error: PreviewError,
    stream: true,
  }),
  /** The size in CSS pixels the frame viewer gives a browser page, which the page is laid out to. */
  /** The viewer's size in CSS pixels and its device pixel ratio; a browser lays its page out to match. */
  Rpc.make('ResizeView', {
    payload: {
      threadId: ThreadId,
      target: Schema.String,
      width: Schema.Number,
      height: Schema.Number,
      scale: Schema.Number,
    },
    error: PreviewError,
  }),
  Rpc.make('SendInput', {
    payload: { threadId: ThreadId, target: Schema.String, input: UserInput },
    error: PreviewError,
  }),
  /** Installs what the target's `setup` names, then sends `retry`, the input that needed it. */
  Rpc.make('InstallTool', {
    payload: { threadId: ThreadId, target: Schema.String, retry: Schema.NullOr(UserInput) },
    error: PreviewError,
  }),
  /** A call of pi's browser and device tools, from the pier extension. */
  Rpc.make('RunAgentCall', {
    payload: { threadId: ThreadId, call: AgentCall },
    success: AgentEvent,
    error: PreviewError,
    stream: true,
  }),
  /** The pier window serves the built-in browser: it takes the host's requests here and answers with `BuiltinReply`. */
  Rpc.make('BuiltinBridge', { success: BuiltinRequest, stream: true }),
  Rpc.make('BuiltinReply', { payload: { id: Schema.String, result: BuiltinResult } }),
) {}

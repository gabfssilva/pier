import { isAbsolute, relative, resolve } from 'node:path'

// Ask first for codemode: the commands and edits a script will make are read from its source before it runs, and
// approved together as one batch. A call the script makes that the batch did not name is asked about when it runs.

/** What a gated call would do: `key` identifies it for grants, `label` shows it to the user. */
export type Subject = { readonly key: string; readonly label: string; readonly kind: 'command' | 'file' }

/**
 * A gated call written in a script. `literal` is the argument when the source spells it out; `pattern` matches the
 * arguments of a template literal, whose `${…}` parts are known only when the script runs.
 */
export type Site = {
  readonly kind: Subject['kind']
  readonly label: string
  readonly literal: string | null
  readonly pattern: RegExp
}

const GATED = { bash: 'command', edit: 'path', write: 'path' } as const satisfies Record<string, string>

/**
 * What a `${…}` of a template may stand for: no second command (no `;`, `&`, `|`, redirection or substitution), and no
 * `..` that leaves the folder the path names.
 */
const HOLE = {
  command: '[^;&|<>$`()\\n]*',
  file: '(?:(?!\\.\\.)[^\\n])*',
} as const satisfies Record<Subject['kind'], string>

/** What a gated tool call would do, or null for tools Ask first does not gate. Paths inside `cwd` show relative. */
export function subjectOf(tool: string, input: unknown, cwd: string): Subject | null {
  const value = argumentOf(tool, input)
  if (value === null) return null
  if (tool === 'bash') return { key: `bash:${value}`, label: value, kind: 'command' }
  const full = resolve(cwd, value)
  const inside = relative(cwd, full)
  const label = inside === '' || inside.startsWith('..') || isAbsolute(inside) ? full : inside
  return { key: `file:${full}`, label, kind: 'file' }
}

/** The gated calls a script writes out, and how many it builds in a way the source does not show. */
export function sitesOf(code: string): { readonly sites: readonly Site[]; readonly unknown: number } {
  const calls = [...code.matchAll(/tools\.(bash|edit|write)\s*\(\s*\{/g)]
  const found = calls.map((call) => {
    const tool = call[1] === 'bash' ? 'bash' : call[1] === 'edit' ? 'edit' : 'write'
    const field = GATED[tool]
    const rest = code.slice((call.index ?? 0) + call[0].length)
    const value = new RegExp(`^[^}]*?\\b${field}\\s*:\\s*(['"\`])`).exec(rest)
    if (value === null) return null
    const body = stringBody(rest.slice(value[0].length), value[1] ?? '"')
    // A string the script adds to, like `"wc -l " + path`, is built at run time.
    if (body === null || !/^\s*[,}]/.test(rest.slice(value[0].length + body.length + 1))) return null
    const kind: Subject['kind'] = tool === 'bash' ? 'command' : 'file'
    const parts = value[1] === '`' ? body.split(/\$\{[^}]*\}/) : [body]
    const text = parts.map((part) => unescaped(part))
    const literal = text.length === 1 ? (text[0] ?? '') : null
    return {
      kind,
      label: text.join('…'),
      literal,
      pattern: new RegExp(`^${text.map(escapeRegExp).join(HOLE[kind])}$`),
    } satisfies Site
  })
  const sites = found.flatMap((site) => (site === null ? [] : [site]))
  return { sites, unknown: found.length - sites.length }
}

/** Whether a call the script makes is one of the sites; a file's path is compared as the script wrote it. */
export function covers(site: Site, tool: string, input: unknown): boolean {
  const value = argumentOf(tool, input)
  if (value === null || site.kind !== (tool === 'bash' ? 'command' : 'file')) return false
  return site.literal === null ? site.pattern.test(value) : site.literal === value
}

/** The key a thread grant of a site is saved under. */
export function grantKey(site: Site, cwd: string): string {
  if (site.literal === null) return `pattern:${site.kind}:${site.pattern.source}`
  return site.kind === 'command' ? `bash:${site.literal}` : `file:${resolve(cwd, site.literal)}`
}

/** Whether saved thread grants allow a call. */
export function granted(grants: ReadonlySet<string>, tool: string, input: unknown, cwd: string): boolean {
  const subject = subjectOf(tool, input, cwd)
  const value = argumentOf(tool, input)
  if (subject === null || value === null) return true
  if (grants.has(subject.key)) return true
  const prefix = `pattern:${subject.kind}:`
  return [...grants].some((key) => key.startsWith(prefix) && new RegExp(key.slice(prefix.length)).test(value))
}

/** `Run 2 commands`, `Edit 1 file`, `Run 1 command, edit 2 files`. */
export function titleOf(kinds: readonly Subject['kind'][]): string {
  const count = (kind: Subject['kind']) => kinds.filter((candidate) => candidate === kind).length
  const text = [
    { verb: 'run', n: count('command'), noun: 'command' },
    { verb: 'edit', n: count('file'), noun: 'file' },
  ]
    .filter((part) => part.n > 0)
    .map((part) => `${part.verb} ${part.n} ${part.noun}${part.n === 1 ? '' : 's'}`)
    .join(', ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

function argumentOf(tool: string, input: unknown): string | null {
  if (tool !== 'bash' && tool !== 'edit' && tool !== 'write') return null
  if (typeof input !== 'object' || input === null) return null
  const value: unknown = Object.entries(input).find(([key]) => key === GATED[tool])?.[1]
  return typeof value === 'string' ? value : null
}

/** The source of a string literal up to its closing `quote`, or null when it does not close. */
function stringBody(source: string, quote: string): string | null {
  const match = new RegExp(`^((?:\\\\[\\s\\S]|(?!${quote === '`' ? '`' : quote})[^\\\\])*)${quote}`).exec(source)
  return match === null ? null : (match[1] ?? '')
}

const ESCAPES: Readonly<Record<string, string>> = { n: '\n', t: '\t', r: '\r' }

function unescaped(source: string): string {
  return source.replace(/\\(u[0-9a-fA-F]{4}|[\s\S])/g, (_, escaped: string) =>
    escaped.length === 5 ? String.fromCharCode(Number.parseInt(escaped.slice(1), 16)) : (ESCAPES[escaped] ?? escaped),
  )
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

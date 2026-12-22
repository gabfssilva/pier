import type { Locator } from '@pier/protocol'
import { Schema } from 'effect'

// The script pier runs inside browser pages, the same for every browser target. It numbers the elements a read shows
// (`data-pier-ref`), finds what an action points at, and counts the requests in flight so an action can wait for the
// page to settle. It is plain JavaScript because it runs in the page, not in the host.
const AGENT = String.raw`(() => {
  if (window.__pier) return
  const state = { inflight: 0, requests: 0, last: Date.now() }
  const touch = () => { state.last = Date.now() }
  const start = () => { state.inflight++; state.requests++; touch() }
  const end = () => { state.inflight = Math.max(0, state.inflight - 1); touch() }
  if (window.fetch) {
    const fetch = window.fetch
    window.fetch = function (...args) { start(); return fetch.apply(this, args).finally(end) }
  }
  const send = XMLHttpRequest.prototype.send
  XMLHttpRequest.prototype.send = function (...args) {
    start()
    this.addEventListener('loadend', end, { once: true })
    return send.apply(this, args)
  }
  new MutationObserver(touch).observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
  const INTERACTIVE = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=switch],[role=option],[role=textbox],[contenteditable=""],[contenteditable=true],[onclick]'
  let next = 0
  const clean = (text) => (text || '').replace(/\s+/g, ' ').trim()
  const shown = (el) => {
    const box = el.getBoundingClientRect()
    if (box.width === 0 && box.height === 0) return false
    const style = getComputedStyle(el)
    return style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0'
  }
  const labelOf = (el) => clean(el.getAttribute('aria-label') || (el.labels && el.labels[0] && el.labels[0].innerText) || el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('alt') || el.innerText || (el.tagName === 'INPUT' ? '' : el.value)).slice(0, 80)
  const roleOf = (el) => {
    const role = el.getAttribute('role')
    if (role) return role
    if (el.tagName === 'INPUT') return ['checkbox', 'radio'].includes(el.type) ? el.type : ['button', 'submit', 'reset', 'image'].includes(el.type) ? 'button' : 'textbox'
    return { A: 'link', BUTTON: 'button', SELECT: 'select', TEXTAREA: 'textbox', SUMMARY: 'button' }[el.tagName] || el.tagName.toLowerCase()
  }
  const refOf = (el) => {
    let ref = el.getAttribute('data-pier-ref')
    if (!ref) { ref = 'e' + ++next; el.setAttribute('data-pier-ref', ref) }
    return ref
  }
  const describe = (el) => {
    const role = roleOf(el)
    let line = '[' + refOf(el) + '] ' + role + ' "' + labelOf(el) + '"'
    if (role === 'textbox' || el.tagName === 'SELECT') line += ' value="' + clean(el.value).slice(0, 80) + '"'
    if ((role === 'checkbox' || role === 'radio') && el.checked) line += ' (checked)'
    if (el.disabled) line += ' (disabled)'
    if (el.tagName === 'A') line += ' -> ' + el.getAttribute('href')
    return line
  }
  const find = (kind, value) => {
    if (kind === 'Ref') return document.querySelector('[data-pier-ref="' + CSS.escape(value) + '"]')
    if (kind === 'Selector') return document.querySelector(value)
    const wanted = value.toLowerCase()
    const controls = [...document.querySelectorAll(INTERACTIVE)].filter(shown)
    const control = controls.find((el) => labelOf(el).toLowerCase().includes(wanted))
    if (control) return control
    const texts = [...document.body.querySelectorAll('*')].filter((el) => shown(el) && clean(el.innerText).toLowerCase().includes(wanted))
    return texts.length === 0 ? null : texts[texts.length - 1]
  }
  const place = (el) => {
    el.scrollIntoView({ block: 'center', inline: 'center' })
    const box = el.getBoundingClientRect()
    return { x: box.left + box.width / 2, y: box.top + box.height / 2, label: labelOf(el), role: roleOf(el), ref: refOf(el) }
  }
  window.__pier = {
    state: () => ({ inflight: state.inflight, requests: state.requests, quiet: Date.now() - state.last, ready: document.readyState === 'complete', url: location.href, title: document.title }),
    read: (max) => {
      const lines = ['Title: ' + document.title, 'URL: ' + location.href, 'Viewport: ' + innerWidth + 'x' + innerHeight + ', scrolled ' + Math.round(scrollY) + ' of ' + document.documentElement.scrollHeight]
      let size = 0
      for (const el of document.body ? document.body.querySelectorAll('*') : []) {
        if (size > max) { lines.push('... (more below; scroll or use a selector)'); break }
        if (el.parentElement && el.parentElement.closest(INTERACTIVE)) continue
        if (!shown(el)) continue
        let line = null
        if (el.matches(INTERACTIVE)) line = describe(el)
        else if (/^H[1-6]$/.test(el.tagName)) line = '#'.repeat(Number(el.tagName[1])) + ' ' + clean(el.innerText)
        else {
          const own = clean([...el.childNodes].filter((node) => node.nodeType === 3).map((node) => node.textContent).join(' '))
          if (own) line = own.slice(0, 200)
        }
        if (line) { lines.push(line); size += line.length }
      }
      return lines.join('\n')
    },
    locate: (kind, value) => {
      const el = find(kind, value)
      return el ? place(el) : null
    },
    focus: (kind, value, clear) => {
      const el = find(kind, value)
      if (!el) return null
      const placed = place(el)
      el.focus()
      if (clear && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) el.select()
      else if (clear && el.isContentEditable) document.getSelection().selectAllChildren(el)
      return placed
    },
    scroll: (kind, value, dy) => {
      let el = kind ? find(kind, value) : document.elementFromPoint(innerWidth / 2, innerHeight / 2)
      while (el && el !== document.body && !(el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY))) el = el.parentElement
      const box = !el || el === document.body ? document.scrollingElement : el
      box.scrollBy(0, dy)
      return { top: Math.round(box.scrollTop), height: box.scrollHeight, view: box.clientHeight }
    },
  }
})()`

/** A JavaScript expression that makes sure the agent script runs in the page, then calls one of its functions. */
export function pageCall(name: 'state' | 'read' | 'locate' | 'focus' | 'scroll', ...args: readonly unknown[]): string {
  return `(${AGENT}, window.__pier.${name}(${args.map((arg) => JSON.stringify(arg) ?? 'null').join(', ')}))`
}

/** The agent script on its own, for browsers that run it in every new document. */
export const PAGE_AGENT = AGENT

/** The `kind` and `value` the page script's `locate` and `focus` take for a locator that is not a point. */
export function locatorArgs(at: Exclude<Locator, { readonly _tag: 'Point' }>): readonly [string, string] {
  switch (at._tag) {
    case 'Ref':
      return ['Ref', at.ref]
    case 'Selector':
      return ['Selector', at.selector]
    case 'Text':
      return ['Text', at.text]
  }
}

export const PageState = Schema.Struct({
  inflight: Schema.Number,
  requests: Schema.Number,
  quiet: Schema.Number,
  ready: Schema.Boolean,
  url: Schema.String,
  title: Schema.String,
})
export type PageState = typeof PageState.Type

export const Placed = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
  label: Schema.String,
  role: Schema.String,
  ref: Schema.String,
})
export type Placed = typeof Placed.Type

export const Scrolled = Schema.Struct({ top: Schema.Number, height: Schema.Number, view: Schema.Number })

export const decodePageState = Schema.decodeUnknownOption(PageState)
export const decodePlaced = Schema.decodeUnknownOption(Schema.NullOr(Placed))
export const decodeScrolled = Schema.decodeUnknownOption(Scrolled)

/** How an element is named in a result, such as `button "Load more"`. */
export function nameOf(placed: Placed): string {
  return placed.label === '' ? placed.role : `${placed.role} "${placed.label}"`
}

/** `Load more`-style progress text for a locator, before it is found. */
export function describeLocator(at: Locator): string {
  switch (at._tag) {
    case 'Ref':
      return at.ref
    case 'Selector':
      return at.selector
    case 'Text':
      return at.text
    case 'Point':
      return `${Math.round(at.x)}, ${Math.round(at.y)}`
  }
}

/** A URL without its scheme, as the Preview tab shows it: `localhost:5173/mailbox`. */
export function shortUrl(url: string): string {
  return url.replace(/^[a-z]+:\/\//, '').replace(/\/$/, '')
}

/** Whether a page that reported `state` has settled: loaded, no request in flight and quiet for `quietMs`. */
export function settled(state: PageState, quietMs: number): boolean {
  return state.ready && state.inflight === 0 && state.quiet >= quietMs
}

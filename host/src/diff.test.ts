import { assert, it } from 'vitest'
import { isStaged, isUntracked, parseDiff, parseNumstat, parseStatus } from './diff.ts'

it('a unified diff becomes hunks whose lines carry the number of the side that has them', () => {
  const text = [
    'diff --git a/src/a.ts b/src/a.ts',
    'index 1..2 100644',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -1,3 +1,3 @@ export function a() {',
    ' one',
    '-two',
    '+deux',
    ' three',
    '@@ -10,2 +10,3 @@',
    ' ten',
    '+ten and a half',
    ' eleven',
    '\\ No newline at end of file',
    '',
  ].join('\n')
  const diff = parseDiff('src/a.ts', text)
  assert.strictEqual(diff.binary, false)
  assert.deepStrictEqual(
    diff.hunks.map((hunk) => [hunk.header, hunk.lines.map((line) => `${line.kind} ${line.number} ${line.text}`)]),
    [
      ['@@ -1,3 +1,3 @@ export function a() {', ['context 1 one', 'del 2 two', 'add 2 deux', 'context 3 three']],
      ['@@ -10,2 +10,3 @@', ['context 10 ten', 'add 11 ten and a half', 'context 12 eleven']],
    ],
  )
})

it('a binary file has no hunks', () => {
  assert.deepStrictEqual(
    parseDiff('logo.png', 'diff --git a/logo.png b/logo.png\nBinary files a/logo.png and b/logo.png differ\n'),
    {
      path: 'logo.png',
      hunks: [],
      binary: true,
    },
  )
})

it('a new file diffed against /dev/null is all additions from line 1', () => {
  const diff = parseDiff('new.txt', '--- /dev/null\n+++ b/new.txt\n@@ -0,0 +1,2 @@\n+a\n+b\n')
  assert.deepStrictEqual(
    diff.hunks[0]?.lines.map((line) => [line.kind, line.number]),
    [
      ['add', 1],
      ['add', 2],
    ],
  )
})

it('numstat counts lines per path, and binary files count as zero', () => {
  assert.deepStrictEqual(
    [...parseNumstat('3\t1\tsrc/a.ts\0-\t-\tlogo.png\0')],
    [
      ['src/a.ts', { added: 3, removed: 1 }],
      ['logo.png', { added: 0, removed: 0 }],
    ],
  )
})

it('status entries say whether a path is staged or untracked', () => {
  const entries = parseStatus('M  staged.ts\0 M changed.ts\0?? new.txt\0AM both.ts\0')
  assert.deepStrictEqual(
    entries.map((entry) => [entry.path, isStaged(entry), isUntracked(entry)]),
    [
      ['staged.ts', true, false],
      ['changed.ts', false, false],
      ['new.txt', false, true],
      ['both.ts', true, false],
    ],
  )
})

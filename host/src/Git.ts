import type { ChangedFile, Changes, FileDiff } from '@pier/protocol'
import { GitError } from '@pier/protocol'
import { Context, Effect, FileSystem, Layer, Option, Path } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import type { Output } from './command.ts'
import { run } from './command.ts'
import type { StatusEntry } from './diff.ts'
import { isStaged, isUntracked, parseDiff, parseNumstat, parseStatus } from './diff.ts'
import { HostPaths } from './HostPaths.ts'

/** Where a folder sits in git. */
export type Layout = {
  /** The top of the work tree that holds the folder. */
  readonly root: string
  /** The top of the main work tree; differs from `root` in a linked worktree. */
  readonly main: string
  readonly worktree: boolean
  readonly branch: string | null
}

export class Git extends Context.Service<
  Git,
  {
    /** null outside a git work tree. Reads `.git` directly, so it is cheap enough for every sidebar refresh. */
    layout(cwd: string): Effect.Effect<Layout | null>
    branches(cwd: string): Effect.Effect<readonly string[], GitError>
    /** Checks out `branch` unless it is the current one. */
    checkout(cwd: string, branch: string): Effect.Effect<void, GitError>
    /** Creates the branch `wt/<slug>` from `base` in a worktree under pier's folder; returns the folder for `cwd` in it. */
    addWorktree(cwd: string, base: string | null, title: string): Effect.Effect<string, GitError>
    /** The work tree's changes; with `only`, just the files at those absolute paths. */
    changes(cwd: string, only: ReadonlySet<string> | null): Effect.Effect<Changes, GitError>
    diff(cwd: string, path: string): Effect.Effect<FileDiff, GitError>
    revert(cwd: string, path: string): Effect.Effect<void, GitError>
    stage(cwd: string, path: string, staged: boolean): Effect.Effect<void, GitError>
    /** Commits what is staged, or else the changed files `only` selects; returns the short commit. */
    commit(cwd: string, message: string, only: ReadonlySet<string> | null): Effect.Effect<string, GitError>
    openPr(cwd: string): Effect.Effect<string, GitError>
    /** Whether `ref` names a commit in the repository of `cwd`. */
    hasRef(cwd: string, ref: string): Effect.Effect<boolean>
  }
>()('pier/Git') {
  static readonly layer = Layer.effect(
    Git,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const { home } = yield* HostPaths

      const exec = (command: string, args: readonly string[], cwd: string) =>
        run(command, args, { cwd }).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.mapError((cause) => new GitError({ message: `Could not run ${command}: ${cause.message}` })),
        )

      /** Runs git and fails with its error output unless it exits with one of `ok`. */
      const git = (cwd: string, args: readonly string[], ok: readonly number[] = [0]) =>
        exec('git', args, cwd).pipe(
          Effect.filterOrFail(
            (output: Output) => ok.includes(output.code),
            (output) => new GitError({ message: output.stderr.trim() || `git ${args[0] ?? ''} failed` }),
          ),
        )

      const layout = Effect.fn('Git.layout')(function* (cwd: string) {
        const found = yield* findDotGit(cwd)
        if (found === null) return null
        const info = yield* fs.stat(found).pipe(Effect.option)
        const root = path.dirname(found)
        if (Option.isNone(info)) return null
        const gitDir =
          info.value.type === 'Directory'
            ? found
            : Option.match(yield* fs.readFileString(found).pipe(Effect.option), {
                onNone: () => null,
                onSome: (text) => {
                  const pointer = /^gitdir: (.+)$/m.exec(text)?.[1]
                  return pointer === undefined ? null : path.resolve(root, pointer.trim())
                },
              })
        if (gitDir === null) return null
        const head = yield* fs.readFileString(path.join(gitDir, 'HEAD')).pipe(Effect.option)
        return layoutOf(root, gitDir, Option.getOrNull(head))
      })

      const findDotGit = (from: string): Effect.Effect<string | null> =>
        Effect.gen(function* () {
          const candidate = path.join(from, '.git')
          if (yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false))) return candidate
          const parent = path.dirname(from)
          return parent === from ? null : yield* findDotGit(parent)
        })

      const require = Effect.fnUntraced(function* (cwd: string) {
        const found = yield* layout(cwd)
        if (found === null) return yield* new GitError({ message: `${cwd} is not in a git repository` })
        return found
      })

      /** `HEAD`, or the empty tree in a repository without commits. */
      const base = (root: string) =>
        exec('git', ['rev-parse', '--verify', '-q', 'HEAD'], root).pipe(
          Effect.map((output) => (output.code === 0 ? 'HEAD' : EMPTY_TREE)),
        )

      const status = (root: string, paths: readonly string[] = []) =>
        git(root, [
          'status',
          '--porcelain=v1',
          '-z',
          '--untracked-files=all',
          '--no-renames',
          ...(paths.length === 0 ? [] : ['--', ...paths]),
        ]).pipe(Effect.map((output) => parseStatus(output.stdout)))

      /** A path the client sent, checked to stay inside the work tree. */
      const inside = Effect.fnUntraced(function* (root: string, file: string) {
        const full = path.resolve(root, file)
        if (!full.startsWith(`${root}${path.sep}`))
          return yield* new GitError({ message: `${file} is outside ${root}` })
        return path.relative(root, full)
      })

      const lineCount = (file: string) =>
        fs.readFile(file).pipe(
          Effect.map((bytes) => (bytes.includes(0) ? 0 : countLines(new TextDecoder().decode(bytes)))),
          Effect.orElseSucceed(() => 0),
        )

      const ghAvailable = yield* Effect.cached(
        exec('gh', ['--version'], home).pipe(
          Effect.map((output) => output.code === 0),
          Effect.orElseSucceed(() => false),
        ),
      )

      const canOpenPr = (root: string) =>
        Effect.gen(function* () {
          if (!(yield* ghAvailable)) return false
          const remotes = yield* exec('git', ['remote', '-v'], root).pipe(Effect.orElseSucceed(() => null))
          return remotes !== null && /github\.com[:/]/.test(remotes.stdout)
        })

      const changes = Effect.fn('Git.changes')(function* (cwd: string, only: ReadonlySet<string> | null) {
        const found = yield* layout(cwd)
        if (found === null) return { files: [], canOpenPr: false }
        const root = found.root
        const entries = (yield* status(root)).filter((entry) => only === null || only.has(path.join(root, entry.path)))
        const counts = parseNumstat(
          (yield* git(root, ['diff', yield* base(root), '--numstat', '-z', '--no-renames'])).stdout,
        )
        const files = yield* Effect.forEach(
          entries,
          (entry) =>
            Effect.map(
              isUntracked(entry)
                ? Effect.map(lineCount(path.join(root, entry.path)), (added) => ({ added, removed: 0 }))
                : Effect.succeed(counts.get(entry.path) ?? { added: 0, removed: 0 }),
              (count): ChangedFile => ({ path: entry.path, ...count, staged: isStaged(entry) }),
            ),
          { concurrency: 8 },
        )
        return { files: files.toSorted((a, b) => a.path.localeCompare(b.path)), canOpenPr: yield* canOpenPr(root) }
      })

      const entryOf = Effect.fnUntraced(function* (root: string, file: string) {
        const entries = yield* status(root, [file])
        return entries.find((entry) => entry.path === file) ?? null
      })

      const diff = Effect.fn('Git.diff')(function* (cwd: string, file: string) {
        const { root } = yield* require(cwd)
        const relative = yield* inside(root, file)
        const entry = yield* entryOf(root, relative)
        const output =
          entry !== null && isUntracked(entry)
            ? yield* git(root, ['diff', '--no-index', '--', '/dev/null', relative], [0, 1])
            : yield* git(root, ['diff', yield* base(root), '--', relative])
        return parseDiff(relative, output.stdout)
      })

      const revert = Effect.fn('Git.revert')(function* (cwd: string, file: string) {
        const { root } = yield* require(cwd)
        const relative = yield* inside(root, file)
        const entry = yield* entryOf(root, relative)
        if (entry === null) return
        if (isUntracked(entry)) {
          yield* git(root, ['clean', '-f', '-q', '--', relative])
        } else if (entry.index === 'A' || (yield* base(root)) === EMPTY_TREE) {
          yield* git(root, ['rm', '-f', '-q', '--', relative])
        } else {
          yield* git(root, ['restore', '--source=HEAD', '--staged', '--worktree', '--', relative])
        }
      })

      const stage = Effect.fn('Git.stage')(function* (cwd: string, file: string, staged: boolean) {
        const { root } = yield* require(cwd)
        const relative = yield* inside(root, file)
        if (staged) {
          yield* git(root, ['add', '-A', '--', relative])
        } else if ((yield* base(root)) === EMPTY_TREE) {
          yield* git(root, ['rm', '--cached', '-q', '--', relative])
        } else {
          yield* git(root, ['restore', '--staged', '--', relative])
        }
      })

      const commit = Effect.fn('Git.commit')(function* (
        cwd: string,
        message: string,
        only: ReadonlySet<string> | null,
      ) {
        const { root } = yield* require(cwd)
        const entries = yield* status(root)
        if (!entries.some(isStaged)) {
          const mine = entries.filter((entry: StatusEntry) => only === null || only.has(path.join(root, entry.path)))
          if (mine.length === 0) return yield* new GitError({ message: 'There is nothing to commit.' })
          yield* git(root, ['add', '-A', '--', ...mine.map((entry) => entry.path)])
        }
        yield* git(root, ['commit', '-q', '-m', message])
        return (yield* git(root, ['rev-parse', '--short', 'HEAD'])).stdout.trim()
      })

      const openPr = Effect.fn('Git.openPr')(function* (cwd: string) {
        const { root, branch } = yield* require(cwd)
        if (branch === null) return yield* new GitError({ message: 'HEAD is detached; check out a branch first.' })
        if (!(yield* canOpenPr(root))) {
          return yield* new GitError({ message: 'Opening a pull request needs gh and a GitHub remote.' })
        }
        yield* git(root, ['push', '-u', 'origin', 'HEAD'])
        const created = yield* exec('gh', ['pr', 'create', '--fill', '--head', branch], root)
        if (created.code !== 0) return yield* new GitError({ message: created.stderr.trim() || 'gh pr create failed' })
        return created.stdout.trim().split('\n').at(-1) ?? ''
      })

      const branches = Effect.fn('Git.branches')(function* (cwd: string) {
        const output = yield* git(cwd, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'])
        return output.stdout.split('\n').filter((line) => line !== '')
      })

      const checkout = Effect.fn('Git.checkout')(function* (cwd: string, branch: string) {
        const found = yield* require(cwd)
        if (found.branch !== branch) yield* git(cwd, ['checkout', '-q', branch])
      })

      const addWorktree = Effect.fn('Git.addWorktree')(function* (cwd: string, from: string | null, title: string) {
        const found = yield* require(cwd)
        const project = path.basename(found.main)
        const taken = Effect.fnUntraced(function* (slug: string) {
          const branch = yield* exec('git', ['rev-parse', '--verify', '-q', `refs/heads/wt/${slug}`], found.root)
          const folder = yield* fs.exists(path.join(home, 'worktrees', project, slug))
          return branch.code === 0 || folder
        })
        const stem = slugOf(title)
        const slug = yield* Effect.gen(function* () {
          for (let n = 1; n < 100; n++) {
            const candidate = n === 1 ? stem : `${stem}-${n}`
            if (!(yield* taken(candidate).pipe(Effect.orElseSucceed(() => true)))) return candidate
          }
          return yield* new GitError({ message: `Could not find a free worktree name for ${stem}` })
        })
        const folder = path.join(home, 'worktrees', project, slug)
        yield* fs
          .makeDirectory(path.dirname(folder), { recursive: true })
          .pipe(Effect.mapError((cause) => new GitError({ message: cause.message })))
        yield* git(found.root, ['worktree', 'add', '-q', '-b', `wt/${slug}`, folder, from ?? 'HEAD'])
        return path.join(folder, path.relative(found.root, cwd))
      })

      const hasRef = (cwd: string, ref: string) =>
        exec('git', ['rev-parse', '--verify', '-q', `${ref}^{commit}`], cwd).pipe(
          Effect.map((output) => output.code === 0),
          Effect.orElseSucceed(() => false),
        )

      return Git.of({ layout, branches, checkout, addWorktree, changes, diff, revert, stage, commit, openPr, hasRef })
    }),
  )
}

/** git's empty tree, the base to diff against before the first commit. */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'

/** The layout of the work tree at `root` whose git directory is `gitDir`, given the contents of its `HEAD`. */
export function layoutOf(root: string, gitDir: string, head: string | null): Layout {
  const main = /^(.*)\/\.git\/worktrees\/[^/]+\/?$/.exec(gitDir)?.[1]
  return {
    root,
    main: main ?? root,
    worktree: main !== undefined,
    branch: head === null ? null : branchFromHead(head),
  }
}

/** The branch named by the contents of `HEAD`, or a short commit when the head is detached. */
export function branchFromHead(head: string): string | null {
  const text = head.trim()
  const ref = /^ref: refs\/heads\/(.+)$/.exec(text)?.[1]
  if (ref !== undefined) return ref
  return /^[0-9a-f]{40}$/.test(text) ? text.slice(0, 7) : null
}

const SLUG_LENGTH = 40

/** A branch-safe name from the first words of `text` that fit in 40 characters. */
export function slugOf(text: string): string {
  const words = text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .split(/[^a-z0-9]+/)
    .filter((word) => word !== '')
  const kept = words.filter((_, index) => words.slice(0, index + 1).join('-').length <= SLUG_LENGTH)
  const slug = kept.length > 0 ? kept.join('-') : (words[0] ?? '').slice(0, SLUG_LENGTH)
  return slug === '' ? 'thread' : slug
}

export function countLines(text: string): number {
  return text === '' ? 0 : text.replace(/\n$/, '').split('\n').length
}

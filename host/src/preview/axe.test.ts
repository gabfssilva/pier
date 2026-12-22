import { NodeServices } from '@effect/platform-node'
import { assert, it } from '@effect/vitest'
import type { ToolSetup } from '@pier/protocol'
import { Effect, FileSystem, Path, Ref } from 'effect'
import { brewError, brewStep, HOMEBREW_INSTALL, makeAxe, toolFolders } from './axe.ts'

it('brew output becomes short steps, and its failure its last Error line', () => {
  assert.strictEqual(brewStep('==> Downloading https://ghcr.io/v2/axe/blobs/sha256:66a8'), 'Downloading')
  assert.strictEqual(brewStep('==> Auto-updating Homebrew...'), 'Auto-updating Homebrew')
  assert.strictEqual(brewStep('==> Installing axe from cameroncooke/axe'), 'Installing axe from cameroncooke/axe')
  assert.isNull(brewStep('Already downloaded: /Users/me/Library/Caches/Homebrew/axe.tar.gz'))
  assert.strictEqual(
    brewError(['==> Fetching axe', 'Error: Refusing to load formula cameroncooke/axe/axe.', 'Run `brew trust`.', '']),
    'Refusing to load formula cameroncooke/axe/axe.',
  )
  assert.strictEqual(brewError(['curl: (6) Could not resolve host', '']), 'curl: (6) Could not resolve host')
})

it('AXe is looked up on the PATH, then in Homebrew folders', () => {
  assert.deepStrictEqual(toolFolders('/usr/bin:/opt/homebrew/bin::/bin'), [
    '/usr/bin',
    '/opt/homebrew/bin',
    '/bin',
    '/usr/local/bin',
  ])
  assert.deepStrictEqual(toolFolders(undefined), ['/opt/homebrew/bin', '/usr/local/bin'])
})

/** A folder with a fake brew that logs its calls and, unless told to fail, installs a fake axe beside itself. */
const withBrew = (install: 'works' | 'fails' | null) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const folder = yield* fs.makeTempDirectoryScoped()
    if (install !== null) {
      yield* fs.writeFileString(path.join(folder, 'brew'), fakeBrew(install))
      yield* fs.chmod(path.join(folder, 'brew'), 0o755)
    }
    const reports = yield* Ref.make<readonly (ToolSetup | null)[]>([])
    const axe = yield* makeAxe([folder], (setup) => Ref.update(reports, (list) => [...list, setup]))
    return { axe, folder, reports: Ref.get(reports), calls: fs.readFileString(path.join(folder, 'calls.log')) }
  })

it.effect('with Homebrew, the tab offers to install AXe, shows its steps, then finds it', () =>
  Effect.gen(function* () {
    const { axe, folder, reports, calls } = yield* withBrew('works')
    const missing = yield* Effect.flip(axe.path)
    const path = yield* axe.install

    assert.strictEqual(
      missing.message,
      'Tapping, typing and reading the simulator need AXe, which the Preview tab installs.',
    )
    assert.strictEqual(path, `${folder}/axe`)
    assert.strictEqual(yield* axe.path, `${folder}/axe`)
    assert.deepStrictEqual(yield* reports, [
      { _tag: 'Installable', tool: 'AXe' },
      { _tag: 'Installing', tool: 'AXe', step: 'Starting' },
      { _tag: 'Installing', tool: 'AXe', step: 'Downloading' },
      { _tag: 'Installing', tool: 'AXe', step: 'Pouring axe--2.2.0.arm64_tahoe.bottle.tar.gz' },
      null,
    ])
    assert.deepStrictEqual((yield* calls).trim().split('\n'), [
      'trust --formula cameroncooke/axe/axe',
      'install cameroncooke/axe/axe',
    ])
  }).pipe(Effect.provide(NodeServices.layer)),
)

it.effect('a failed install stays on the tab until it is tried again', () =>
  Effect.gen(function* () {
    const { axe, reports } = yield* withBrew('fails')
    const failed = yield* Effect.flip(axe.install)
    yield* axe.check

    assert.strictEqual(failed.message, 'No available formula with the name "cameroncooke/axe/axe".')
    assert.deepStrictEqual((yield* reports).at(-1), {
      _tag: 'Failed',
      tool: 'AXe',
      message: 'No available formula with the name "cameroncooke/axe/axe".',
    })
  }).pipe(Effect.provide(NodeServices.layer)),
)

it.effect('without Homebrew, the tab shows the command that installs it', () =>
  Effect.gen(function* () {
    const { axe, reports } = yield* withBrew(null)
    yield* axe.check
    const failed = yield* Effect.flip(axe.install)

    assert.strictEqual(failed.message, 'Homebrew is not installed.')
    assert.deepStrictEqual(yield* reports, [
      { _tag: 'Manual', tool: 'AXe', command: HOMEBREW_INSTALL },
      { _tag: 'Manual', tool: 'AXe', command: HOMEBREW_INSTALL },
    ])
  }).pipe(Effect.provide(NodeServices.layer)),
)

function fakeBrew(install: 'works' | 'fails'): string {
  return `#!/bin/sh
here="$(dirname "$0")"
echo "$*" >> "$here/calls.log"
case "$1" in
  trust) echo "Trusted formula: $3" ;;
  install)
    ${
      install === 'works'
        ? `echo "==> Downloading https://github.com/cameroncooke/AXe/releases/download/v2.2.0/AXe.tar.gz"
    echo "Already downloaded: /tmp/axe.tar.gz"
    echo "==> Pouring axe--2.2.0.arm64_tahoe.bottle.tar.gz"
    printf '#!/bin/sh\\n' > "$here/axe"
    chmod +x "$here/axe"`
        : `echo "==> Fetching axe"
    echo 'Error: No available formula with the name "cameroncooke/axe/axe".' >&2
    exit 1`
    } ;;
esac
`
}

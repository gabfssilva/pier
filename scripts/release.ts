// `bun run release [--out <dir>]`: builds the assets of pier's GitHub Release for the version in
// pi-package/package.json, into `release/` by default:
//   gabfssilva-pier-<version>.tgz        the pi package, as npm publishes it
//   pier-<version>-mac-<arch>.zip         pier.app for arm64 and x64: Developer ID-signed, notarized and stapled
//   SHA256SUMS                            what the pi package checks a downloaded pier.app against
// Signing uses the Developer ID Application identity in the keychain, or CSC_LINK and CSC_KEY_PASSWORD. Notarizing
// uses the App Store Connect API key in APPLE_API_KEY (the .p8 path), APPLE_API_KEY_ID and APPLE_API_ISSUER.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const repo = join(import.meta.dirname, '..')
const flag = process.argv.indexOf('--out')
const out = resolve(flag === -1 ? join(repo, 'release') : (process.argv[flag + 1] ?? 'release'))
const { version } = JSON.parse(readFileSync(join(repo, 'pi-package', 'package.json'), 'utf8')) as { version: string }

for (const name of ['APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER']) {
  if (!process.env[name]) throw new Error(`${name} is not set; pier.app can't be notarized without it.`)
}
mkdirSync(out, { recursive: true })
if (readdirSync(out).length > 0) throw new Error(`${out} is not empty.`)

run('bun', ['pi-package/scripts/build.ts'], repo)
run('npm', ['pack', '--pack-destination', out], join(repo, 'pi-package'))

const desktop = join(repo, 'desktop')
const apps = join(out, 'mac')
run('bun', ['run', 'build'], desktop)
run(
  'bunx',
  [
    'electron-builder',
    '--mac',
    'zip',
    '--arm64',
    '--x64',
    '--publish',
    'never',
    `-c.extraMetadata.version=${version}`,
    `-c.directories.output=${apps}`,
  ],
  desktop,
)

for (const [folder, arch] of [
  ['mac-arm64', 'arm64'],
  ['mac', 'x64'],
] as const) {
  const app = join(apps, folder, 'pier.app')
  run('codesign', ['--verify', '--deep', '--strict', app], repo)
  run('spctl', ['--assess', '--type', 'execute', '-vv', app], repo)
  run('xcrun', ['stapler', 'validate', app], repo)
  const zip = `pier-${version}-mac-${arch}.zip`
  renameSync(join(apps, zip), join(out, zip))
}

const assets = readdirSync(out).filter((name) => name.endsWith('.zip') || name.endsWith('.tgz'))
const sums = assets.map(
  (name) =>
    `${createHash('sha256')
      .update(readFileSync(join(out, name)))
      .digest('hex')}  ${name}`,
)
writeFileSync(join(out, 'SHA256SUMS'), `${sums.join('\n')}\n`)
console.log(`pier ${version}: ${[...assets, 'SHA256SUMS'].join(', ')} in ${out}`)

function run(command: string, args: readonly string[], cwd: string) {
  execFileSync(command, args, { cwd, stdio: 'inherit' })
}

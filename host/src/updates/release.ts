/** Where pier's releases are published: the GitHub Releases of its repository, or `PIER_RELEASES_URL` to test against a copy. */
export const RELEASES_URL = 'https://github.com/gabfssilva/pier/releases'

/** The pi package pier ships as; its npm name is how pi installs and updates it. */
export const PACKAGE_NAME = '@gabfssilva/pier'

/** The CPU architectures pier.app is built for. */
export type MacArch = 'arm64' | 'x64'

/** The zipped pier.app of a release for one architecture. */
export function appAsset(version: string, arch: MacArch): string {
  return `pier-${version}-mac-${arch}.zip`
}

/** The URL of an asset of the release tagged `v<version>`. */
export function assetUrl(base: string, version: string, asset: string): string {
  return `${base.replace(/\/+$/, '')}/download/v${version}/${asset}`
}

/** The release's SHA-256 manifest, in the format `shasum -a 256` writes and checks. */
export const MANIFEST = 'SHA256SUMS'

/** The digest the manifest lists for `asset`, or null when it lists none. */
export function digestOf(manifest: string, asset: string): string | null {
  const line = manifest
    .split('\n')
    .map((entry) => entry.trim().match(/^([0-9a-f]{64})\s+\*?(.+)$/))
    .find((match) => match?.[2] === asset)
  return line?.[1] ?? null
}

/** The architecture pier.app is downloaded for, from Node's `process.arch`. */
export function macArch(arch: string): MacArch | null {
  return arch === 'arm64' ? 'arm64' : arch === 'x64' ? 'x64' : null
}

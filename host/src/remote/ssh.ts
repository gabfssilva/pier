/** The `Host` aliases an SSH config names, in order; patterns (`*`, `?`, `!`) aren't machines, so they're left out. */
export function sshHosts(config: string): readonly string[] {
  const aliases = directives(config, 'host')
    .flat()
    .filter((alias) => !/[*?!]/.test(alias) && isAlias(alias))
  return [...new Set(aliases)]
}

/** The paths of the config's `Include` directives, as written. */
export function sshIncludes(config: string): readonly string[] {
  return directives(config, 'include').flat()
}

/**
 * Whether `alias` can be handed to ssh as a destination: no leading dash, which ssh would read as an option, and only
 * the characters host names and aliases use.
 */
export function isAlias(alias: string): boolean {
  return /^[A-Za-z0-9_.@][A-Za-z0-9_.@:-]*$/.test(alias)
}

function directives(config: string, keyword: string): readonly (readonly string[])[] {
  return config.split('\n').flatMap((line) => {
    const match = line.trim().match(/^(\S+?)(?:\s*=\s*|\s+)(.+)$/)
    if (match === null || match[1]?.toLowerCase() !== keyword) return []
    const values = (match[2] ?? '')
      .replace(/\s#.*$/, '')
      .trim()
      .split(/\s+/)
    return [values.map((value) => value.replace(/^"(.*)"$/, '$1')).filter((value) => value !== '')]
  })
}

/** The options pier gives ssh: never prompt, since nobody can answer, and notice a dead connection. */
export function sshOptions(config: string | null): readonly string[] {
  return [
    ...(config === null ? [] : ['-F', config]),
    '-o',
    'BatchMode=yes',
    '-o',
    'ConnectTimeout=15',
    '-o',
    'ServerAliveInterval=15',
    '-o',
    'ServerAliveCountMax=3',
  ]
}

// Every script runs under `sh -s` with the script on stdin, so the remote login shell (bash, zsh, fish) doesn't matter;
// what a script runs reads /dev/null instead, or it would read the rest of the script.
// pi's installer puts pi in ~/.pi/agent/bin or ~/.local/bin and Node, when it installs one, in ~/.local/share/pi-node.
const PATHS = 'export PATH="$HOME/.local/share/pi-node/current/bin:$HOME/.pi/agent/bin:$HOME/.local/bin:$PATH"'

/** Reached: prints the system and architecture. */
export const CONNECT = 'uname -sm\n'

/**
 * Installs pi with its installer when it's missing, or updates it in place; prints pi's version. The installer asks
 * before installing Node and can't ask over a batch connection, so a missing or old Node is installed first where the
 * installer puts its own (`~/.local/share/pi-node/current`), which pi's launcher puts on its PATH.
 */
export const PI = `${PATHS}
node_ok() {
  v=$(node --version 2>/dev/null) || return 1
  v=\${v#v}; major=\${v%%.*}; rest=\${v#*.}; minor=\${rest%%.*}
  [ "$major" -gt 22 ] || { [ "$major" -eq 22 ] && [ "$minor" -ge 19 ]; }
}
fetch() { if command -v curl >/dev/null 2>&1; then curl -fsSL "$1" -o "$2"; else wget -qO "$2" "$1"; fi; }
if ! node_ok; then
  case "$(uname -s)" in Darwin) os=darwin ;; Linux) os=linux ;; *) echo "No Node.js for $(uname -s)" >&2; exit 1 ;; esac
  case "$(uname -m)" in x86_64|amd64) arch=x64 ;; arm64|aarch64) arch=arm64 ;; *) echo "No Node.js for $(uname -m)" >&2; exit 1 ;; esac
  base="\${XDG_DATA_HOME:-$HOME/.local/share}/pi-node"
  dist=https://nodejs.org/dist/latest-v22.x
  tmp=$(mktemp -d)
  fetch "$dist/SHASUMS256.txt" "$tmp/SHASUMS256.txt" || exit 1
  file=$(awk -v s="-$os-$arch.tar.gz" 'index($2, "node-v") == 1 && substr($2, length($2) - length(s) + 1) == s { print $2; exit }' "$tmp/SHASUMS256.txt")
  [ -n "$file" ] || { echo "No Node.js build for $os-$arch" >&2; exit 1; }
  fetch "$dist/$file" "$tmp/$file" || exit 1
  (cd "$tmp" && awk -v f="$file" '$2 == f' SHASUMS256.txt > wanted && if command -v sha256sum >/dev/null 2>&1; then sha256sum -c wanted; else shasum -a 256 -c wanted; fi) >&2 || exit 1
  mkdir -p "$base" && tar -xzf "$tmp/$file" -C "$base" && ln -sfn "$base/\${file%.tar.gz}" "$base/current" || exit 1
  rm -rf "$tmp"
fi
if command -v pi >/dev/null 2>&1; then
  pi update self </dev/null >&2 || echo "pi could not update itself; going on with $(pi --version)" >&2
else
  fetch https://pi.dev/install.sh "\${TMPDIR:-/tmp}/pi-install.$$" && sh "\${TMPDIR:-/tmp}/pi-install.$$" </dev/null >&2
  rm -f "\${TMPDIR:-/tmp}/pi-install.$$"
fi
pi --version
`

/** Prints the version of the pier package the Mac shipped before, if any. */
export const PIER_VERSION = `sed -n 's/^ *"version": *"\\([^"]*\\)".*/\\1/p' "$HOME/.pier/package/package.json" 2>/dev/null | head -n 1\n`

/** Unpacks the package tarball on stdin next to the installed one. */
export const PIER_UNPACK = `sh -c 'rm -rf "$HOME/.pier/package.next" && mkdir -p "$HOME/.pier/package.next" && tar -xzf - -C "$HOME/.pier/package.next"'`

/**
 * Installs the unpacked package's dependencies, which pi leaves alone for a local path, the way pi does for a git
 * package; then puts the package in place and installs it in pi.
 */
export const PIER_INSTALL = `${PATHS}
set -e
cd "$HOME/.pier"
(cd package.next && npm install --omit=dev --legacy-peer-deps --no-audit --no-fund --no-package-lock </dev/null >&2)
rm -rf package.old
if [ -d package ]; then mv package package.old; fi
mv package.next package
rm -rf package.old
pi install "$HOME/.pier/package" </dev/null >&2
`

/** Starts the remote's host unless one runs, and prints its announcement. */
export const START = `${PATHS}
exec node "$HOME/.pier/package/dist/launch.mjs" </dev/null
`

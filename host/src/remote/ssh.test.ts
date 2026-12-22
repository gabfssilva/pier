import { assert, it } from '@effect/vitest'
import { isAlias, sshHosts, sshIncludes } from './ssh.ts'

const config = `
Include ~/.orbstack/ssh/config
Include config.d/*

Host *
  ServerAliveInterval 30

Host gpu-box gpu
  HostName 10.0.0.7
  User me

host=lab   # the shared one
Host !bastion *.internal web?
Host "quoted"
Host -oProxyCommand=evil
Match host lab
  User root
`

it('lists the aliases of Host lines, leaving patterns out', () => {
  assert.deepStrictEqual(sshHosts(config), ['gpu-box', 'gpu', 'lab', 'quoted'])
})

it('lists Include paths as written', () => {
  assert.deepStrictEqual(sshIncludes(config), ['~/.orbstack/ssh/config', 'config.d/*'])
})

it('an alias that ssh would read as an option is refused', () => {
  assert.isFalse(isAlias('-oProxyCommand=evil'))
  assert.isFalse(isAlias('host; rm'))
  assert.isTrue(isAlias('user@gpu-box.local'))
})

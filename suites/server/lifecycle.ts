import { happy, sad, suite } from '../../src/scenario.ts'

const NOTE = 'com.example.ditto.note'

export default suite('server.lifecycle', [
  happy('createAppPassword makes a password that signs in', async (t) => {
    const s = await t.createAccount('apppw')
    const created = t.ok(await t.procedure('com.atproto.server.createAppPassword', { auth: { bearer: s.accessJwt }, body: { name: 'ditto' } }))
    t.check(typeof created.body.password === 'string', 'createAppPassword returned no password.')
    const list = t.ok(await t.query('com.atproto.server.listAppPasswords', { auth: { bearer: s.accessJwt } }))
    t.check(list.body.passwords.some((p: { name: string }) => p.name === 'ditto'), 'listAppPasswords does not list it.')
    const session = t.ok(await t.procedure('com.atproto.server.createSession', { label: 'createSession with the app password', body: { identifier: s.handle, password: created.body.password } }))
    t.ok(await t.procedure('com.atproto.repo.createRecord', { label: 'write with the app password', setup: true, auth: { bearer: session.body.accessJwt }, body: { repo: s.did, collection: NOTE, record: { $type: NOTE, body: 'x' } } }))
  }),

  sad('an app password session cannot make app passwords', async (t) => {
    const s = await t.createAccount('apppwlim')
    const created = t.ok(await t.procedure('com.atproto.server.createAppPassword', { auth: { bearer: s.accessJwt }, body: { name: 'limited' } }))
    const session = t.ok(await t.procedure('com.atproto.server.createSession', { label: 'createSession with the app password', body: { identifier: s.handle, password: created.body.password } }))
    const res = await t.procedure('com.atproto.server.createAppPassword', { label: 'createAppPassword from the app password session', auth: { bearer: session.body.accessJwt }, body: { name: 'another' } })
    t.check(res.status === 400 || res.status === 401 || res.status === 403, `Expected a refusal, got ${res.status}.`)
  }),

  sad(
    'createAppPassword refuses a name already in use',
    async (t) => {
      const s = await t.createAccount('apppwdup')
      t.ok(await t.procedure('com.atproto.server.createAppPassword', { auth: { bearer: s.accessJwt }, body: { name: 'twice' } }))
      t.fails(await t.procedure('com.atproto.server.createAppPassword', { label: 'createAppPassword again', auth: { bearer: s.accessJwt }, body: { name: 'twice' } }), 400)
    },
    { quirk: 'The reference PDS answers 500 to a duplicate app password name, from the unique constraint in its database.' },
  ),

  happy('revokeAppPassword stops the password signing in', async (t) => {
    const s = await t.createAccount('apppwrev')
    const created = t.ok(await t.procedure('com.atproto.server.createAppPassword', { auth: { bearer: s.accessJwt }, body: { name: 'revoked' } }))
    t.ok(await t.procedure('com.atproto.server.revokeAppPassword', { auth: { bearer: s.accessJwt }, body: { name: 'revoked' } }))
    t.fails(await t.procedure('com.atproto.server.createSession', { label: 'createSession with the revoked password', body: { identifier: s.handle, password: created.body.password } }), 401)
    const list = t.ok(await t.query('com.atproto.server.listAppPasswords', { auth: { bearer: s.accessJwt } }))
    t.check(list.body.passwords.length === 0, `listAppPasswords still lists ${list.body.passwords.length}.`)
  }),

  sad('createAppPassword refuses a call without auth', async (t) => {
    t.fails(await t.procedure('com.atproto.server.createAppPassword', { body: { name: 'x' } }), 401)
  }),

  happy('checkAccountStatus describes a new account', async (t) => {
    const s = await t.createAccount('checked')
    const res = t.ok(await t.query('com.atproto.server.checkAccountStatus', { auth: { bearer: s.accessJwt } }))
    t.check(res.body.activated === true && res.body.validDid === true, `activated ${res.body.activated}, validDid ${res.body.validDid}.`)
  }),

  happy('deactivateAccount and activateAccount switch the account off and on', async (t) => {
    const s = await t.createAccount('dormant')
    const auth = { bearer: s.accessJwt }
    t.ok(await t.procedure('com.atproto.server.deactivateAccount', { auth, body: {} }))
    const off = t.ok(await t.query('com.atproto.sync.getRepoStatus', { label: 'getRepoStatus while deactivated', query: { did: s.did } }))
    t.check(off.body.active === false && off.body.status === 'deactivated', `getRepoStatus says active ${off.body.active}, status ${off.body.status}.`)
    const status = t.ok(await t.query('com.atproto.server.checkAccountStatus', { label: 'checkAccountStatus while deactivated', auth }))
    t.check(status.body.activated === false, `checkAccountStatus says activated ${status.body.activated}.`)
    const write = await t.procedure('com.atproto.repo.createRecord', { label: 'write while deactivated', auth, body: { repo: s.did, collection: NOTE, record: { $type: NOTE, body: 'x' } } })
    t.check(write.status >= 400, `A write while deactivated answered ${write.status}.`)
    t.ok(await t.procedure('com.atproto.server.activateAccount', { auth }))
    const on = t.ok(await t.query('com.atproto.sync.getRepoStatus', { label: 'getRepoStatus after activating', query: { did: s.did } }))
    t.check(on.body.active === true, `getRepoStatus says active ${on.body.active}.`)
  }),

  sad('deactivateAccount refuses a call without auth', async (t) => {
    t.fails(await t.procedure('com.atproto.server.deactivateAccount', { body: {} }), 401)
  }),
])

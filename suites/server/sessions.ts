import { happy, sad, suite } from '../../src/scenario.ts'

const createSession = 'com.atproto.server.createSession'
const getSession = 'com.atproto.server.getSession'
const refreshSession = 'com.atproto.server.refreshSession'
const deleteSession = 'com.atproto.server.deleteSession'

export default suite('server.sessions', [
  happy('createSession signs in with the handle', async (t) => {
    const s = await t.createAccount('byhandle')
    const res = t.ok(await t.procedure(createSession, { body: { identifier: s.handle, password: s.password } }))
    t.check(res.body.did === s.did, 'Signed in as another DID.')
    t.ok(await t.query(getSession, { auth: { bearer: res.body.accessJwt } }))
  }),

  happy('createSession signs in with the email', async (t) => {
    const s = await t.createAccount('byemail')
    const res = t.ok(await t.procedure(createSession, { body: { identifier: s.email, password: s.password } }))
    t.check(res.body.did === s.did, 'Signed in as another DID.')
  }),

  happy('createSession signs in with the DID', async (t) => {
    const s = await t.createAccount('bydid')
    const res = t.ok(await t.procedure(createSession, { body: { identifier: s.did, password: s.password } }))
    t.check(res.body.handle === s.handle, 'Signed in as another handle.')
  }),

  sad('createSession refuses a wrong password', async (t) => {
    const s = await t.createAccount('wrongpw')
    t.fails(await t.procedure(createSession, { body: { identifier: s.handle, password: 'not-the-password' } }), 401, 'AuthenticationRequired')
  }),

  sad('createSession refuses an unknown identifier', async (t) => {
    t.fails(await t.procedure(createSession, { body: { identifier: t.handle('nobody'), password: 'whatever-password' } }), 401, 'AuthenticationRequired')
  }),

  sad('createSession refuses a body without a password', async (t) => {
    t.fails(await t.procedure(createSession, { body: { identifier: t.handle('nopw') } }), 400, 'InvalidRequest')
  }),

  sad('getSession refuses a call without a token', async (t) => {
    t.fails(await t.query(getSession), 401)
  }),

  sad('getSession refuses a malformed token', async (t) => {
    const res = await t.query(getSession, { auth: { bearer: 'not-a-jwt' } })
    t.check(res.status === 400 || res.status === 401, `Expected 400 or 401, got ${res.status}.`)
  }),

  sad('getSession refuses a refresh token', async (t) => {
    const s = await t.createAccount('refasacc')
    const res = await t.query(getSession, { auth: { bearer: s.refreshJwt } })
    t.check(res.status === 400 || res.status === 401, `Expected 400 or 401, got ${res.status}.`)
  }),

  happy('refreshSession rotates both tokens', async (t) => {
    const s = await t.createAccount('refresh')
    const res = t.ok(await t.procedure(refreshSession, { auth: { bearer: s.refreshJwt } }))
    t.check(res.body.did === s.did, 'Refreshed as another DID.')
    t.check(res.body.refreshJwt !== s.refreshJwt, 'The refresh token did not change.')
    t.ok(await t.query(getSession, { label: 'getSession with the new access token', auth: { bearer: res.body.accessJwt } }))
  }),

  sad('refreshSession refuses an access token', async (t) => {
    const s = await t.createAccount('accasref')
    const res = await t.procedure(refreshSession, { auth: { bearer: s.accessJwt } })
    t.check(res.status === 400 || res.status === 401, `Expected 400 or 401, got ${res.status}.`)
  }),

  sad('refreshSession refuses a call without a token', async (t) => {
    t.fails(await t.procedure(refreshSession), 401)
  }),

  happy('deleteSession revokes the refresh token', async (t) => {
    const s = await t.createAccount('signout')
    t.ok(await t.procedure(deleteSession, { auth: { bearer: s.refreshJwt } }))
    const res = await t.procedure(refreshSession, { label: 'refreshSession after deleteSession', auth: { bearer: s.refreshJwt } })
    t.check(res.status >= 400, `The refresh token still works after deleteSession (status ${res.status}).`)
  }),
])

import { happy, sad, suite } from '../../src/scenario.ts'

const admin = { needs: ['admin' as const] }
const adminAndMail = { needs: ['admin' as const, 'mail' as const] }
const UNKNOWN_DID = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa'

export default suite('admin.accounts', [
  happy(
    'getAccountInfo returns the account',
    async (t) => {
      const s = await t.createAccount('info')
      const res = t.ok(await t.query('com.atproto.admin.getAccountInfo', { auth: t.admin(), query: { did: s.did } }))
      t.check(res.body.did === s.did && res.body.handle === s.handle, 'getAccountInfo returned another account.')
      t.check(res.body.email === s.email, `email is ${res.body.email}.`)
    },
    admin,
  ),

  sad('getAccountInfo refuses a call without auth', async (t) => {
    const s = await t.createAccount('noauth')
    t.fails(await t.query('com.atproto.admin.getAccountInfo', { query: { did: s.did } }), 401)
  }),

  sad(
    'getAccountInfo refuses a wrong admin password',
    async (t) => {
      const s = await t.createAccount('wrongpw')
      t.fails(await t.query('com.atproto.admin.getAccountInfo', { auth: { basic: ['admin', 'not-the-password'] }, query: { did: s.did } }), 401)
    },
    admin,
  ),

  sad("getAccountInfo refuses a user's own token", async (t) => {
    const s = await t.createAccount('usertok')
    const res = await t.query('com.atproto.admin.getAccountInfo', { auth: { bearer: s.accessJwt }, query: { did: s.did } })
    t.check(res.status === 401 || res.status === 403, `Expected 401 or 403, got ${res.status}.`)
  }),

  sad(
    'getAccountInfo of an unknown DID fails',
    async (t) => {
      const res = await t.query('com.atproto.admin.getAccountInfo', { auth: t.admin(), query: { did: UNKNOWN_DID } })
      t.check(res.status >= 400 && res.status < 500, `Expected a 4xx, got ${res.status}.`)
    },
    admin,
  ),

  happy(
    'getAccountInfos returns every account asked for',
    async (t) => {
      const a = await t.createAccount('infosa')
      const b = await t.createAccount('infosb')
      const res = t.ok(await t.query('com.atproto.admin.getAccountInfos', { auth: t.admin(), query: { dids: [a.did, b.did] } }))
      const dids = res.body.infos.map((i: { did: string }) => i.did).sort()
      t.check(dids.join() === [a.did, b.did].sort().join(), `getAccountInfos returned ${dids.join(', ')}.`)
    },
    admin,
  ),

  sad(
    'getAccountInfos leaves out a DID it does not hold',
    async (t) => {
      const a = await t.createAccount('infosknown')
      const res = t.ok(await t.query('com.atproto.admin.getAccountInfos', { auth: t.admin(), query: { dids: [a.did, UNKNOWN_DID] } }))
      const dids = res.body.infos.map((i: { did: string }) => i.did)
      t.check(dids.length === 1 && dids[0] === a.did, `getAccountInfos returned ${dids.join(', ') || 'nothing'}.`)
    },
    admin,
  ),

  // searchAccounts is not here: the reference PDS forwards it to a moderation service, so it is not PDS behaviour.

  happy(
    'updateAccountHandle changes the handle',
    async (t) => {
      const s = await t.createAccount('rename')
      const handle = t.handle('renamed')
      t.ok(await t.procedure('com.atproto.admin.updateAccountHandle', { auth: t.admin(), body: { did: s.did, handle } }))
      const info = t.ok(await t.query('com.atproto.admin.getAccountInfo', { auth: t.admin(), query: { did: s.did } }))
      t.check(info.body.handle === handle, `The handle is ${info.body.handle}.`)
    },
    admin,
  ),

  sad(
    'updateAccountHandle refuses a handle that is taken',
    async (t) => {
      const a = await t.createAccount('holder')
      const b = await t.createAccount('wanter')
      t.fails(await t.procedure('com.atproto.admin.updateAccountHandle', { auth: t.admin(), body: { did: b.did, handle: a.handle } }), 400)
    },
    admin,
  ),

  happy(
    'updateAccountEmail changes the email',
    async (t) => {
      const s = await t.createAccount('remail')
      const email = t.email('remailed')
      t.ok(await t.procedure('com.atproto.admin.updateAccountEmail', { auth: t.admin(), body: { account: s.did, email } }))
      const info = t.ok(await t.query('com.atproto.admin.getAccountInfo', { auth: t.admin(), query: { did: s.did } }))
      t.check(info.body.email === email, `The email is ${info.body.email}.`)
    },
    admin,
  ),

  happy(
    'updateAccountEmail clears the email confirmation',
    async (t) => {
      const s = await t.createAccount('reconfirm')
      const mark = await t.mailMark(s.email)
      t.ok(await t.procedure('com.atproto.server.requestEmailConfirmation', { auth: { bearer: s.accessJwt } }))
      const token = await t.mailCode(s.email, mark, /confirm|verif/i)
      t.ok(await t.procedure('com.atproto.server.confirmEmail', { auth: { bearer: s.accessJwt }, body: { email: s.email, token } }))
      const before = t.ok(await t.query('com.atproto.admin.getAccountInfo', { label: 'getAccountInfo before the change', auth: t.admin(), query: { did: s.did } }))
      t.check(before.body.emailConfirmedAt, 'emailConfirmedAt is missing after confirmEmail.')
      t.ok(await t.procedure('com.atproto.admin.updateAccountEmail', { auth: t.admin(), body: { account: s.did, email: t.email('reconfirmed') } }))
      const after = t.ok(await t.query('com.atproto.admin.getAccountInfo', { label: 'getAccountInfo after the change', auth: t.admin(), query: { did: s.did } }))
      t.check(!after.body.emailConfirmedAt, `emailConfirmedAt is still ${after.body.emailConfirmedAt}.`)
    },
    adminAndMail,
  ),

  sad(
    'updateAccountEmail refuses an address another account holds',
    async (t) => {
      const a = await t.createAccount('mailholder')
      const b = await t.createAccount('mailwanter')
      t.fails(await t.procedure('com.atproto.admin.updateAccountEmail', { auth: t.admin(), body: { account: b.did, email: a.email } }), 400)
      const info = t.ok(await t.query('com.atproto.admin.getAccountInfo', { auth: t.admin(), query: { did: b.did } }))
      t.check(info.body.email === b.email, `The email is ${info.body.email}.`)
    },
    admin,
  ),

  happy(
    'updateAccountPassword replaces the password',
    async (t) => {
      const s = await t.createAccount('repass')
      const password = t.password('repassed')
      t.ok(await t.procedure('com.atproto.admin.updateAccountPassword', { auth: t.admin(), body: { did: s.did, password } }))
      t.fails(await t.procedure('com.atproto.server.createSession', { label: 'createSession with the old password', body: { identifier: s.handle, password: s.password } }), 401)
      t.ok(await t.procedure('com.atproto.server.createSession', { label: 'createSession with the new password', body: { identifier: s.handle, password } }))
    },
    admin,
  ),

  happy(
    'updateAccountPassword ends the sessions made with the old password',
    async (t) => {
      const s = await t.createAccount('repassout')
      t.ok(await t.procedure('com.atproto.admin.updateAccountPassword', { auth: t.admin(), body: { did: s.did, password: t.password('repassedout') } }))
      const res = await t.procedure('com.atproto.server.refreshSession', { label: 'refreshSession with the old refresh token', auth: { bearer: s.refreshJwt } })
      t.check(res.status === 400 || res.status === 401, `Expected 400 or 401, got ${res.status}.`)
    },
    admin,
  ),

  happy(
    'deleteAccount removes the account and its repo',
    async (t) => {
      const s = await t.createAccount('removed')
      t.ok(await t.procedure('com.atproto.admin.deleteAccount', { auth: t.admin(), body: { did: s.did } }))
      t.fails(await t.query('com.atproto.sync.getRepoStatus', { label: 'getRepoStatus after delete', query: { did: s.did } }), 400)
      t.fails(await t.query('com.atproto.sync.getRepo', { label: 'getRepo after delete', query: { did: s.did } }), 400, 'RepoNotFound')
      t.fails(await t.query('com.atproto.sync.getLatestCommit', { label: 'getLatestCommit after delete', query: { did: s.did } }), 400, 'RepoNotFound')
      t.fails(await t.procedure('com.atproto.server.createSession', { label: 'createSession after delete', body: { identifier: s.handle, password: s.password } }), 401)
    },
    admin,
  ),

  happy(
    'deleteAccount of a DID it does not hold succeeds',
    async (t) => {
      t.ok(await t.procedure('com.atproto.admin.deleteAccount', { auth: t.admin(), body: { did: UNKNOWN_DID } }))
    },
    admin,
  ),

  sad("deleteAccount refuses a user's own token", async (t) => {
    const s = await t.createAccount('selfdelete')
    const res = await t.procedure('com.atproto.admin.deleteAccount', { auth: { bearer: s.accessJwt }, body: { did: s.did } })
    t.check(res.status === 401 || res.status === 403, `Expected 401 or 403, got ${res.status}.`)
    t.ok(await t.query('com.atproto.sync.getRepoStatus', { label: 'getRepoStatus after the refusal', query: { did: s.did } }))
  }),

  sad('deleteAccount refuses a call without auth', async (t) => {
    const s = await t.createAccount('keep')
    t.fails(await t.procedure('com.atproto.admin.deleteAccount', { body: { did: s.did } }), 401)
    t.ok(await t.query('com.atproto.sync.getRepoStatus', { label: 'getRepoStatus after the refusal', query: { did: s.did } }))
  }),

  happy(
    'sendEmail is answered for an account',
    async (t) => {
      const s = await t.createAccount('mailed')
      const res = await t.procedure('com.atproto.admin.sendEmail', { auth: t.admin(), body: { recipientDid: s.did, senderDid: s.did, content: 'Test message from ditto.', subject: 'ditto' } })
      t.check(res.status < 500, `sendEmail answered ${res.status}.`)
    },
    admin,
  ),
])

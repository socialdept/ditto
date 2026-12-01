import { happy, sad, suite, type Context, type Session } from '../../src/scenario.ts'

const mail = { needs: ['mail' as const] }
// Subjects differ between implementations, so each flow matches a word every one uses.
const CONFIRM = /confirm|verif/i
const RESET = /reset/i
const UPDATE = /update|change/i
const DELETE = /delet/i
const PLC = /plc/i
const SIGNIN = /sign|code/i

/** Confirms the account's email through the emailed code. */
async function confirm(t: Context, s: Session) {
  const mark = await t.mailMark(s.email)
  t.ok(await t.procedure('com.atproto.server.requestEmailConfirmation', { auth: { bearer: s.accessJwt } }))
  const token = await t.mailCode(s.email, mark, CONFIRM)
  t.ok(await t.procedure('com.atproto.server.confirmEmail', { auth: { bearer: s.accessJwt }, body: { email: s.email, token } }))
}

export default suite('server.email', [
  happy(
    'confirmEmail confirms the address with the emailed code',
    async (t) => {
      const s = await t.createAccount('confirm')
      await confirm(t, s)
      const session = t.ok(await t.query('com.atproto.server.getSession', { auth: { bearer: s.accessJwt } }))
      t.check(session.body.emailConfirmed === true, `emailConfirmed is ${session.body.emailConfirmed}.`)
    },
    mail,
  ),

  sad(
    'confirmEmail refuses a wrong code',
    async (t) => {
      const s = await t.createAccount('confirmbad')
      const mark = await t.mailMark(s.email)
      t.ok(await t.procedure('com.atproto.server.requestEmailConfirmation', { auth: { bearer: s.accessJwt } }))
      await t.mailCode(s.email, mark, CONFIRM)
      t.fails(await t.procedure('com.atproto.server.confirmEmail', { auth: { bearer: s.accessJwt }, body: { email: s.email, token: 'AAAAA-BBBBB' } }), 400)
    },
    mail,
  ),

  happy(
    'resetPassword sets a new password with the emailed code',
    async (t) => {
      const s = await t.createAccount('reset')
      const mark = await t.mailMark(s.email)
      t.ok(await t.procedure('com.atproto.server.requestPasswordReset', { body: { email: s.email } }))
      const token = await t.mailCode(s.email, mark, RESET)
      const password = t.password('reset-new')
      t.ok(await t.procedure('com.atproto.server.resetPassword', { body: { token, password } }))
      t.fails(await t.procedure('com.atproto.server.createSession', { label: 'createSession with the old password', body: { identifier: s.handle, password: s.password } }), 401)
      t.ok(await t.procedure('com.atproto.server.createSession', { label: 'createSession with the new password', body: { identifier: s.handle, password } }))
      const res = await t.procedure('com.atproto.server.refreshSession', { label: 'refreshSession with the old refresh token', auth: { bearer: s.refreshJwt } })
      t.check(res.status === 400 || res.status === 401, `The old refresh token still works, refreshSession answered ${res.status}.`)
    },
    mail,
  ),

  sad(
    'resetPassword refuses a wrong code',
    async (t) => {
      const s = await t.createAccount('resetbad')
      const mark = await t.mailMark(s.email)
      t.ok(await t.procedure('com.atproto.server.requestPasswordReset', { body: { email: s.email } }))
      await t.mailCode(s.email, mark, RESET)
      t.fails(await t.procedure('com.atproto.server.resetPassword', { body: { token: 'AAAAA-BBBBB', password: t.password('never') } }), 400)
      t.ok(await t.procedure('com.atproto.server.createSession', { label: 'createSession with the old password', body: { identifier: s.handle, password: s.password } }))
    },
    mail,
  ),

  sad('requestPasswordReset for an unknown address does not error', async (t) => {
    const res = await t.procedure('com.atproto.server.requestPasswordReset', { body: { email: t.email('nobody') } })
    t.check(res.status < 500, `requestPasswordReset answered ${res.status}.`)
  }),

  happy(
    'updateEmail changes a confirmed address with the emailed code',
    async (t) => {
      const s = await t.createAccount('update')
      await confirm(t, s)
      const mark = await t.mailMark(s.email)
      const req = t.ok(await t.procedure('com.atproto.server.requestEmailUpdate', { auth: { bearer: s.accessJwt } }))
      t.check(req.body.tokenRequired === true, `tokenRequired is ${req.body.tokenRequired} for a confirmed address.`)
      const token = await t.mailCode(s.email, mark, UPDATE)
      const email = t.email('updated')
      t.ok(await t.procedure('com.atproto.server.updateEmail', { auth: { bearer: s.accessJwt }, body: { email, token } }))
      const session = t.ok(await t.query('com.atproto.server.getSession', { auth: { bearer: s.accessJwt } }))
      t.check(session.body.email === email, `The email is ${session.body.email}.`)
    },
    mail,
  ),

  sad(
    'updateEmail of a confirmed address refuses a call without the code',
    async (t) => {
      const s = await t.createAccount('updatenotok')
      await confirm(t, s)
      t.fails(await t.procedure('com.atproto.server.updateEmail', { auth: { bearer: s.accessJwt }, body: { email: t.email('sneaky') } }), 400, 'TokenRequired')
    },
    mail,
  ),

  happy(
    'deleteAccount removes the account with the emailed code',
    async (t) => {
      const s = await t.createAccount('delete')
      const mark = await t.mailMark(s.email)
      t.ok(await t.procedure('com.atproto.server.requestAccountDelete', { auth: { bearer: s.accessJwt } }))
      const token = await t.mailCode(s.email, mark, DELETE)
      t.ok(await t.procedure('com.atproto.server.deleteAccount', { body: { did: s.did, password: s.password, token } }))
      t.fails(await t.query('com.atproto.sync.getRepoStatus', { label: 'getRepoStatus after delete', query: { did: s.did } }), 400)
      t.fails(await t.procedure('com.atproto.server.createSession', { label: 'createSession after delete', body: { identifier: s.handle, password: s.password } }), 401)
    },
    mail,
  ),

  sad(
    'deleteAccount refuses a wrong code',
    async (t) => {
      const s = await t.createAccount('deletebad')
      const mark = await t.mailMark(s.email)
      t.ok(await t.procedure('com.atproto.server.requestAccountDelete', { auth: { bearer: s.accessJwt } }))
      await t.mailCode(s.email, mark, DELETE)
      t.fails(await t.procedure('com.atproto.server.deleteAccount', { body: { did: s.did, password: s.password, token: 'AAAAA-BBBBB' } }), 400)
      t.ok(await t.query('com.atproto.sync.getRepoStatus', { label: 'getRepoStatus after the refusal', query: { did: s.did } }))
    },
    mail,
  ),

  happy(
    'email sign-in codes are asked for, sent and accepted',
    async (t) => {
      // How MOOver signs in to a PDS with email 2FA, such as bsky.social: a sign-in without the code makes the PDS send it.
      const s = await t.createAccount('twofa')
      await confirm(t, s)
      const mark = await t.mailMark(s.email)
      t.ok(await t.procedure('com.atproto.server.requestEmailUpdate', { auth: { bearer: s.accessJwt } }))
      const token = await t.mailCode(s.email, mark, UPDATE)
      t.ok(await t.procedure('com.atproto.server.updateEmail', { label: 'turn on email sign-in codes', auth: { bearer: s.accessJwt }, body: { email: s.email, emailAuthFactor: true, token } }))
      const signin = await t.mailMark(s.email)
      t.fails(await t.procedure('com.atproto.server.createSession', { label: 'createSession without the code', body: { identifier: s.handle, password: s.password } }), 401, 'AuthFactorTokenRequired')
      const code = await t.mailCode(s.email, signin, SIGNIN)
      t.fails(await t.procedure('com.atproto.server.createSession', { label: 'createSession with a wrong code', body: { identifier: s.handle, password: s.password, authFactorToken: 'AAAAA-BBBBB' } }), 400, 'InvalidToken')
      t.ok(await t.procedure('com.atproto.server.createSession', { label: 'createSession with the code', body: { identifier: s.did, password: s.password, authFactorToken: code } }))
    },
    mail,
  ),

  happy(
    'signPlcOperation signs an operation with the emailed code',
    async (t) => {
      const s = await t.createAccount('plcsign')
      const mark = await t.mailMark(s.email)
      t.ok(await t.procedure('com.atproto.identity.requestPlcOperationSignature', { auth: { bearer: s.accessJwt } }))
      const token = await t.mailCode(s.email, mark, PLC)
      const res = t.ok(await t.procedure('com.atproto.identity.signPlcOperation', { auth: { bearer: s.accessJwt }, body: { token } }))
      const op = res.body.operation
      t.check(op?.type === 'plc_operation' && typeof op.sig === 'string' && typeof op.prev === 'string', 'The operation is not a signed plc_operation that follows the last one.')
    },
    mail,
  ),

  sad(
    'signPlcOperation refuses a wrong code',
    async (t) => {
      const s = await t.createAccount('plcbad')
      const mark = await t.mailMark(s.email)
      t.ok(await t.procedure('com.atproto.identity.requestPlcOperationSignature', { auth: { bearer: s.accessJwt } }))
      await t.mailCode(s.email, mark, PLC)
      t.fails(await t.procedure('com.atproto.identity.signPlcOperation', { auth: { bearer: s.accessJwt }, body: { token: 'AAAAA-BBBBB' } }), 400)
    },
    mail,
  ),
])

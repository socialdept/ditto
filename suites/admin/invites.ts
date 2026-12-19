import { happy, sad, suite } from '../../src/scenario.ts'

const admin = { needs: ['admin' as const] }
/** Every invite code on the server comes back, so only the ones the scenario made are compared. */
const ignoreCodes = ['codes', 'cursor']

type Code = { code: string; disabled: boolean; available: number }

export default suite('admin.invites', [
  happy(
    'createInviteCode makes a code getInviteCodes lists',
    async (t) => {
      const res = t.ok(await t.procedure('com.atproto.server.createInviteCode', { auth: t.admin(), body: { useCount: 2 } }))
      t.check(typeof res.body.code === 'string', 'createInviteCode returned no code.')
      const list = t.ok(await t.query('com.atproto.admin.getInviteCodes', { auth: t.admin(), ignore: ignoreCodes, query: { limit: 500 } }))
      const found = (list.body.codes as Code[]).find((c) => c.code === res.body.code)
      t.check(found, 'getInviteCodes does not list the new code.')
      t.check(found!.available === 2 && !found!.disabled, `The code has available ${found!.available}, disabled ${found!.disabled}.`)
    },
    admin,
  ),

  happy(
    'createInviteCodes makes the number of codes asked for',
    async (t) => {
      const res = t.ok(await t.procedure('com.atproto.server.createInviteCodes', { auth: t.admin(), body: { codeCount: 3, useCount: 1 } }))
      t.check(res.body.codes?.[0]?.codes?.length === 3, `createInviteCodes made ${res.body.codes?.[0]?.codes?.length} codes.`)
    },
    admin,
  ),

  happy(
    'disableInviteCodes disables a code',
    async (t) => {
      const res = t.ok(await t.procedure('com.atproto.server.createInviteCode', { auth: t.admin(), body: { useCount: 1 } }))
      t.ok(await t.procedure('com.atproto.admin.disableInviteCodes', { auth: t.admin(), body: { codes: [res.body.code] } }))
      const list = t.ok(await t.query('com.atproto.admin.getInviteCodes', { auth: t.admin(), ignore: ignoreCodes, query: { limit: 500 } }))
      const found = (list.body.codes as Code[]).find((c) => c.code === res.body.code)
      t.check(found?.disabled === true, `The code is ${found ? 'not disabled' : 'missing'}.`)
    },
    admin,
  ),

  happy(
    'disableAccountInvites and enableAccountInvites flip invitesDisabled',
    async (t) => {
      const s = await t.createAccount('invitee')
      t.ok(await t.procedure('com.atproto.admin.disableAccountInvites', { auth: t.admin(), body: { account: s.did } }))
      const off = t.ok(await t.query('com.atproto.admin.getAccountInfo', { label: 'getAccountInfo after disabling', auth: t.admin(), query: { did: s.did } }))
      t.check(off.body.invitesDisabled === true, `invitesDisabled is ${off.body.invitesDisabled}.`)
      t.ok(await t.procedure('com.atproto.admin.enableAccountInvites', { auth: t.admin(), body: { account: s.did } }))
      const on = t.ok(await t.query('com.atproto.admin.getAccountInfo', { label: 'getAccountInfo after enabling', auth: t.admin(), query: { did: s.did } }))
      t.check(!on.body.invitesDisabled, `invitesDisabled is ${on.body.invitesDisabled}.`)
    },
    admin,
  ),

  happy(
    'an account can sign up with an invite code',
    async (t) => {
      const res = t.ok(await t.procedure('com.atproto.server.createInviteCode', { auth: t.admin(), body: { useCount: 1 } }))
      await t.createAccount('withcode', { inviteCode: res.body.code })
    },
    admin,
  ),

  sad(
    'createAccount refuses a disabled invite code',
    async (t) => {
      const res = t.ok(await t.procedure('com.atproto.server.createInviteCode', { auth: t.admin(), body: { useCount: 1 } }))
      t.ok(await t.procedure('com.atproto.admin.disableInviteCodes', { auth: t.admin(), body: { codes: [res.body.code] } }))
      const name = 'disabled'
      t.fails(await t.procedure('com.atproto.server.createAccount', { body: { handle: t.handle(name), email: t.email(name), password: t.password(name), inviteCode: res.body.code } }), 400)
    },
    admin,
  ),

  sad('createAccount refuses an invite code that does not exist', async (t) => {
    const name = 'nocode'
    t.fails(await t.procedure('com.atproto.server.createAccount', { body: { handle: t.handle(name), email: t.email(name), password: t.password(name), inviteCode: 'not-a-real-invite-code' } }), 400, 'InvalidInviteCode')
  }),

  sad(
    'createAccount refuses an invite code with no uses left',
    async (t) => {
      const res = t.ok(await t.procedure('com.atproto.server.createInviteCode', { auth: t.admin(), body: { useCount: 1 } }))
      await t.createAccount('usedfirst', { inviteCode: res.body.code })
      const name = 'usedsecond'
      t.fails(await t.procedure('com.atproto.server.createAccount', { body: { handle: t.handle(name), email: t.email(name), password: t.password(name), inviteCode: res.body.code } }), 400, 'InvalidInviteCode')
    },
    admin,
  ),

  happy(
    'getInviteCodes lists the account that used a code',
    async (t) => {
      const res = t.ok(await t.procedure('com.atproto.server.createInviteCode', { auth: t.admin(), body: { useCount: 2 } }))
      const s = await t.createAccount('codeuser', { inviteCode: res.body.code })
      const list = t.ok(await t.query('com.atproto.admin.getInviteCodes', { auth: t.admin(), ignore: ignoreCodes, query: { limit: 500 } }))
      const found = (list.body.codes as (Code & { uses: { usedBy: string }[] })[]).find((c) => c.code === res.body.code)
      t.check(found, 'getInviteCodes does not list the code.')
      // available is the use count the code was made with. What is left is available minus the uses.
      t.check(found!.available === 2, `The code has available ${found!.available}, where it was made with 2.`)
      t.check(found!.uses.length === 1 && found!.uses[0]?.usedBy === s.did, `The code's uses are ${JSON.stringify(found!.uses)}.`)
    },
    admin,
  ),

  happy(
    'getAccountInfo names no other code than the one an account signed up with',
    async (t) => {
      const res = t.ok(await t.procedure('com.atproto.server.createInviteCode', { auth: t.admin(), body: { useCount: 1 } }))
      const s = await t.createAccount('invitedby', { inviteCode: res.body.code })
      const info = t.ok(await t.query('com.atproto.admin.getAccountInfo', { auth: t.admin(), query: { did: s.did } }))
      // invitedBy is optional. The reference fills it in only when it requires invite codes, so it is checked when present.
      if (info.body.invitedBy !== undefined) t.check(info.body.invitedBy?.code === res.body.code, `invitedBy is ${JSON.stringify(info.body.invitedBy)}.`)
    },
    admin,
  ),

  happy(
    'getAccountInviteCodes lists the codes made for the account',
    async (t) => {
      const s = await t.createAccount('acctcodes')
      const make = async (label: string) => t.ok(await t.procedure('com.atproto.server.createInviteCode', { label, auth: t.admin(), body: { useCount: 1, forAccount: s.did } })).body.code as string
      const open = await make('createInviteCode, a code left open')
      const used = await make('createInviteCode, a code that gets used')
      const disabled = await make('createInviteCode, a code that gets disabled')
      t.ok(await t.procedure('com.atproto.admin.disableInviteCodes', { auth: t.admin(), body: { codes: [disabled] } }))
      const user = await t.createAccount('acctcodeuser', { inviteCode: used })
      const auth = { bearer: s.accessJwt }

      const unused = t.ok(await t.query('com.atproto.server.getAccountInviteCodes', { label: 'getAccountInviteCodes without the used codes', auth, query: { includeUsed: 'false', createAvailable: 'false' }, ignore: ignoreCodes }))
      const listed = (unused.body.codes as Code[]).map((c) => c.code)
      t.check(listed.includes(open), 'The open code is not listed with includeUsed false.')
      t.check(!listed.includes(used), 'The used code is listed with includeUsed false.')
      t.check(!listed.includes(disabled), 'The disabled code is listed with includeUsed false.')

      // includeUsed defaults to true.
      const all = t.ok(await t.query('com.atproto.server.getAccountInviteCodes', { label: 'getAccountInviteCodes', auth, query: { createAvailable: 'false' }, ignore: ignoreCodes }))
      const codes = all.body.codes as (Code & { forAccount: string; uses: { usedBy: string }[] })[]
      const usedCode = codes.find((c) => c.code === used)
      t.check(codes.some((c) => c.code === open), 'The open code is not listed.')
      t.check(usedCode?.uses.length === 1 && usedCode.uses[0]?.usedBy === user.did, `The used code's uses are ${JSON.stringify(usedCode?.uses)}.`)
      t.check(!codes.some((c) => c.code === disabled), 'The disabled code is listed.')
      t.check(codes.every((c) => c.forAccount === s.did), 'A listed code is for another account.')
    },
    admin,
  ),

  sad('getAccountInviteCodes refuses a call without auth', async (t) => {
    t.fails(await t.query('com.atproto.server.getAccountInviteCodes'), 401)
  }),

  sad('createInviteCode refuses a call without auth', async (t) => {
    t.fails(await t.procedure('com.atproto.server.createInviteCode', { body: { useCount: 1 } }), 401)
  }),

  sad('getInviteCodes refuses a call without auth', async (t) => {
    t.fails(await t.query('com.atproto.admin.getInviteCodes'), 401)
  }),
])

import { happy, race, sad, suite } from '../../src/scenario.ts'

const create = 'com.atproto.server.createAccount'

export default suite('server.accounts', [
  happy('describeServer lists the handle domains', async (t) => {
    const res = t.ok(await t.query('com.atproto.server.describeServer', { ignore: ['contact', 'links', 'phoneVerificationRequired', 'blobUploadLimit'] }))
    t.check(res.body.did?.startsWith('did:'), 'describeServer has no did.')
    t.check(Array.isArray(res.body.availableUserDomains), 'describeServer has no availableUserDomains.')
  }),

  happy('createAccount returns a session for the new account', async (t) => {
    const s = await t.createAccount('alice')
    t.check(s.did.startsWith('did:plc:'), `Expected a did:plc, got ${s.did}.`)
    t.check(s.handle === t.handle('alice'), `Handle came back as ${s.handle}.`)
    const session = t.ok(await t.query('com.atproto.server.getSession', { auth: { bearer: s.accessJwt } }))
    t.check(session.body.did === s.did, 'getSession returned another DID.')
    t.check(session.body.email === s.email, 'getSession returned another email.')
  }),

  happy('createAccount normalizes the handle to lowercase', async (t) => {
    const handle = t.handle('mixed')
    const res = t.ok(await t.procedure(create, { body: { handle: handle.toUpperCase(), email: t.email('mixed'), password: t.password('mixed') } }))
    t.check(res.body.handle === handle, `Handle came back as ${res.body.handle}.`)
  }),

  sad('createAccount refuses a handle that is taken', async (t) => {
    await t.createAccount('taken')
    t.fails(await t.procedure(create, { body: { handle: t.handle('taken'), email: t.email('taken2'), password: t.password('taken2') } }), 400)
  }),

  sad('createAccount refuses an email that is taken', async (t) => {
    await t.createAccount('mail')
    t.fails(await t.procedure(create, { body: { handle: t.handle('mail2'), email: t.email('mail'), password: t.password('mail2') } }), 400)
  }),

  sad('two createAccounts racing for one handle create one account', async (t) => {
    const handle = t.handle('racehandle')
    const signUp = (name: string) => () => t.procedure(create, { label: 'createAccount racing for the same handle', quiet: true, body: { handle, email: t.email(name), password: t.password(name) } })
    const [won, lost] = await race(t, [signUp('racehandle1'), signUp('racehandle2')])
    t.ok(won!)
    t.fails(lost!, 400)
    const resolved = t.ok(await t.query('com.atproto.identity.resolveHandle', { label: 'resolveHandle after the race', query: { handle } }))
    t.check(resolved.body.did === won!.body.did, `The handle resolves to ${resolved.body.did}, the account created was ${won!.body.did}.`)
  }),

  sad('two createAccounts racing for one email create one account', async (t) => {
    const email = t.email('raceemail')
    const signUp = (name: string) => () => t.procedure(create, { label: 'createAccount racing for the same email', quiet: true, body: { handle: t.handle(name), email, password: t.password(name) } })
    const [won, lost] = await race(t, [signUp('raceemail1'), signUp('raceemail2')])
    t.ok(won!)
    t.fails(lost!, 400)
  }),

  sad('createAccount refuses a handle with invalid syntax', async (t) => {
    t.fails(await t.procedure(create, { body: { handle: `bad_handle!.${t.target.handleDomain}`, email: t.email('syntax'), password: t.password('syntax') } }), 400)
  }),

  sad('createAccount refuses a handle outside the handle domains', async (t) => {
    t.fails(await t.procedure(create, { body: { handle: `outside${t.tag}.example.com`, email: t.email('outside'), password: t.password('outside') } }), 400)
  }),

  sad('createAccount refuses a handle label that is too short', async (t) => {
    t.fails(await t.procedure(create, { body: { handle: `ab.${t.target.handleDomain}`, email: t.email('short'), password: t.password('short') } }), 400)
  }),

  sad('createAccount refuses an invalid email', async (t) => {
    t.fails(await t.procedure(create, { body: { handle: t.handle('bademail'), email: 'not-an-email', password: t.password('bademail') } }), 400)
  }),

  sad('createAccount refuses a body without a handle', async (t) => {
    t.fails(await t.procedure(create, { body: { email: t.email('nohandle'), password: t.password('nohandle') } }), 400, 'InvalidRequest')
  }),

  sad('createAccount refuses a body that is not JSON', async (t) => {
    t.fails(await t.procedure(create, { bytes: { data: new TextEncoder().encode('{not json'), type: 'application/json' } }), 400)
  }),

  sad('createAccount refuses a GET', async (t) => {
    const res = await t.query(create, { label: 'GET createAccount' })
    t.check(res.status >= 400 && res.status < 500, `Expected a 4xx, got ${res.status}.`)
  }),

  sad('an unknown method is not implemented', async (t) => {
    const res = await t.query('com.example.ditto.doesNotExist')
    t.check(res.status >= 400, `Expected an error, got ${res.status}.`)
  }),
])

import { happy, sad, suite, type Context } from '../../src/scenario.ts'

// Handles on the PDS's own handle domains, from sign-up to resolution. The handle rules come from the handle spec
// (https://atproto.com/specs/handle) and the error names from the lexicons. Limits the spec leaves to the PDS, such as
// the length of the name before the domain or reserved names, are checked by status only, so --compare shows the rest.

const create = 'com.atproto.server.createAccount'
const update = 'com.atproto.identity.updateHandle'
const resolve = 'com.atproto.identity.resolveHandle'

/** createAccount with a given handle and a fresh email and password. */
const signUp = (t: Context, name: string, handle: string, label?: string) =>
  t.procedure(create, { label: label ?? `createAccount ${name}`, body: { handle, email: t.email(name), password: t.password(name) } })

/** A name before the handle domain of exactly `length` characters, unique to the run. */
const nameOfLength = (t: Context, length: number) => `${'h'.repeat(Math.max(0, length - t.tag.length))}${t.tag}`.slice(-length)

/** GET /.well-known/atproto-did as the given host. The DID comes back as plain text. */
async function wellKnown(t: Context, host: string, label: string) {
  const res = await t.http('GET', '/.well-known/atproto-did', { label, headers: { host } })
  return { res, did: res.bytes ? new TextDecoder().decode(res.bytes).trim() : undefined }
}

// Handle spec: these TLDs are not allowed for registered handles.
const DISALLOWED_TLDS = ['alt', 'arpa', 'example', 'internal', 'invalid', 'local', 'localhost', 'onion']

export default suite('server.handles', [
  // describeServer

  happy('describeServer offers the handle domain new accounts use', async (t) => {
    const res = t.ok(await t.query('com.atproto.server.describeServer', { ignore: ['contact', 'links', 'phoneVerificationRequired', 'blobUploadLimit', 'did'] }))
    const domains: string[] = res.body.availableUserDomains ?? []
    t.check(domains.length > 0, 'describeServer offers no handle domains.')
    t.check(domains.every((d) => d.startsWith('.')), `Every handle domain starts with a dot, got ${domains.join(', ')}.`)
    t.check(domains.includes(`.${t.target.handleDomain}`), `describeServer does not offer .${t.target.handleDomain}, got ${domains.join(', ')}.`)
  }),

  // createAccount: handles it takes

  happy('createAccount takes a handle with a hyphen', async (t) => {
    const handle = `a-b${t.tag}.${t.target.handleDomain}`
    const res = t.ok(await signUp(t, 'hyphen', handle))
    t.check(res.body.handle === handle, `Handle came back as ${res.body.handle}.`)
  }),

  happy('createAccount takes a handle that starts with a digit', async (t) => {
    const handle = `0x${t.tag}.${t.target.handleDomain}`
    const res = t.ok(await signUp(t, 'digit', handle))
    t.check(res.body.handle === handle, `Handle came back as ${res.body.handle}.`)
  }),

  happy('createAccount takes an 18 character name', async (t) => {
    const handle = `${nameOfLength(t, 18)}.${t.target.handleDomain}`
    const res = t.ok(await signUp(t, 'long18', handle))
    t.check(res.body.handle === handle, `Handle came back as ${res.body.handle}.`)
  }),

  happy('createAccount puts the handle in the DID document', async (t) => {
    const s = await t.createAccount('didhandle')
    const data = await t.plcData(s.did)
    t.check(data.alsoKnownAs?.includes(`at://${s.handle}`), `The DID document names ${data.alsoKnownAs?.join(', ')}.`)
  }, { needs: ['plc'] }),

  // createAccount: handles it refuses

  sad('createAccount refuses a name over 18 characters', async (t) => {
    t.fails(await signUp(t, 'long19', `${nameOfLength(t, 19)}.${t.target.handleDomain}`), 400, 'InvalidHandle')
  }),

  sad('createAccount refuses a dot before the handle domain', async (t) => {
    t.fails(await signUp(t, 'dotted', `a.${t.handle('dotted')}`), 400, 'InvalidHandle')
  }),

  // Syntax the handle spec rules out. The lexicon marks the field as a handle, so a PDS may refuse these while it
  // validates the request, before its own handle checks: by status only.

  sad('createAccount refuses a handle that starts with a hyphen', async (t) => {
    t.fails(await signUp(t, 'lead', `-lead${t.tag}.${t.target.handleDomain}`), 400)
  }),

  sad('createAccount refuses a handle that ends a label with a hyphen', async (t) => {
    t.fails(await signUp(t, 'trail', `trail${t.tag}-.${t.target.handleDomain}`), 400)
  }),

  sad('createAccount refuses a handle over 253 characters', async (t) => {
    const handle = `${'a'.repeat(60)}.${'b'.repeat(60)}.${'c'.repeat(60)}.${'d'.repeat(60)}.${t.target.handleDomain}`
    t.fails(await signUp(t, 'huge', handle), 400)
  }),

  sad('createAccount refuses an empty handle', async (t) => {
    t.fails(await signUp(t, 'empty', ''), 400)
  }),

  sad('createAccount refuses a handle with a space', async (t) => {
    t.fails(await signUp(t, 'space', `sp ace${t.tag}.${t.target.handleDomain}`), 400)
  }),

  sad('createAccount refuses a handle with a disallowed TLD', async (t) => {
    for (const tld of DISALLOWED_TLDS) {
      t.fails(await signUp(t, `tld${tld}`, `tld${t.tag}.${tld}`, `createAccount .${tld}`), 400, 'InvalidHandle')
    }
  }),

  sad('createAccount refuses the bare handle domain', async (t) => {
    t.fails(await signUp(t, 'bare', t.target.handleDomain), 400)
  }),

  sad('createAccount refuses a handle that only differs in case from a taken one', async (t) => {
    const s = await t.createAccount('cased')
    t.fails(await signUp(t, 'cased2', s.handle.toUpperCase()), 400)
  }),

  sad('createAccount refuses a reserved name', async (t) => {
    // The spec leaves reserved names to the PDS. This compares the reference's list, which holds "admin".
    t.fails(await signUp(t, 'reserved', `admin.${t.target.handleDomain}`), 400)
  }),

  sad('createAccount refuses a handle on a domain the PDS does not offer', async (t) => {
    t.fails(await signUp(t, 'foreign', `foreign${t.tag}.example.com`), 400, 'UnsupportedDomain')
  }),

  sad('createAccount refuses a handle under a subdomain of the handle domain', async (t) => {
    t.fails(await signUp(t, 'subdom', `x${t.tag}.sub.${t.target.handleDomain}`), 400, 'InvalidHandle')
  }),

  // resolveHandle

  happy('resolveHandle resolves a handle given in uppercase', async (t) => {
    const s = await t.createAccount('upper')
    const res = t.ok(await t.query(resolve, { query: { handle: s.handle.toUpperCase() } }))
    t.check(res.body.did === s.did, `resolveHandle returned ${res.body.did}.`)
  }),

  sad('resolveHandle of an unknown handle on the handle domain is HandleNotFound', async (t) => {
    t.fails(await t.query(resolve, { query: { handle: t.handle('missing') } }), 400, 'HandleNotFound')
  }),

  sad('resolveHandle refuses a call without a handle', async (t) => {
    t.fails(await t.query(resolve, { label: 'resolveHandle without a handle' }), 400)
  }),

  // /.well-known/atproto-did

  happy('atproto-did answers with the DID for a handle on the handle domain', async (t) => {
    const s = await t.createAccount('wellknown')
    const { res, did } = await wellKnown(t, s.handle, 'atproto-did of the handle')
    t.check(res.status === 200, `atproto-did answered ${res.status}.`)
    t.check(did === s.did, `atproto-did returned ${did}.`)
  }),

  sad('atproto-did of an unknown handle on the handle domain is not found', async (t) => {
    const { res } = await wellKnown(t, t.handle('nobody'), 'atproto-did of an unknown handle')
    t.check(res.status >= 400 && res.status < 500, `Expected a 4xx, got ${res.status}.`)
  }),

  sad('atproto-did of a host off the handle domains is not found', async (t) => {
    const { res } = await wellKnown(t, `elsewhere${t.tag}.example.com`, 'atproto-did of a foreign host')
    t.check(res.status >= 400 && res.status < 500, `Expected a 4xx, got ${res.status}.`)
  }),

  // updateHandle

  happy('updateHandle lowercases the new handle', async (t) => {
    const s = await t.createAccount('upcase')
    const handle = t.handle('upcased')
    t.ok(await t.procedure(update, { auth: { bearer: s.accessJwt }, body: { handle: handle.toUpperCase() } }))
    const session = t.ok(await t.query('com.atproto.server.getSession', { auth: { bearer: s.accessJwt } }))
    t.check(session.body.handle === handle, `getSession says ${session.body.handle}.`)
  }),

  happy('updateHandle to the current handle is accepted', async (t) => {
    const s = await t.createAccount('same')
    t.ok(await t.procedure(update, { auth: { bearer: s.accessJwt }, body: { handle: s.handle } }))
  }),

  happy('updateHandle moves atproto-did and the DID document to the new handle', async (t) => {
    const s = await t.createAccount('wkmove')
    const handle = t.handle('wkmoved')
    t.ok(await t.procedure(update, { auth: { bearer: s.accessJwt }, body: { handle } }))
    const now = await wellKnown(t, handle, 'atproto-did of the new handle')
    t.check(now.res.status === 200 && now.did === s.did, `The new handle answered ${now.res.status} with ${now.did}.`)
    const old = await wellKnown(t, s.handle, 'atproto-did of the old handle')
    t.check(old.res.status >= 400, `The old handle still answers ${old.res.status}.`)
    const data = await t.plcData(s.did)
    t.check(data.alsoKnownAs?.includes(`at://${handle}`), `The DID document names ${data.alsoKnownAs?.join(', ')}.`)
    t.check(!data.alsoKnownAs?.includes(`at://${s.handle}`), 'The DID document still names the old handle.')
  }, { needs: ['plc'] }),

  sad('updateHandle refuses a name over 18 characters', async (t) => {
    const s = await t.createAccount('uplong')
    t.fails(await t.procedure(update, { auth: { bearer: s.accessJwt }, body: { handle: `${nameOfLength(t, 19)}.${t.target.handleDomain}` } }), 400)
  }),

  sad('updateHandle refuses a dot before the handle domain', async (t) => {
    const s = await t.createAccount('updot')
    t.fails(await t.procedure(update, { auth: { bearer: s.accessJwt }, body: { handle: `a.${t.handle('updot2')}` } }), 400)
  }),

  sad('updateHandle refuses a handle with a disallowed TLD', async (t) => {
    const s = await t.createAccount('uptld')
    t.fails(await t.procedure(update, { auth: { bearer: s.accessJwt }, body: { handle: `uptld${t.tag}.internal` } }), 400)
  }),

  sad('updateHandle refuses a reserved name', async (t) => {
    const s = await t.createAccount('upres')
    t.fails(await t.procedure(update, { auth: { bearer: s.accessJwt }, body: { handle: `admin.${t.target.handleDomain}` } }), 400)
  }),

  sad('updateHandle refuses a handle elsewhere that does not resolve to the account', async (t) => {
    const s = await t.createAccount('upext')
    t.fails(await t.procedure(update, { auth: { bearer: s.accessJwt }, body: { handle: `upext${t.tag}.example.com` } }), 400)
  }),

  sad('updateHandle refuses a call without auth', async (t) => {
    t.fails(await t.procedure(update, { body: { handle: t.handle('noauth') } }), 401)
  }),

  sad('updateHandle refuses a body without a handle', async (t) => {
    const s = await t.createAccount('upnone')
    t.fails(await t.procedure(update, { auth: { bearer: s.accessJwt }, body: {} }), 400)
  }),

  // /tls-check, the ask endpoint the reference PDS's installer gives Caddy for on-demand TLS. Not in the spec, so these
  // check only that a certificate is allowed for the PDS's own names and refused for anything else.

  happy('tls-check allows the hostname', async (t) => {
    const host = t.target.publicHost ?? new URL(t.target.url).hostname
    t.ok(await t.http('GET', `/tls-check?domain=${host}`, { label: 'tls-check of the hostname' }))
  }),

  happy('tls-check allows a handle an account holds', async (t) => {
    const s = await t.createAccount('tlsheld')
    t.ok(await t.http('GET', `/tls-check?domain=${s.handle}`, { label: 'tls-check of a held handle' }))
  }),

  sad('tls-check refuses an unknown handle on the handle domain', async (t) => {
    const res = await t.http('GET', `/tls-check?domain=${t.handle('tlsnone')}`, { label: 'tls-check of an unknown handle' })
    t.check(res.status >= 400 && res.status < 500, `Expected a 4xx, got ${res.status}.`)
  }),

  sad('tls-check refuses a domain the PDS does not serve', async (t) => {
    const res = await t.http('GET', `/tls-check?domain=tls${t.tag}.example.com`, { label: 'tls-check of a foreign domain' })
    t.check(res.status >= 400 && res.status < 500, `Expected a 4xx, got ${res.status}.`)
  }),

  sad('tls-check refuses a call without a domain', async (t) => {
    const res = await t.http('GET', '/tls-check', { label: 'tls-check without a domain' })
    t.check(res.status >= 400 && res.status < 500, `Expected a 4xx, got ${res.status}.`)
  }),
])

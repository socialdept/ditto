import { P256Keypair } from '@atproto/crypto'
import { happy, sad, suite, type Context, type Session } from '../../src/scenario.ts'
import { verifyServiceJwt } from '../../src/verify.ts'

const plc = { needs: ['plc' as const] }
const plcMail = { needs: ['plc' as const, 'mail' as const] }
const AUD = 'did:web:service.ditto.test'
const LXM = 'com.atproto.repo.listRecords'

/** A did:plc made from the run's handle for `name`, the same on every target, that no account holds. */
function unusedDid(t: Context, name: string) {
  const hash = new Bun.CryptoHasher('sha256').update(t.handle(name)).digest()
  const base32 = 'abcdefghijklmnopqrstuvwxyz234567'
  return `did:plc:${Array.from(hash.subarray(0, 24), (b) => base32[b % 32]).join('')}`
}

/** A PLC operation the account's own PDS signs with these verification methods, the rest carried forward. */
async function signMethods(t: Context, s: Session, verificationMethods: Record<string, string>) {
  const auth = { bearer: s.accessJwt }
  const mark = await t.mailMark(s.email)
  t.ok(await t.procedure('com.atproto.identity.requestPlcOperationSignature', { auth }))
  const token = await t.mailCode(s.email, mark, /plc/i)
  const signed = t.ok(await t.procedure('com.atproto.identity.signPlcOperation', { auth, body: { token, verificationMethods }, ignore: ['operation.verificationMethods'] }))
  return signed.body.operation
}

export default suite('server.identity', [
  happy(
    'getServiceAuth issues a token signed by the account key',
    async (t) => {
      const s = await t.createAccount('svcauth')
      const res = t.ok(await t.query('com.atproto.server.getServiceAuth', { auth: { bearer: s.accessJwt }, query: { aud: AUD, lxm: LXM } }))
      const jwt = await verifyServiceJwt(res.body.token, await t.signingKey(s.did))
      if (!jwt.ok) return t.check(false, `The token does not verify: ${jwt.error}`)
      const p = jwt.payload
      t.check(p.iss === s.did && p.aud === AUD && p.lxm === LXM, `The token says iss ${p.iss}, aud ${p.aud}, lxm ${p.lxm}.`)
      const ttl = p.exp - Math.floor(Date.now() / 1000)
      t.check(ttl > 0 && ttl <= 3600, `The token expires in ${ttl} s.`)
    },
    plc,
  ),

  happy('getServiceAuth honours a requested expiry', async (t) => {
    const s = await t.createAccount('svcexp')
    const exp = Math.floor(Date.now() / 1000) + 120
    const res = t.ok(await t.query('com.atproto.server.getServiceAuth', { auth: { bearer: s.accessJwt }, query: { aud: AUD, lxm: LXM, exp } }))
    const payload = JSON.parse(Buffer.from(res.body.token.split('.')[1], 'base64url').toString())
    t.check(payload.exp === exp, `The token expires at ${payload.exp}, ${exp} was asked for.`)
  }),

  sad('getServiceAuth refuses an expiry more than an hour out', async (t) => {
    const s = await t.createAccount('svclong')
    const exp = Math.floor(Date.now() / 1000) + 7200
    t.fails(await t.query('com.atproto.server.getServiceAuth', { auth: { bearer: s.accessJwt }, query: { aud: AUD, lxm: LXM, exp } }), 400, 'BadExpiration')
  }),

  sad('getServiceAuth refuses an expiry in the past', async (t) => {
    const s = await t.createAccount('svcpast')
    const exp = Math.floor(Date.now() / 1000) - 60
    t.fails(await t.query('com.atproto.server.getServiceAuth', { auth: { bearer: s.accessJwt }, query: { aud: AUD, lxm: LXM, exp } }), 400, 'BadExpiration')
  }),

  sad('getServiceAuth refuses a call without auth', async (t) => {
    t.fails(await t.query('com.atproto.server.getServiceAuth', { query: { aud: AUD, lxm: LXM } }), 401)
  }),

  happy('resolveHandle resolves a local handle', async (t) => {
    const s = await t.createAccount('resolve')
    const res = t.ok(await t.query('com.atproto.identity.resolveHandle', { query: { handle: s.handle } }))
    t.check(res.body.did === s.did, `resolveHandle returned ${res.body.did}.`)
  }),

  sad('resolveHandle of an unknown handle fails', async (t) => {
    const res = await t.query('com.atproto.identity.resolveHandle', { query: { handle: t.handle('nobody') } })
    t.check(res.status >= 400 && res.status < 500, `Expected a 4xx, got ${res.status}.`)
  }),

  sad('resolveHandle refuses a malformed handle', async (t) => {
    t.fails(await t.query('com.atproto.identity.resolveHandle', { query: { handle: 'not a handle' } }), 400)
  }),

  happy('updateHandle moves the account to a new handle', async (t) => {
    const s = await t.createAccount('moving')
    const handle = t.handle('moved')
    t.ok(await t.procedure('com.atproto.identity.updateHandle', { auth: { bearer: s.accessJwt }, body: { handle } }))
    const res = t.ok(await t.query('com.atproto.identity.resolveHandle', { label: 'resolveHandle of the new handle', query: { handle } }))
    t.check(res.body.did === s.did, `The new handle resolves to ${res.body.did}.`)
    const old = await t.query('com.atproto.identity.resolveHandle', { label: 'resolveHandle of the old handle', query: { handle: s.handle } })
    t.check(old.status >= 400, `The old handle still resolves (${old.status}).`)
  }),

  sad('updateHandle refuses a handle another account holds', async (t) => {
    const a = await t.createAccount('owner')
    const b = await t.createAccount('taker')
    t.fails(await t.procedure('com.atproto.identity.updateHandle', { auth: { bearer: b.accessJwt }, body: { handle: a.handle } }), 400)
  }),

  sad('updateHandle refuses a malformed handle', async (t) => {
    const s = await t.createAccount('badhandle')
    t.fails(await t.procedure('com.atproto.identity.updateHandle', { auth: { bearer: s.accessJwt }, body: { handle: 'not a handle' } }), 400)
  }),

  happy('reserveSigningKey keeps one key for each DID', async (t) => {
    const did = unusedDid(t, 'sigreserve')
    const first = t.ok(await t.procedure('com.atproto.server.reserveSigningKey', { label: 'reserveSigningKey for a DID', body: { did }, ignore: ['signingKey'] }))
    const key = first.body.signingKey as string
    t.check(typeof key === 'string' && key.startsWith('did:key:zQ3s'), `reserveSigningKey gave ${key}, not a secp256k1 did:key.`)
    const again = t.ok(await t.procedure('com.atproto.server.reserveSigningKey', { label: 'reserveSigningKey for the same DID again', body: { did }, ignore: ['signingKey'] }))
    t.check(again.body.signingKey === key, `The second reservation gave ${again.body.signingKey}, the first ${key}.`)
    const a = t.ok(await t.procedure('com.atproto.server.reserveSigningKey', { label: 'reserveSigningKey without a DID', body: {}, ignore: ['signingKey'] }))
    const b = t.ok(await t.procedure('com.atproto.server.reserveSigningKey', { label: 'reserveSigningKey without a DID again', body: {}, ignore: ['signingKey'] }))
    const keys = new Set([key, a.body.signingKey, b.body.signingKey])
    t.check(keys.size === 3, 'A reservation without a DID gave a key that was already handed out.')
  }),

  happy('reserveKemKey keeps one key for each DID', async (t) => {
    const did = unusedDid(t, 'kemreserve')
    const first = t.ok(await t.procedure('com.atproto.server.reserveKemKey', { label: 'reserveKemKey for a DID', body: { did }, ignore: ['kemKey'] }))
    const key = first.body.kemKey as string
    t.check(typeof key === 'string' && key.startsWith('did:key:zDn'), `reserveKemKey gave ${key}, not a P-256 did:key.`)
    const again = t.ok(await t.procedure('com.atproto.server.reserveKemKey', { label: 'reserveKemKey for the same DID again', body: { did }, ignore: ['kemKey'] }))
    t.check(again.body.kemKey === key, `The second reservation gave ${again.body.kemKey}, the first ${key}.`)
    const a = t.ok(await t.procedure('com.atproto.server.reserveKemKey', { label: 'reserveKemKey without a DID', body: {}, ignore: ['kemKey'] }))
    const b = t.ok(await t.procedure('com.atproto.server.reserveKemKey', { label: 'reserveKemKey without a DID again', body: {}, ignore: ['kemKey'] }))
    const keys = new Set([key, a.body.kemKey, b.body.kemKey])
    t.check(keys.size === 3, 'A reservation without a DID gave a key that was already handed out.')
  }),

  sad(
    'submitPlcOperation refuses an operation that drops or replaces the KEM key',
    async (t) => {
      const s = await t.createAccount('kemkeep')
      const auth = { bearer: s.accessJwt }
      const before = await t.plcData(s.did)
      const kem = before.verificationMethods?.atproto_kem
      t.check(!!kem, "The new account's PLC data has no atproto_kem key.")
      const atproto = before.verificationMethods!.atproto!

      const dropped = await signMethods(t, s, { atproto })
      t.fails(await t.procedure('com.atproto.identity.submitPlcOperation', { label: 'submitPlcOperation without the KEM key', auth, body: { operation: dropped }, ignore: ['operation'] }), 400)
      const other = (await P256Keypair.create()).did()
      const replaced = await signMethods(t, s, { atproto, atproto_kem: other })
      t.fails(await t.procedure('com.atproto.identity.submitPlcOperation', { label: 'submitPlcOperation with another KEM key', auth, body: { operation: replaced }, ignore: ['operation'] }), 400)

      const after = await t.plcData(s.did)
      t.check(after.verificationMethods?.atproto_kem === kem, `The PLC data's KEM key changed to ${after.verificationMethods?.atproto_kem}.`)
    },
    plcMail,
  ),
])

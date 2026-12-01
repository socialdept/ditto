import { happy, sad, suite } from '../../src/scenario.ts'

/** A 1x1 transparent PNG. */
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0))

export default suite('repo.blobs', [
  happy('uploadBlob returns a blob ref, and a record that uses it makes it fetchable', async (t) => {
    const s = await t.createAccount('blobber')
    const auth = { bearer: s.accessJwt }
    const up = t.ok(await t.procedure('com.atproto.repo.uploadBlob', { auth, bytes: { data: PNG, type: 'image/png' } }))
    const blob = up.body.blob
    t.check(blob?.$type === 'blob' && blob.ref?.$link && blob.mimeType === 'image/png' && blob.size === PNG.length, `Unexpected blob ref ${JSON.stringify(blob)}.`)
    t.ok(await t.procedure('com.atproto.repo.putRecord', { auth, body: { repo: s.did, collection: 'app.bsky.actor.profile', rkey: 'self', record: { $type: 'app.bsky.actor.profile', avatar: blob } } }))
    const got = t.ok(await t.query('com.atproto.sync.getBlob', { query: { did: s.did, cid: blob.ref.$link } }))
    t.check(got.bytes?.length === PNG.length, `getBlob returned ${got.bytes?.length} bytes.`)
    const listed = t.ok(await t.query('com.atproto.repo.listMissingBlobs', { auth }))
    t.check(listed.body.blobs.length === 0, 'listMissingBlobs is not empty.')
  }),

  happy('uploading the same bytes twice gives the same CID', async (t) => {
    const s = await t.createAccount('twice')
    const auth = { bearer: s.accessJwt }
    const a = t.ok(await t.procedure('com.atproto.repo.uploadBlob', { label: 'uploadBlob first', auth, bytes: { data: PNG, type: 'image/png' } }))
    const b = t.ok(await t.procedure('com.atproto.repo.uploadBlob', { label: 'uploadBlob second', auth, bytes: { data: PNG, type: 'image/png' } }))
    t.check(a.body.blob.ref.$link === b.body.blob.ref.$link, 'The CIDs differ.')
  }),

  happy('listBlobs lists the blobs a repo uses', async (t) => {
    const s = await t.createAccount('listblob')
    const auth = { bearer: s.accessJwt }
    const up = t.ok(await t.procedure('com.atproto.repo.uploadBlob', { auth, bytes: { data: PNG, type: 'image/png' } }))
    t.ok(await t.procedure('com.atproto.repo.putRecord', { auth, body: { repo: s.did, collection: 'app.bsky.actor.profile', rkey: 'self', record: { $type: 'app.bsky.actor.profile', avatar: up.body.blob } } }))
    const res = t.ok(await t.query('com.atproto.sync.listBlobs', { query: { did: s.did } }))
    t.check(res.body.cids.includes(up.body.blob.ref.$link), 'listBlobs does not list the avatar.')
  }),

  happy('getBlob serves the type found in the bytes', async (t) => {
    // The type comes from the bytes when they have one, so a PNG sent as octet-stream is still an image, and the
    // headers keep a browser from rendering or running it.
    const s = await t.createAccount('blobtype')
    const auth = { bearer: s.accessJwt }
    const up = t.ok(await t.procedure('com.atproto.repo.uploadBlob', { auth, bytes: { data: PNG, type: 'application/octet-stream' } }))
    t.check(up.body.blob.mimeType === 'image/png', `uploadBlob answers the type ${up.body.blob.mimeType}.`)
    t.ok(await t.procedure('com.atproto.repo.putRecord', { label: 'use the blob', setup: true, auth, body: { repo: s.did, collection: 'app.bsky.actor.profile', rkey: 'self', record: { $type: 'app.bsky.actor.profile', avatar: up.body.blob } } }))
    const got = t.ok(await t.query('com.atproto.sync.getBlob', { query: { did: s.did, cid: up.body.blob.ref.$link } }))
    t.check(got.contentType === 'image/png', `getBlob serves the type ${got.contentType}.`)
    t.check(got.headers['x-content-type-options'] === 'nosniff', `getBlob sends X-Content-Type-Options ${got.headers['x-content-type-options']}.`)
    t.check(/sandbox/.test(got.headers['content-security-policy'] ?? ''), `getBlob sends Content-Security-Policy ${got.headers['content-security-policy']}.`)
  }),

  sad('uploadBlob refuses a blob over the upload limit', async (t) => {
    const server = t.ok(await t.query('com.atproto.server.describeServer'))
    const limit = server.body.blobUploadLimit
    if (typeof limit !== 'number') t.skip('describeServer reports no blobUploadLimit.')
    if (limit > 32 * 1024 * 1024) t.skip(`The blobUploadLimit of ${Math.round(limit / 1024 / 1024)} MB is too large to send from a test.`)
    const s = await t.createAccount('toobig')
    // A PDS can answer before it reads the body and drop the connection, so this upload does not share one.
    const big = { data: new Uint8Array(limit + 1), type: 'application/octet-stream' }
    t.fails(await t.procedure('com.atproto.repo.uploadBlob', { auth: { bearer: s.accessJwt }, headers: { connection: 'close' }, bytes: big }), 413, 'PayloadTooLarge')
  }),

  sad('uploadBlob refuses a call without a token', async (t) => {
    t.fails(await t.procedure('com.atproto.repo.uploadBlob', { bytes: { data: PNG, type: 'image/png' } }), 401)
  }),

  sad('getBlob of an unknown CID fails', async (t) => {
    const s = await t.createAccount('noblob')
    const res = await t.query('com.atproto.sync.getBlob', { query: { did: s.did, cid: 'bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy' } })
    t.check(res.status >= 400, `Expected an error, got ${res.status}.`)
  }),

  sad('a record cannot use a blob that was never uploaded', async (t) => {
    const s = await t.createAccount('fakeblob')
    const blob = { $type: 'blob', ref: { $link: 'bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy' }, mimeType: 'image/png', size: 68 }
    const res = await t.procedure('com.atproto.repo.putRecord', { auth: { bearer: s.accessJwt }, body: { repo: s.did, collection: 'app.bsky.actor.profile', rkey: 'self', record: { $type: 'app.bsky.actor.profile', avatar: blob } } })
    t.check(res.status === 400, `Expected 400, got ${res.status}.`)
  }),
])

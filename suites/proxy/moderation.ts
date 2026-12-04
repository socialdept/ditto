// Calls the PDS sends to its moderation service without an atproto-proxy header: tools.ozone.* methods, which a
// moderator's client makes through their own PDS. The PDS is set up with did:web:ozone.ditto.test as its moderation and
// report service. Reports themselves are in stubs.ozone.

import { happy, suite, tokenClaims } from '../../src/scenario.ts'

const needs = { needs: ['stubs' as const, 'tls' as const, 'ozone' as const] }
const QUERY = 'tools.ozone.moderation.queryEvents'
const REPORT = 'com.atproto.moderation.createReport'
const repoRef = (did: string) => ({ $type: 'com.atproto.admin.defs#repoRef', did })

export default suite('proxy.moderation', [
  happy(
    'a tools.ozone call goes to the moderation service with service auth for the method',
    async (t) => {
      const ozone = await t.service('ozone')
      await ozone.respond(QUERY, { body: { events: [] } })
      const s = await t.createAccount('ozonetools')
      const res = t.ok(await t.query(QUERY, { auth: { bearer: s.accessJwt }, query: { limit: '1' } }))
      t.check(Array.isArray(res.body?.events), 'The answer is not the one the moderation service gave.')
      const [call] = await ozone.calls(QUERY, { iss: s.did })
      t.check(call, 'The moderation service received no call from this account.')
      const claims = call ? tokenClaims(call) : undefined
      t.check(claims?.aud === ozone.did || claims?.aud === `${ozone.did}#atproto_labeler`, `The service auth token's aud is ${claims?.aud}.`)
      t.check(claims?.lxm === QUERY, `The service auth token's lxm is ${claims?.lxm}.`)
    },
    needs,
  ),

  happy(
    'a report sent with an atproto-proxy header goes to the service it names',
    async (t) => {
      const ozone = await t.service('ozone')
      const other = await t.stub({ atproto_labeler: { type: 'AtprotoLabeler', endpoint: '{url}' } })
      await other.respond(REPORT, { body: { id: 1, reasonType: 'com.atproto.moderation.defs#reasonSpam', subject: repoRef('did:web:x.ditto.test'), reportedBy: 'did:web:x.ditto.test', createdAt: new Date().toISOString() } })
      const reporter = await t.createAccount('ozonehdr')
      const subject = await t.createAccount('ozonehdr2')
      t.ok(await t.procedure(REPORT, { auth: { bearer: reporter.accessJwt }, headers: { 'atproto-proxy': `${other.did}#atproto_labeler` }, body: { reasonType: 'com.atproto.moderation.defs#reasonSpam', subject: repoRef(subject.did) } }))
      t.check((await other.calls(REPORT)).length === 1, 'The service the header names received no report.')
      t.check((await ozone.calls(REPORT, { iss: reporter.did })).length === 0, 'The report went to the moderation service as well.')
    },
    needs,
  ),
])

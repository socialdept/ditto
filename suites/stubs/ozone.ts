// Checks the run's moderation service stand-in before scenarios rely on it. The PDS is set up with
// did:web:ozone.ditto.test as its moderation service, so tokens signed as that DID can call the admin methods. Reports go
// with the reporter's service auth to did:web:reports.ditto.test when the PDS lists reports in its services, and to the
// moderation service otherwise, where the reference sends them when no report service is set.

import { happy, sad, suite, tokenClaims, type Context } from '../../src/scenario.ts'

const needs = { needs: ['stubs' as const, 'tls' as const, 'ozone' as const] }
const REPORT = 'com.atproto.moderation.createReport'
const UPDATE = 'com.atproto.admin.updateSubjectStatus'
const STATUS = 'com.atproto.admin.getSubjectStatus'

const repoRef = (did: string) => ({ $type: 'com.atproto.admin.defs#repoRef', did })

async function pdsDid(t: Context): Promise<string> {
  const res = t.ok(await t.query('com.atproto.server.describeServer', { setup: true }))
  return res.body.did
}

export default suite('stubs.ozone', [
  happy(
    'a report reaches the report service with service auth from the reporter',
    async (t) => {
      const ozone = await t.service(t.target.services?.includes('reports') ? 'reports' : 'ozone')
      const reporter = await t.createAccount('reporter')
      const subject = await t.createAccount('reported')
      const res = t.ok(await t.procedure(REPORT, { auth: { bearer: reporter.accessJwt }, body: { reasonType: 'com.atproto.moderation.defs#reasonSpam', reason: 'ditto', subject: repoRef(subject.did) } }))
      t.check(res.body?.reportedBy === reporter.did, `The report came back as reported by ${res.body?.reportedBy}.`)
      const [call] = await ozone.calls(REPORT, { iss: reporter.did })
      t.check(call, `${ozone.did} received no report from this account.`)
      const claims = call ? tokenClaims(call) : undefined
      t.check(claims?.aud === ozone.did, `The service auth token's aud is ${claims?.aud}.`)
      t.check(claims?.lxm === REPORT, `The service auth token's lxm is ${claims?.lxm}.`)
      t.check((call?.body as { subject?: { did?: string } })?.subject?.did === subject.did, 'The report did not carry its subject.')
    },
    needs,
  ),

  happy(
    'a token signed as the moderation service can take an account down and read its status',
    async (t) => {
      const ozone = await t.service('ozone')
      const aud = await pdsDid(t)
      const s = await t.createAccount('ozonetd')
      const bearer = await ozone.serviceAuth(aud, UPDATE)
      t.ok(await t.procedure(UPDATE, { auth: { bearer }, body: { subject: repoRef(s.did), takedown: { applied: true, ref: 'ditto-ozone' } } }))
      const status = t.ok(await t.query(STATUS, { auth: { bearer: await ozone.serviceAuth(aud, STATUS) }, query: { did: s.did } }))
      t.check(status.body.takedown?.applied === true, 'getSubjectStatus does not show the takedown.')
      t.ok(await t.procedure(UPDATE, { label: 'lift the takedown', auth: { bearer: await ozone.serviceAuth(aud, UPDATE) }, body: { subject: repoRef(s.did), takedown: { applied: false } } }))
    },
    needs,
  ),

  sad(
    'a moderation call signed by another DID is refused',
    async (t) => {
      const other = await t.stub()
      const s = await t.createAccount('ozoneother')
      const bearer = await other.serviceAuth(await pdsDid(t), UPDATE)
      t.fails(await t.procedure(UPDATE, { auth: { bearer }, body: { subject: repoRef(s.did), takedown: { applied: true, ref: 'ditto-other' } } }), 401)
    },
    needs,
  ),

  sad(
    'a moderation call signed with another key under the moderation service DID is refused',
    async (t) => {
      const ozone = await t.service('ozone')
      const impostor = await t.stub()
      const s = await t.createAccount('ozoneforged')
      const bearer = await ozone.serviceAuth(await pdsDid(t), UPDATE, { signingKey: impostor.signingKey })
      t.fails(await t.procedure(UPDATE, { auth: { bearer }, body: { subject: repoRef(s.did), takedown: { applied: true, ref: 'ditto-forged' } } }), 401)
    },
    needs,
  ),

  happy(
    'a report goes to the report service and not to the moderation service',
    async (t) => {
      const ozone = await t.service('ozone')
      const reports = await t.service('reports')
      const reporter = await t.createAccount('reportsplit')
      const subject = await t.createAccount('reportsplit2')
      t.ok(await t.procedure(REPORT, { auth: { bearer: reporter.accessJwt }, body: { reasonType: 'com.atproto.moderation.defs#reasonSpam', subject: repoRef(subject.did) } }))
      const [call] = await reports.calls(REPORT, { iss: reporter.did })
      t.check(call, 'The report service received no report from this account.')
      t.check(call ? tokenClaims(call)?.aud === reports.did : true, `The service auth token's aud is ${call ? tokenClaims(call)?.aud : undefined}.`)
      t.check((await ozone.calls(REPORT, { iss: reporter.did })).length === 0, 'The report went to the moderation service as well.')
    },
    { needs: ['stubs', 'tls', 'ozone', 'reports'] },
  ),
])

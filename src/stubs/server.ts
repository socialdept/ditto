// Stub services for scenarios: stand-ins for the services a PDS calls out to, such as a space syncer, a managing app,
// an OAuth client's metadata host, or an AppView behind a proxy. Each stub gets its own did:plc and its own path, so
// runs and scenarios never share one. Every XRPC call a stub receives is recorded, and a scenario sets what it answers.
//
// Control API, used by the harness:
//   POST /_stubs                    { services } -> { id, did, url, signingKey }. A service endpoint of "{url}" becomes the
//                                   stub's URL. signingKey is the hex secp256k1 key of the DID's #atproto method.
//   PUT  /_stubs/:id/respond        { nsid, status?, body?, delayMs?, headers?, record? } sets the answer to one method.
//                                   record: false leaves its calls out of /calls, for load that would fill memory.
//   PUT  /_stubs/:id/files          { [path]: json } serves files under the stub's URL.
//   GET  /_stubs/:id/calls          -> { calls } every XRPC call received, oldest first.
//   GET  /_stubs/:id/info           -> { id, did, url, signingKey, labelKey?, httpsUrl? } for a stub, or for a run service by
//                                   name. labelKey is the hex key of the moderation service's #atproto_label method.
//   POST /_stubs/:id/rotate         gives a run service a new #atproto key in its did:web document -> info.
//   PUT  /_stubs/:id/records        { collection, rkey, record } writes a record to the stub's own repo, signed with its
//                                   DID's key. The stub then answers com.atproto.sync.getRecord for it with a proof.
//   PUT  /_stubs/dns                { name, values } sets the TXT values of a name on the run's DNS server, see dns.ts.
//                                   An empty list removes the name.
//
// With a TLS directory (see src/tls.ts), the stubs also serve https on port 443:
//   - Run services, made once at start with fixed names and did:web identities PDSes can be configured with before
//     they start: relay.ditto.test, ozone.ditto.test and appview.ditto.test. Each serves its DID document at
//     /.well-known/did.json and records XRPC calls like any stub, under the id of its name. A
//     method no scenario set answers as the real service holding no data would, see serviceDefault.
//   - clients.ditto.internal, where every stub's files are also served under /<id>/, so OAuth clients can have an https
//     client_id without a port. Such a stub's info carries it as httpsUrl.
// Each stub listens on a port of its own, since a PDS keeps only the origin of a service endpoint. A method with no answer set returns 200 with {}, except confirmRegistration, which
// returns the challenge it was sent, as a syncer does.

import { Secp256k1Keypair } from '@atproto/crypto'
import { existsSync } from 'node:fs'
import { serveDns, type TxtRecords } from './dns.ts'
import { registerDid, type StubServices } from './plc.ts'
import { StubRepo } from './repo.ts'

type Answer = { status: number; body: unknown; delayMs: number; headers: Record<string, string>; record?: false }
type Call = { nsid: string; method: string; query: Record<string, string>; headers: Record<string, string>; body: unknown; at: string }
type Stub = { did: string; url: string; signingKey: string; labelKey?: string; key?: Secp256k1Keypair; repo?: StubRepo; doc?: unknown; answers: Map<string, Answer>; files: Map<string, unknown>; calls: Call[] }

const PORT = Number(process.env.PORT ?? 8080)
const PLC = process.env.PLC_URL ?? 'http://plc:2582'
/** The host PDSes reach the stubs at. Each stub adds its own port. */
const PUBLIC_HOST = process.env.STUBS_HOST ?? 'stubs.ditto.test'
let nextPort = PORT + 1
/** The certificate and key from src/tls.ts. Without them the stubs serve plain http only. */
const TLS_DIR = process.env.TLS_DIR ?? '/tls'
const TLS = existsSync(`${TLS_DIR}/server/cert.pem`)
// OAuth refuses a client_id on .test, .local and similar as a local hostname. .internal is reserved for private
// networks too, so it never reaches a real host, but is not on that list.
const CLIENTS_HOST = 'clients.ditto.internal'

const stubs = new Map<string, Stub>()

/** The port of the run's DNS server. 53 in the network, where PDSes name the stubs' address as their DNS server. */
const DNS_PORT = Number(process.env.DNS_PORT ?? 53)
const txt: TxtRecords = new Map()

const json = (body: unknown, status = 200) => Response.json(body, { status })

async function control(req: Request, parts: string[]): Promise<Response> {
  if (parts.length === 0 && req.method === 'POST') {
    const { services = {} } = (await req.json()) as { services?: StubServices }
    const id = crypto.randomUUID().slice(0, 8)
    const port = nextPort++
    const url = `http://${PUBLIC_HOST}:${port}`
    const resolved = Object.fromEntries(Object.entries(services).map(([k, s]) => [k, { ...s, endpoint: s.endpoint.replace('{url}', url) }]))
    const { did, key } = await registerDid(PLC, resolved)
    const stub: Stub = { did, url, signingKey: Buffer.from(await key.export()).toString('hex'), key, answers: new Map(), files: new Map(), calls: [] }
    stubs.set(id, stub)
    // A slow answer has to outlast the PDS's own timeouts, such as checkAccess's 10 seconds.
    Bun.serve({ port, idleTimeout: 60, fetch: (req) => serve(req, stub).catch(failed) })
    return json(info(id, stub))
  }
  if (parts[0] === 'health') return json({ ok: true, tls: TLS })
  if (parts[0] === 'dns' && req.method === 'PUT') {
    const { name, values = [] } = (await req.json()) as { name: string; values?: string[] }
    const key = name.toLowerCase().replace(/\.$/, '')
    if (values.length) txt.set(key, values)
    else txt.delete(key)
    return json({})
  }
  const stub = stubs.get(parts[0] ?? '')
  if (!stub) return json({ error: 'NotFound', message: `No stub ${parts[0]}.` }, 404)
  if (parts[1] === 'info' && req.method === 'GET') return json(info(parts[0]!, stub))
  if (parts[1] === 'respond' && req.method === 'PUT') {
    const { nsid, status = 200, body = {}, delayMs = 0, headers = {}, record } = (await req.json()) as { nsid: string } & Partial<Answer>
    stub.answers.set(nsid, { status, body, delayMs, headers, ...(record === false ? { record } : {}) })
    return json({})
  }
  if (parts[1] === 'files' && req.method === 'PUT') {
    for (const [path, value] of Object.entries((await req.json()) as Record<string, unknown>)) stub.files.set(path.replace(/^\//, ''), value)
    return json({})
  }
  if (parts[1] === 'calls' && req.method === 'GET') return json({ calls: stub.calls })
  if (parts[1] === 'rotate' && req.method === 'POST') {
    if (!RUN_SERVICES.includes(parts[0]!)) return json({ error: 'InvalidRequest', message: 'Only a run service, with a did:web, rotates its key here.' }, 400)
    await rotate(stub)
    return json(info(parts[0]!, stub))
  }
  if (parts[1] === 'records' && req.method === 'PUT') {
    if (!stub.key) return json({ error: 'InvalidRequest', message: 'Only a stub with a did:plc keeps a repo.' }, 400)
    const { collection, rkey, record } = (await req.json()) as { collection: string; rkey: string; record: Record<string, unknown> }
    stub.repo ??= await StubRepo.create(stub.did, stub.key)
    await stub.repo.put(collection, rkey, record)
    return json({})
  }
  return json({ error: 'NotFound' }, 404)
}

function info(id: string, stub: Stub) {
  const httpsUrl = TLS && !RUN_SERVICES.includes(id) ? `https://${CLIENTS_HOST}/${id}` : undefined
  return { id, did: stub.did, url: stub.url, signingKey: stub.signingKey, ...(stub.labelKey ? { labelKey: stub.labelKey } : {}), ...(httpsUrl ? { httpsUrl } : {}) }
}

const failed = (err: unknown) => json({ error: 'InternalServerError', message: err instanceof Error ? err.message : String(err) }, 500)

async function serve(req: Request, stub: Stub): Promise<Response> {
  const rest = new URL(req.url).pathname.replace(/^\//, '')
  if (rest === '.well-known/did.json' && stub.doc) return json(stub.doc)
  if (!rest.startsWith('xrpc/')) {
    const file = stub.files.get(rest)
    return file === undefined ? json({ error: 'NotFound' }, 404) : json(file)
  }
  const nsid = rest.slice('xrpc/'.length)
  const url = new URL(req.url)
  const text = req.method === 'POST' ? await req.text() : ''
  let body: unknown = text
  try {
    body = text ? JSON.parse(text) : undefined
  } catch {}
  const answer = stub.answers.get(nsid)
  if (answer?.record !== false) stub.calls.push({ nsid, method: req.method, query: Object.fromEntries(url.searchParams), headers: Object.fromEntries(req.headers), body, at: new Date().toISOString() })
  if (nsid === 'com.atproto.sync.getRecord' && stub.repo && !answer) return syncRecord(stub, url.searchParams)
  if (answer?.delayMs) await Bun.sleep(answer.delayMs)
  if (answer) return Response.json(answer.body, { status: answer.status, headers: answer.headers })
  if (stub.doc) return serviceDefault(stub, nsid, req, body)
  if (nsid === 'com.atproto.space.confirmRegistration') return json({ challenge: (body as { challenge?: string } | undefined)?.challenge })
  return json({})
}

/** A record from the stub's repo with its proof, as a PDS answers sync.getRecord. */
async function syncRecord(stub: Stub, query: URLSearchParams): Promise<Response> {
  const proof = query.get('did') === stub.did ? await stub.repo!.proof(query.get('collection') ?? '', query.get('rkey') ?? '') : undefined
  if (!proof) return json({ error: 'RecordNotFound', message: 'Could not locate record' }, 400)
  return new Response(proof, { headers: { 'content-type': 'application/vnd.ipld.car' } })
}

/** The run services, made at start so their names and DIDs can be set on a PDS before it starts. */
const RUN_SERVICES = ['relay', 'ozone', 'reports', 'appview']
const SERVICE_ENTRIES: Record<string, Record<string, { type: string }>> = {
  relay: {},
  ozone: { atproto_labeler: { type: 'AtprotoLabeler' } },
  // A report service separate from the moderation service, as the reference's PDS_REPORT_SERVICE_* can name one.
  reports: { atproto_labeler: { type: 'AtprotoLabeler' } },
  appview: { bsky_appview: { type: 'BskyAppView' }, bsky_notif: { type: 'BskyNotificationService' } },
}

/**
 * What a run service answers to a method no scenario set: what the real service would say holding no data. An AppView
 * that indexed nothing has no record to give, and anything else is a method it does not serve.
 */
function serviceDefault(stub: Stub, nsid: string, req: Request, body: unknown): Response {
  // The relay takes every crawl request, as a relay does for a host it is willing to crawl.
  if (stub.did === 'did:web:relay.ditto.test' && nsid === 'com.atproto.sync.requestCrawl') return json({})
  if (stub.did === 'did:web:appview.ditto.test' && nsid === 'com.atproto.repo.getRecord') return json({ error: 'RecordNotFound', message: 'Could not locate record' }, 400)
  // Ozone and the report service take every report and answer with it as filed, under the next id.
  if ((stub.did === 'did:web:ozone.ditto.test' || stub.did === 'did:web:reports.ditto.test') && nsid === 'com.atproto.moderation.createReport') {
    const input = (body ?? {}) as Record<string, unknown>
    const reportedBy = issuerOf(req.headers.get('authorization')) ?? 'did:web:unknown.ditto.test'
    return json({ id: ++reports, reasonType: input.reasonType, ...(input.reason ? { reason: input.reason } : {}), subject: input.subject, reportedBy, createdAt: new Date().toISOString() })
  }
  return json({ error: 'MethodNotImplemented', message: `${nsid} is not served here.` }, 501)
}

let reports = 0

const issuerOf = (authorization: string | null) => {
  try {
    return JSON.parse(Buffer.from(authorization?.replace(/^Bearer /, '').split('.')[1] ?? '', 'base64url').toString()).iss as string
  } catch {
    return undefined
  }
}

/** Replaces a run service's #atproto key in its did:web document. */
async function rotate(stub: Stub) {
  const key = await Secp256k1Keypair.create({ exportable: true })
  const doc = stub.doc as { verificationMethod: { id: string; publicKeyMultibase: string }[] }
  const method = doc.verificationMethod.find((m) => m.id === `${stub.did}#atproto`)!
  method.publicKeyMultibase = key.did().replace('did:key:', '')
  stub.signingKey = Buffer.from(await key.export()).toString('hex')
}

async function runService(name: string): Promise<Stub> {
  const host = `${name}.ditto.test`
  const did = `did:web:${host}`
  const url = `https://${host}`
  const key = await Secp256k1Keypair.create({ exportable: true })
  const method = (id: string, k: Secp256k1Keypair) => ({ id: `${did}#${id}`, type: 'Multikey', controller: did, publicKeyMultibase: k.did().replace('did:key:', '') })
  // A labeler signs its labels, and its tokens as <did>#atproto_labeler, with a key of its own, as Ozone's DID does.
  const label = name === 'ozone' ? await Secp256k1Keypair.create({ exportable: true }) : undefined
  const doc = {
    '@context': ['https://www.w3.org/ns/did/v1', 'https://w3id.org/security/multikey/v1', 'https://w3id.org/security/suites/secp256k1-2019/v1'],
    id: did,
    verificationMethod: [method('atproto', key), ...(label ? [method('atproto_label', label)] : [])],
    service: Object.entries(SERVICE_ENTRIES[name] ?? {}).map(([id, { type }]) => ({ id: `#${id}`, type, serviceEndpoint: url })),
  }
  const hex = async (k: Secp256k1Keypair) => Buffer.from(await k.export()).toString('hex')
  return { did, url, doc, signingKey: await hex(key), ...(label ? { labelKey: await hex(label) } : {}), answers: new Map(), files: new Map(), calls: [] }
}

if (TLS) {
  for (const name of RUN_SERVICES) stubs.set(name, await runService(name))
  Bun.serve({
    port: 443,
    idleTimeout: 60,
    tls: { cert: Bun.file(`${TLS_DIR}/server/cert.pem`), key: Bun.file(`${TLS_DIR}/server/key.pem`) },
    fetch(req) {
      const host = (req.headers.get('host') ?? '').replace(/:\d+$/, '')
      if (host === CLIENTS_HOST) {
        // https://clients.ditto.internal/<id>/<path> is stub <id>'s file or method at <path>.
        const url = new URL(req.url)
        const [id, ...rest] = url.pathname.split('/').filter(Boolean)
        const stub = stubs.get(id ?? '')
        if (!stub || RUN_SERVICES.includes(id!)) return json({ error: 'NotFound' }, 404)
        url.pathname = `/${rest.join('/')}`
        return serve(new Request(url.toString(), req), stub).catch(failed)
      }
      const stub = stubs.get(host.replace(/\.ditto\.test$/, ''))
      if (!stub || !RUN_SERVICES.includes(host.replace(/\.ditto\.test$/, ''))) return json({ error: 'NotFound', message: `No service at ${host}.` }, 404)
      return serve(req, stub).catch(failed)
    },
  })
}

Bun.serve({
  port: PORT,
  fetch(req) {
    const path = new URL(req.url).pathname.split('/').filter(Boolean)
    if (path[0] !== '_stubs') return json({ error: 'NotFound' }, 404)
    return control(req, path.slice(1)).catch(failed)
  },
})
await serveDns(DNS_PORT, txt)
console.log(`DNS on ${DNS_PORT}, for the TXT records scenarios set`)
console.log(`Stub control on ${PORT}, stubs on ${PUBLIC_HOST} from port ${PORT + 1}${TLS ? `, https on 443 for ${RUN_SERVICES.join(', ')} and clients` : ''}`)

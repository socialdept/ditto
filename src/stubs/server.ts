// Stub services for scenarios: stand-ins for the services a PDS calls out to, such as a space syncer, a managing app,
// an OAuth client's metadata host, or an AppView behind a proxy. Each stub gets its own did:plc and its own path, so
// runs and scenarios never share one. Every XRPC call a stub receives is recorded, and a scenario sets what it answers.
//
// Control API, used by the harness:
//   POST /_stubs                    { services } -> { id, did, url, signingKey }. A service endpoint of "{url}" becomes the
//                                   stub's URL. signingKey is the hex secp256k1 key of the DID's #atproto method.
//   PUT  /_stubs/:id/respond        { nsid, status?, body?, delayMs? } sets the answer to one method.
//   PUT  /_stubs/:id/files          { [path]: json } serves files under the stub's URL.
//   GET  /_stubs/:id/calls          -> { calls } every XRPC call received, oldest first.
// Each stub listens on a port of its own, since a PDS keeps only the origin of a service endpoint. A method with no answer set returns 200 with {}, except confirmRegistration, which
// returns the challenge it was sent, as a syncer does.

import { registerDid, type StubServices } from './plc.ts'

type Answer = { status: number; body: unknown; delayMs: number }
type Call = { nsid: string; method: string; query: Record<string, string>; headers: Record<string, string>; body: unknown; at: string }
type Stub = { did: string; url: string; answers: Map<string, Answer>; files: Map<string, unknown>; calls: Call[] }

const PORT = Number(process.env.PORT ?? 8080)
const PLC = process.env.PLC_URL ?? 'http://plc:2582'
/** The host PDSes reach the stubs at. Each stub adds its own port. */
const PUBLIC_HOST = process.env.STUBS_HOST ?? 'stubs.ditto.test'
let nextPort = PORT + 1

const stubs = new Map<string, Stub>()

const json = (body: unknown, status = 200) => Response.json(body, { status })

async function control(req: Request, parts: string[]): Promise<Response> {
  if (parts.length === 0 && req.method === 'POST') {
    const { services = {} } = (await req.json()) as { services?: StubServices }
    const id = crypto.randomUUID().slice(0, 8)
    const port = nextPort++
    const url = `http://${PUBLIC_HOST}:${port}`
    const resolved = Object.fromEntries(Object.entries(services).map(([k, s]) => [k, { ...s, endpoint: s.endpoint.replace('{url}', url) }]))
    const { did, key } = await registerDid(PLC, resolved)
    const stub: Stub = { did, url, answers: new Map(), files: new Map(), calls: [] }
    stubs.set(id, stub)
    // A slow answer has to outlast the PDS's own timeouts, such as checkAccess's 10 seconds.
    Bun.serve({ port, idleTimeout: 60, fetch: (req) => serve(req, stub).catch(failed) })
    return json({ id, did, url, signingKey: Buffer.from(await key.export()).toString('hex') })
  }
  if (parts[0] === 'health') return json({ ok: true })
  const stub = stubs.get(parts[0] ?? '')
  if (!stub) return json({ error: 'NotFound', message: `No stub ${parts[0]}.` }, 404)
  if (parts[1] === 'respond' && req.method === 'PUT') {
    const { nsid, status = 200, body = {}, delayMs = 0 } = (await req.json()) as { nsid: string } & Partial<Answer>
    stub.answers.set(nsid, { status, body, delayMs })
    return json({})
  }
  if (parts[1] === 'files' && req.method === 'PUT') {
    for (const [path, value] of Object.entries((await req.json()) as Record<string, unknown>)) stub.files.set(path.replace(/^\//, ''), value)
    return json({})
  }
  if (parts[1] === 'calls' && req.method === 'GET') return json({ calls: stub.calls })
  return json({ error: 'NotFound' }, 404)
}

const failed = (err: unknown) => json({ error: 'InternalServerError', message: err instanceof Error ? err.message : String(err) }, 500)

async function serve(req: Request, stub: Stub): Promise<Response> {
  const rest = new URL(req.url).pathname.replace(/^\//, '')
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
  stub.calls.push({ nsid, method: req.method, query: Object.fromEntries(url.searchParams), headers: Object.fromEntries(req.headers), body, at: new Date().toISOString() })
  const answer = stub.answers.get(nsid)
  if (answer?.delayMs) await Bun.sleep(answer.delayMs)
  if (answer) return json(answer.body, answer.status)
  if (nsid === 'com.atproto.space.confirmRegistration') return json({ challenge: (body as { challenge?: string } | undefined)?.challenge })
  return json({})
}

Bun.serve({
  port: PORT,
  fetch(req) {
    const path = new URL(req.url).pathname.split('/').filter(Boolean)
    if (path[0] !== '_stubs') return json({ error: 'NotFound' }, 404)
    return control(req, path.slice(1)).catch(failed)
  },
})
console.log(`Stub control on ${PORT}, stubs on ${PUBLIC_HOST} from port ${PORT + 1}`)

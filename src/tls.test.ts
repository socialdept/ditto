import { afterAll, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeTls } from './tls.ts'

const dirs: string[] = []
const fresh = async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ditto-tls-'))
  dirs.push(dir)
  return makeTls(dir)
}
afterAll(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))))

// A client that trusts the run's CA reaches a stub host, and refuses one whose certificate comes from another CA, so
// trust comes from the CA ditto mounts and not from checks being switched off.
test('a certificate is trusted only through its own CA', async () => {
  const [ours, theirs] = await Promise.all([fresh(), fresh()])
  const serve = (tls: { cert: string; key: string }) =>
    Bun.serve({ port: 0, tls: { cert: Bun.file(tls.cert), key: Bun.file(tls.key) }, fetch: () => new Response('ok') })
  const good = serve(ours)
  const bad = serve(theirs)
  try {
    const ca = await Bun.file(ours.ca).text()
    expect(await (await fetchVia(good.port!, ca)).text()).toBe('ok')
    await expect(fetchVia(bad.port!, ca)).rejects.toThrow()
  } finally {
    good.stop(true)
    bad.stop(true)
  }
})

test('the certificate names every stub host and not others', async () => {
  const tls = await fresh()
  const ca = await Bun.file(tls.ca).text()
  const server = Bun.serve({ port: 0, tls: { cert: Bun.file(tls.cert), key: Bun.file(tls.key) }, fetch: () => new Response('ok') })
  try {
    expect(await (await fetchVia(server.port!, ca, 'ozone.ditto.test')).text()).toBe('ok')
    expect(await (await fetchVia(server.port!, ca, 'clients.ditto.internal')).text()).toBe('ok')
    await expect(fetchVia(server.port!, ca, 'example.com')).rejects.toThrow()
  } finally {
    server.stop(true)
  }
})

/** An https request to a local port, checked against `ca` under the server name `host`. */
async function fetchVia(port: number, ca: string, host = 'stubs.ditto.test'): Promise<Response> {
  const { connect } = await import('node:tls')
  return new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port, servername: host, ca, rejectUnauthorized: true }, () => {
      socket.write(`GET / HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`)
    })
    let data = ''
    socket.on('data', (d) => (data += d))
    socket.on('end', () => resolve(new Response(data.split('\r\n\r\n').slice(1).join('\r\n\r\n'))))
    socket.on('error', reject)
  })
}

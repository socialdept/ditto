// A certificate authority made fresh for each run, and one certificate from it for every host the stubs
// serve over https. Made with the host's openssl, into a directory the run mounts:
//   ca/ca.pem          the CA certificate, the only file a PDS is given to trust
//   server/cert.pem    the certificate for TLS_HOSTS, with the CA after it
//   server/key.pem     its key, read only by the stubs service

import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * The hosts the certificate covers. A wildcard covers one label, so every stub host is a direct child of ditto.test, or
 * of ditto.internal for OAuth clients, since OAuth refuses a client_id on .test as a local hostname.
 */
export const TLS_HOSTS = ['*.ditto.test', 'ditto.test', '*.ditto.internal']

async function openssl(args: string[], cwd: string) {
  const proc = Bun.spawn(['openssl', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' })
  const [err, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited])
  if (code !== 0) throw new Error(`openssl ${args[0]} failed: ${err.trim()}`)
}

/** Writes a new CA and a server certificate for TLS_HOSTS into dir. */
export async function makeTls(dir: string, hosts = TLS_HOSTS): Promise<{ ca: string; cert: string; key: string }> {
  const ca = join(dir, 'ca')
  const server = join(dir, 'server')
  await mkdir(ca, { recursive: true })
  await mkdir(server, { recursive: true })
  const ec = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes']
  await openssl(['req', '-x509', ...ec, '-days', '400', '-subj', '/CN=ditto test CA', '-keyout', join(ca, 'ca.key'), '-out', join(ca, 'ca.pem'), '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign'], dir)
  const san = hosts.map((h) => `DNS:${h}`).join(',')
  await openssl(['req', '-new', ...ec, '-subj', `/CN=${hosts[0]}`, '-keyout', join(server, 'key.pem'), '-out', join(server, 'req.csr')], dir)
  await Bun.write(join(server, 'ext.cnf'), `subjectAltName=${san}\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n`)
  await openssl(['x509', '-req', '-in', join(server, 'req.csr'), '-CA', join(ca, 'ca.pem'), '-CAkey', join(ca, 'ca.key'), '-CAcreateserial', '-days', '400', '-extfile', join(server, 'ext.cnf'), '-out', join(server, 'leaf.pem')], dir)
  // Valid for 400 days, so clock scenarios that move a PDS forward months still trust it. The CA's key is deleted
  // below, so the long life adds nothing anyone can sign with.
  // The chain goes out with the certificate, so a client that trusts only the CA can follow it.
  await Bun.write(join(server, 'cert.pem'), (await Bun.file(join(server, 'leaf.pem')).text()) + (await Bun.file(join(ca, 'ca.pem')).text()))
  // The CA's key is not needed again, and nothing should be able to sign with it after this.
  await Bun.file(join(ca, 'ca.key')).delete()
  return { ca: join(ca, 'ca.pem'), cert: join(server, 'cert.pem'), key: join(server, 'key.pem') }
}

// A stand-in OAuth client app for space scenarios: a stub serving client metadata with its keys inline, and the ES256
// client attestations (the space beta's proof of which app is asking) signed with its key.

import { buildClientAttestation } from '@atproto/space'
import type { Context, Stub } from './scenario.ts'

const b64url = (data: string | ArrayBuffer) => Buffer.from(typeof data === 'string' ? data : new Uint8Array(data)).toString('base64url')

type KeyPair = { privateKey: CryptoKey; publicJwk: Record<string, unknown> & { kid: string } }

async function newKey(kid: string): Promise<KeyPair> {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair
  const { kty, crv, x, y } = await crypto.subtle.exportKey('jwk', pair.publicKey)
  return { privateKey: pair.privateKey, publicJwk: { kty, crv, x, y, kid, alg: 'ES256', use: 'sig' } }
}

export class ClientApp {
  private constructor(
    readonly stub: Stub,
    readonly clientId: string,
    private key: KeyPair,
  ) {}

  /** Starts a client app on a stub, publishing its metadata and its key. */
  static async start(t: Context): Promise<ClientApp> {
    const stub = await t.stub()
    const clientId = `${stub.url}/client-metadata.json`
    const key = await newKey('key-1')
    await stub.serve({
      'client-metadata.json': {
        client_id: clientId,
        client_name: 'ditto client app',
        // Client metadata allows http only on loopback hosts. The redirect is never followed, and the keys go inline.
        redirect_uris: [`${stub.url.replace(/^http:/, 'https:')}/cb`],
        response_types: ['code'],
        grant_types: ['authorization_code'],
        scope: 'atproto',
        application_type: 'web',
        token_endpoint_auth_method: 'private_key_jwt',
        dpop_bound_access_tokens: true,
        jwks: { keys: [key.publicJwk] },
      },
    })
    return new ClientApp(stub, clientId, key)
  }

  /** A client attestation addressed to `aud`, signed by this app's own key, or by another key to forge one. */
  async attest(aud: string, opts: { forged?: boolean } = {}): Promise<string> {
    const key = opts.forged ? await newKey('key-1') : this.key
    const { header, payload } = buildClientAttestation({ clientId: this.clientId, aud })
    const input = `${b64url(JSON.stringify({ alg: 'ES256', ...header, kid: key.publicJwk.kid }))}.${b64url(JSON.stringify(payload))}`
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key.privateKey, new TextEncoder().encode(input))
    return `${input}.${b64url(sig)}`
  }
}

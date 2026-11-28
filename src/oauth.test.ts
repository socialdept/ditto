import { describe, expect, test } from 'bun:test'
import { DpopKey, challenge, clientId } from './oauth.ts'

const part = (jwt: string, i: number) => JSON.parse(Buffer.from(jwt.split('.')[i]!, 'base64url').toString())

describe('oauth', () => {
  test('a DPoP proof carries its key and verifies with it', async () => {
    const key = await DpopKey.create()
    const proof = await key.proof('POST', 'https://pds.example/oauth/par', { nonce: 'n1', accessToken: 'token' })
    const header = part(proof, 0)
    const payload = part(proof, 1)
    expect(header).toMatchObject({ typ: 'dpop+jwt', alg: 'ES256', jwk: { kty: 'EC', crv: 'P-256' } })
    expect(payload).toMatchObject({ htm: 'POST', htu: 'https://pds.example/oauth/par', nonce: 'n1', ath: challenge('token') })
    const pub = await crypto.subtle.importKey('jwk', header.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
    const [h, p, sig] = proof.split('.')
    expect(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, Buffer.from(sig!, 'base64url'), new TextEncoder().encode(`${h}.${p}`))).toBe(true)
  })

  test('the PKCE challenge is the RFC 7636 example', () => {
    expect(challenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM')
  })

  test('the loopback client id names its redirect and scope', () => {
    const url = new URL(clientId('atproto'))
    expect(url.origin).toBe('http://localhost')
    expect(url.searchParams.get('redirect_uri')).toBe('http://127.0.0.1/callback')
    expect(url.searchParams.get('scope')).toBe('atproto')
  })
})

// A space credential and the P-256 key it binds, acting as a syncer. Requests made with it carry the credential in
// the Atproto-Space-Credential scheme with an RFC 9421 signature over the audience, the repo read or the space host.

import { P256Keypair } from '@atproto/crypto'
import { createSpaceSigHeaders, encapsulate, formatMacRequest } from '@atproto/space'
import type { Context } from './scenario.ts'

type Did = `did:${string}:${string}`
type Session = { did: string; accessJwt: string }

export class SpaceCredential {
  constructor(
    readonly credential: string,
    readonly key: P256Keypair,
    readonly spaceRev?: string,
  ) {}

  /**
   * Asks the space's PDS for a credential, with a delegation token from `as`'s own PDS, or without one. `extra` adds
   * fields to the request, such as a `notify` registration. Fails the scenario when the PDS refuses.
   */
  static async authorize(t: Context, space: string, as?: Session, label = 'authorizeSpaceSync', extra: Record<string, unknown> = {}): Promise<SpaceCredential | undefined> {
    let delegationToken: string | undefined
    if (as) delegationToken = t.ok(await t.query('com.atproto.space.getDelegationToken', { label: `getDelegationToken for ${label}`, auth: { bearer: as.accessJwt }, query: { space } })).body?.token
    const key = await P256Keypair.create()
    const res = t.ok(await t.procedure('com.atproto.space.authorizeSpaceSync', { label, body: { space, credentialKey: key.did(), ...(delegationToken ? { delegationToken } : {}), ...extra } }))
    return new SpaceCredential(res.body.credential, key, res.body.spaceRev)
  }

  /** The same credential presented with another key, which it does not bind. */
  async rebound(): Promise<SpaceCredential> {
    return new SpaceCredential(this.credential, await P256Keypair.create(), this.spaceRev)
  }

  /** Headers presenting the credential to `audience`. */
  async headers(audience: string, scheme = 'Atproto-Space-Credential'): Promise<Record<string, string>> {
    const { headers } = await createSpaceSigHeaders({ authorization: `${scheme} ${this.credential}`, audience: audience as Did, keypair: this.key })
    return headers
  }
}

/** An accept-signature header asking for a MAC under `profile`, made for the repo host's #atproto_kem key. */
export async function macRequest(kemKey: string, profile: string) {
  const encapsulation = await encapsulate(kemKey as Did)
  return { encapsulation, header: formatMacRequest(profile as never, encapsulation.keyShare) }
}

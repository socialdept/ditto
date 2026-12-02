// Registers a did:plc for a stub service on the network's PLC directory: a genesis operation signed by a fresh key,
// naming the services the stub answers for.

import { Secp256k1Keypair, sha256 } from '@atproto/crypto'
import { cborEncode } from '@atproto/lex-cbor'

const B32 = 'abcdefghijklmnopqrstuvwxyz234567'

function base32(bytes: Uint8Array): string {
  let bits = 0
  let value = 0
  let out = ''
  for (const byte of bytes) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31]
  return out
}

const base64url = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url')

export type StubServices = Record<string, { type: string; endpoint: string }>

/** Creates and registers a did:plc whose services point at the stub. The key is the DID's rotation and #atproto key. */
export async function registerDid(plc: string, services: StubServices): Promise<{ did: string; key: Secp256k1Keypair }> {
  const key = await Secp256k1Keypair.create({ exportable: true })
  const unsigned = {
    type: 'plc_operation',
    rotationKeys: [key.did()],
    verificationMethods: { atproto: key.did() },
    alsoKnownAs: [],
    services,
    prev: null,
  }
  const sig = base64url(await key.sign(cborEncode(unsigned)))
  const op = { ...unsigned, sig }
  const did = `did:plc:${base32(await sha256(cborEncode(op))).slice(0, 24)}`
  const res = await fetch(`${plc}/${did}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(op) })
  if (!res.ok) throw new Error(`The PLC directory refused ${did}: ${res.status} ${await res.text()}`)
  return { did, key }
}

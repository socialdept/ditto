// Checks a PDS's sync output with the reference implementation's own repo code.

import { parseCid } from '@atproto/lex-data'
import { verifySignature } from '@atproto/crypto'
import { decode } from '@atproto/lex-cbor'
import { readCar, verifyCommitSig, verifyProofs, verifyRepoCar, type Commit } from '@atproto/repo'

export type VerifiedRepo = { ok: true; rev: string; records: string[] } | { ok: false; error: string }

/** Verifies a getRepo CAR: the commit signature against the DID's key, the MST, and every block's hash. */
export async function verifyRepo(car: Uint8Array | undefined, did: string, signingKey: string): Promise<VerifiedRepo> {
  if (!car?.length) return { ok: false, error: 'The response has no CAR.' }
  try {
    const repo = await verifyRepoCar(car, did, signingKey)
    const records = repo.creates.map((c) => `${c.collection}/${c.rkey}`).sort()
    return { ok: true, rev: repo.commit.rev, records }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
}

/**
 * Verifies a sync.getRecord proof. cid is the record's CID for a proof that it exists, or null for a proof that it
 * does not.
 */
export async function verifyRecordProof(car: Uint8Array | undefined, did: string, signingKey: string, collection: string, rkey: string, cid: string | null) {
  if (!car?.length) return { ok: false as const, error: 'The response has no CAR.' }
  try {
    const { verified } = await verifyProofs(car, [{ collection, rkey, cid: cid ? parseCid(cid) : null }], did, signingKey)
    return verified.length === 1 ? { ok: true as const } : { ok: false as const, error: 'The proof does not prove the claim.' }
  } catch (err) {
    return { ok: false as const, error: (err as Error).message }
  }
}

/** The roots and block CIDs of any CAR. getBlocks returns one without a root. */
export async function carBlocks(car: Uint8Array | undefined) {
  if (!car?.length) return undefined
  try {
    const { roots, blocks } = await readCar(car)
    const cids: string[] = []
    blocks.forEach((_, cid) => cids.push(cid.toString()))
    return { roots: roots.map(String), cids }
  } catch {
    return undefined
  }
}

/**
 * Checks a firehose #commit body: the commit block is in its CAR, signed by the DID's key, for this repo and rev, and
 * every created or updated record's block is there too.
 */
export async function verifyCommitFrame(body: Record<string, any>, signingKey: string): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const { blocks } = await readCar(body.blocks)
    const bytes = blocks.get(body.commit)
    if (!bytes) return { ok: false, error: 'The commit block is not in the frame.' }
    const commit = decode(bytes) as unknown as Commit
    if (commit.did !== body.repo) return { ok: false, error: `The commit is for ${commit.did}, the frame says ${body.repo}.` }
    if (commit.rev !== body.rev) return { ok: false, error: `The commit's rev is ${commit.rev}, the frame says ${body.rev}.` }
    if (!(await verifyCommitSig(commit, signingKey))) return { ok: false, error: "The commit's signature does not verify." }
    for (const op of body.ops ?? []) {
      if ((op.action === 'create' || op.action === 'update') && !blocks.has(op.cid)) return { ok: false, error: `The block for ${op.path} is not in the frame.` }
    }
    return { ok: true }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
}

/** Decodes a service-auth JWT and checks its ES256K or ES256 signature against the DID's key. */
export async function verifyServiceJwt(jwt: string, signingKey: string): Promise<{ ok: true; header: Record<string, any>; payload: Record<string, any> } | { ok: false; error: string }> {
  const parts = jwt.split('.')
  if (parts.length !== 3) return { ok: false, error: 'The token is not a JWT.' }
  try {
    const [header, payload] = parts.slice(0, 2).map((p) => JSON.parse(Buffer.from(p, 'base64url').toString()))
    const data = new TextEncoder().encode(`${parts[0]}.${parts[1]}`)
    const sig = new Uint8Array(Buffer.from(parts[2]!, 'base64url'))
    const ok = await verifySignature(signingKey, data, sig, { jwtAlg: header.alg })
    return ok ? { ok: true, header, payload } : { ok: false, error: 'The signature does not verify.' }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
}

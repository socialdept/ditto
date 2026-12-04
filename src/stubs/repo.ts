// A repo a stub keeps in memory and signs with its DID's #atproto key, so it can answer com.atproto.sync.getRecord
// with a proof the way a PDS does. Lexicon resolution fetches a schema record this way, and checks the commit's
// signature and the record's path in the MST before it trusts it.

import type { Keypair } from '@atproto/crypto'
import { MemoryBlockstore, Repo, WriteOpAction, getRecords, type RecordWriteOp } from '@atproto/repo'

export class StubRepo {
  private constructor(
    private storage: MemoryBlockstore,
    private repo: Repo,
    private key: Keypair,
  ) {}

  static async create(did: string, key: Keypair) {
    const storage = new MemoryBlockstore()
    return new StubRepo(storage, await Repo.create(storage, did, key), key)
  }

  /** Creates or replaces a record in a new signed commit. */
  async put(collection: string, rkey: string, record: Record<string, unknown>) {
    const exists = (await this.repo.getRecord(collection, rkey)) != null
    const op = { action: exists ? WriteOpAction.Update : WriteOpAction.Create, collection, rkey, record } as RecordWriteOp
    this.repo = await this.repo.applyWrites(op, this.key)
  }

  /** The CAR sync.getRecord answers: the commit and the MST path to the record. Undefined when there is no record. */
  async proof(collection: string, rkey: string): Promise<Uint8Array | undefined> {
    if ((await this.repo.getRecord(collection, rkey)) == null) return undefined
    const chunks: Uint8Array[] = []
    for await (const chunk of getRecords(this.storage, this.repo.cid, [{ collection, rkey }])) chunks.push(chunk)
    return Buffer.concat(chunks)
  }
}

import { Secp256k1Keypair } from '@atproto/crypto'
import { MST, MemoryBlockstore, def, readCarWithRoot, verifyCommitSig } from '@atproto/repo'
import { expect, test } from 'bun:test'
import { StubRepo } from './repo.ts'

// Checks the proof the way the reference's lexicon resolver does: the commit is the repo's and signed by its key, and
// the MST holds the record at its path.
test('a record proof verifies against the stub key, and follows a replaced record', async () => {
  const key = await Secp256k1Keypair.create()
  const did = 'did:plc:stubrepotest00000000000'
  const repo = await StubRepo.create(did, key)
  const collection = 'com.atproto.lexicon.schema'
  const rkey = 'com.example.ditto.perms'
  expect(await repo.proof(collection, rkey)).toBeUndefined()

  for (const title of ['first', 'second']) {
    await repo.put(collection, rkey, { $type: collection, lexicon: 1, id: rkey, defs: { main: { type: 'permission-set', title, permissions: [] } } })
    const { root, blocks } = await readCarWithRoot((await repo.proof(collection, rkey))!)
    const store = new MemoryBlockstore(blocks)
    const commit = await store.readObj(root, def.commit)
    expect(commit.did).toBe(did)
    expect(await verifyCommitSig(commit, key.did())).toBe(true)
    const cid = await MST.load(store, commit.data).get(`${collection}/${rkey}`)
    expect(((await store.readRecord(cid!)) as { defs: { main: { title: string } } }).defs.main.title).toBe(title)
  }
})

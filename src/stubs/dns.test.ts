import { expect, test } from 'bun:test'
import { Resolver } from 'node:dns/promises'
import { answer, serveDns, type TxtRecords } from './dns.ts'

/** A query for name and type, as a resolver sends it. */
function query(name: string, type: number) {
  const labels = name.split('.').flatMap((l) => [l.length, ...new TextEncoder().encode(l)])
  return Uint8Array.from([0x12, 0x34, 0x01, 0x00, 0, 1, 0, 0, 0, 0, 0, 0, ...labels, 0, 0, type, 0, 1])
}

const rcode = (res: Uint8Array | undefined) => res![3]! & 0x0f
const answers = (res: Uint8Array | undefined) => (res![6]! << 8) | res![7]!

// Node's resolver is what the reference PDS uses for _lexicon lookups, so the server is checked through it.
test('answers the TXT records set, including one set after it started', async () => {
  const long = 'x'.repeat(300)
  const records: TxtRecords = new Map([
    ['_lexicon.perms.ditto.example.com', ['did=did:plc:abc', 'other=1']],
    ['long.ditto.example.com', [long]],
  ])
  const socket = await serveDns(0, records)
  const resolver = new Resolver({ timeout: 2000, tries: 1 })
  resolver.setServers([`127.0.0.1:${socket.port}`])
  try {
    expect(await resolver.resolveTxt('_LEXICON.perms.ditto.example.com')).toEqual([['did=did:plc:abc'], ['other=1']])
    // A value over 255 bytes goes out as several character-strings. Node gives them as one record's chunks, Bun's
    // resolver as separate records, so the test joins them all.
    expect((await resolver.resolveTxt('long.ditto.example.com')).flat().join('')).toBe(long)
    await expect(resolver.resolveTxt('_lexicon.unset.ditto.example.com')).rejects.toThrow()
    // A record set later is answered without a restart.
    records.set('_lexicon.later.ditto.example.com', ['did=did:plc:later'])
    expect(await resolver.resolveTxt('_lexicon.later.ditto.example.com')).toEqual([['did=did:plc:later']])
  } finally {
    socket.close()
  }
})

// Bun's resolver reports both of these as ENOTFOUND, so they are read from the response itself.
test('a name with records answers another type with no data, and a name without any answers NXDOMAIN', () => {
  const records: TxtRecords = new Map([['_lexicon.perms.ditto.example.com', ['did=did:plc:abc']]])
  const a = answer(query('_lexicon.perms.ditto.example.com', 1), records)
  expect([rcode(a), answers(a)]).toEqual([0, 0])
  const txt = answer(query('_lexicon.perms.ditto.example.com', 16), records)
  expect([rcode(txt), answers(txt)]).toEqual([0, 1])
  // The response keeps the query's id.
  expect([txt![0], txt![1]]).toEqual([0x12, 0x34])
  const missing = answer(query('_lexicon.unset.ditto.example.com', 16), records)
  expect([rcode(missing), answers(missing)]).toEqual([3, 0])
})

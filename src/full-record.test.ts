import { describe, expect, test } from 'bun:test'
import { CID } from 'multiformats/cid'
import { Lexicons, jsonToLex } from '@atproto/lexicon'
import { RecordFiller, type LexiconDoc } from './full-record.ts'
import reference from '../suites/lexicons/reference.json'

const lexicons = reference.lexicons as unknown as Record<string, LexiconDoc>
const records = Object.values(lexicons).filter((d) => d.defs.main?.type === 'record').map((d) => d.id)
const did = 'did:plc:ewvi7nxzyoun6zhxrhs64oiz'
const blob = { $type: 'blob' as const, ref: { $link: 'bafkreibme22gw2h7y2h7tg2fhqotaqjucnbc24deqo72b6mkl2egezxhvy' }, mimeType: 'image/png', size: 70 }

describe('RecordFiller', () => {
  // Lexicons rewrites the documents it is given, so it gets a copy.
  const lex = new Lexicons(structuredClone(Object.values(lexicons)) as never)
  const filler = new RecordFiller(lexicons, { did, blob })

  // @atproto/lexicon cannot follow a ref to another record type, which the reference's validator can. The scenario in
  // suites/lexicons/records.ts checks these against the reference PDS.
  const refersToARecord = new Set(['site.standard.publication'])

  test.each(records.filter((n) => !refersToARecord.has(n)))('fills a valid %s', (nsid) => {
    lex.assertValidRecord(nsid, jsonToLex(filler.record(nsid)))
  })

  test.each([...refersToARecord])('fills %s, which refers to another record type', (nsid) => {
    expect(() => lex.assertValidRecord(nsid, jsonToLex(filler.record(nsid)))).toThrow('Unexpected lexicon type: record')
  })

  test('gives a field holding another record type that record\'s $type', () => {
    const publication = filler.record('site.standard.publication') as { basicTheme: { $type: string } }
    expect(publication.basicTheme.$type).toBe('site.standard.theme.basic')
  })

  test('fills the fields that refer to com.atproto lexicons', () => {
    const follow = filler.record('app.bsky.graph.follow')
    expect(follow.via).toEqual({ uri: `at://${did}/app.bsky.feed.post/3jzfcijpj2z2a`, cid: expect.any(String) })
    const profile = filler.record('app.bsky.actor.profile')
    expect(profile.pinnedPost).toBeDefined()
    expect((profile.labels as { $type: string }).$type).toBe('com.atproto.label.defs#selfLabels')
  })

  test('uses the record key each lexicon asks for', () => {
    expect(filler.rkey('app.bsky.actor.profile')).toBe('self')
    expect(filler.rkey('app.bsky.feed.post')).toBeUndefined()
    expect(filler.rkey('com.atproto.lexicon.schema')).toBe('com.atproto.lexicon.schema')
  })

  test('its CIDs parse', () => {
    const follow = filler.record('app.bsky.graph.follow') as { via: { cid: string } }
    expect(CID.parse(follow.via.cid).code).toBe(0x71)
    expect(CID.parse(blob.ref.$link).code).toBe(0x55)
  })
})

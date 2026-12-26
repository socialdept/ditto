// Fills a PDS with a size's accounts and records: createAccount for each account, then its records through
// applyWrites, 200 at a time with record keys fixed by the plan. The time it takes is the bulk write result.

import { Random } from '../random.ts'
import { Client, pool, Recorder, type Session } from './measure.ts'
import { collectionAt, MIX, planAccounts, recordFor, rkeyAt, type AccountPlan, type Collection, type Size } from './plan.ts'

export type Account = AccountPlan & {
  session: Session
  /** The collection of each record, by index, as an index into MIX. */
  collections: Uint8Array
}

export type Seeded = { accounts: Account[]; accountsMs: number; recordsMs: number; records: number; recorder: Recorder }

const BATCH = 200
const TRIES = 6

/**
 * A seeding call, tried again after a pause when the PDS fails it with a server error or no answer, as a client would
 * do. Every failure still counts as an error in the results. A 4xx is not tried again.
 */
async function retrying(call: () => Promise<{ status: number; json?: any }>) {
  for (let attempt = 1; ; attempt++) {
    const res = await call()
    if (res.status === 200 || (res.status >= 400 && res.status < 500) || attempt === TRIES) return res
    await Bun.sleep(1000 * attempt)
  }
}
const CREATED_AT = Date.UTC(2025, 0, 1)

export async function seed(client: Client, handleDomain: string, size: Size, seedText: string, log: (line: string) => void): Promise<Seeded> {
  const plans = planAccounts(size, seedText)
  const recorder = new Recorder()
  const accounts: Account[] = new Array(plans.length)

  let started = performance.now()
  await pool(plans, 16, async (plan) => {
    const handle = `${plan.name}.${handleDomain}`
    const password = `bench-${plan.name}`
    let res = await retrying(() => client.call('createAccount', 'POST', 'com.atproto.server.createAccount', { body: { handle, email: `${plan.name}@bench.ditto-mail.test`, password }, rec: recorder }))
    // A try that failed after the account was made leaves the handle taken, so sign in to it instead.
    if (res.status === 400) {
      const login = await client.call('createSession', 'POST', 'com.atproto.server.createSession', { body: { identifier: handle, password } })
      if (login.status === 200) res = login
    }
    if (res.status !== 200) throw new Error(`createAccount ${handle} answered ${res.status} ${res.json?.error ?? ''} ${res.json?.message ?? ''}`)
    accounts[plan.index] = { ...plan, session: { did: res.json.did, handle, accessJwt: res.json.accessJwt, refreshJwt: res.json.refreshJwt }, collections: new Uint8Array(plan.records) }
  })
  const accountsMs = performance.now() - started
  log(`  ${accounts.length} accounts in ${(accountsMs / 1000).toFixed(1)} s`)

  started = performance.now()
  let written = 0
  let lastLog = performance.now()
  // The whales go first, since each one is written one batch after another and takes the longest.
  const order = [...accounts].sort((a, b) => b.records - a.records)
  await pool(order, 16, async (account) => {
    const rand = new Random(`${seedText}:records:${account.index}`)
    for (let from = 0; from < account.records; from += BATCH) {
      const writes: { $type: string; collection: string; rkey: string; value: unknown }[] = []
      for (let i = from; i < Math.min(account.records, from + BATCH); i++) {
        const collection = collectionAt(rand)
        account.collections[i] = MIX.findIndex((m) => m.collection === collection)
        const subject = accounts[rand.int(0, accounts.length - 1)]!.session.did
        writes.push({ $type: 'com.atproto.repo.applyWrites#create', collection, rkey: rkeyAt(account.index, i), value: recordFor(collection, rand, subject, new Date(CREATED_AT + i * 1000).toISOString()) })
      }
      const res = await retrying(() => client.call(account.whale ? 'applyWrites (whale)' : 'applyWrites', 'POST', 'com.atproto.repo.applyWrites', { body: { repo: account.session.did, writes }, session: account.session, rec: recorder }))
      if (res.status !== 200) throw new Error(`applyWrites for ${account.session.handle} answered ${res.status} ${res.json?.error ?? ''} ${res.json?.message ?? ''}`)
      written += writes.length
      if (performance.now() - lastLog > 15_000) {
        lastLog = performance.now()
        log(`  ${written.toLocaleString('en-US')} of ${size.records.toLocaleString('en-US')} records, ${Math.round(written / ((performance.now() - started) / 1000))}/s`)
      }
    }
  })
  const recordsMs = performance.now() - started
  log(`  ${written.toLocaleString('en-US')} records in ${(recordsMs / 1000).toFixed(1)} s, ${Math.round(written / (recordsMs / 1000))}/s`)
  return { accounts, accountsMs, recordsMs, records: written, recorder: recorder.finish() }
}

/** The collection of an account's record at an index. */
export const collectionOf = (a: Account, i: number): Collection => MIX[a.collections[i]!]!.collection

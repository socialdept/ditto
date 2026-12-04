// A DNS server for the run network, answering only the TXT records scenarios set, such as `_lexicon.<authority>` for
// lexicon resolution. PDSes that name it in their compose `dns:` setting reach it through Docker's own resolver, which
// answers container names itself and forwards every other name here. A name nobody set answers NXDOMAIN, so nothing in
// a run reaches a real DNS server.

/** TXT values by lowercase name, without a trailing dot. */
export type TxtRecords = Map<string, string[]>

const TXT = 16
const NXDOMAIN = 3
const FORMERR = 1

/** Reads the question of a query. Undefined when the packet is not one this server can answer. */
export function parseQuery(msg: Uint8Array): { id: number; flags: number; name: string; type: number; end: number } | undefined {
  if (msg.length < 12) return undefined
  const view = new DataView(msg.buffer, msg.byteOffset, msg.byteLength)
  if (view.getUint16(4) !== 1) return undefined
  const labels: string[] = []
  let i = 12
  while (i < msg.length && msg[i] !== 0) {
    const len = msg[i]!
    // A query's name is never compressed, and a label is at most 63 bytes.
    if (len > 63 || i + 1 + len > msg.length) return undefined
    labels.push(new TextDecoder().decode(msg.subarray(i + 1, i + 1 + len)))
    i += 1 + len
  }
  if (i + 5 > msg.length) return undefined
  return { id: view.getUint16(0), flags: view.getUint16(2), name: labels.join('.').toLowerCase(), type: view.getUint16(i + 1), end: i + 5 }
}

/** The character-strings of one TXT value: at most 255 bytes each. */
function txtData(value: string): Uint8Array {
  const bytes = new TextEncoder().encode(value)
  const parts: number[] = []
  for (let i = 0; i < bytes.length || i === 0; i += 255) {
    const chunk = bytes.subarray(i, i + 255)
    parts.push(chunk.length, ...chunk)
  }
  return Uint8Array.from(parts)
}

/** The answer to one query: the TXT records set for its name, an empty answer for another type, or NXDOMAIN. */
export function answer(msg: Uint8Array, records: TxtRecords): Uint8Array | undefined {
  if (msg.length < 12) return undefined
  const q = parseQuery(msg)
  const id = (msg[0]! << 8) | msg[1]!
  if (!q) return Uint8Array.from([msg[0]!, msg[1]!, 0x80, FORMERR, 0, 0, 0, 0, 0, 0, 0, 0])
  const values = records.get(q.name)
  const answers = values && q.type === TXT ? values.map(txtData) : []
  const rcode = values ? 0 : NXDOMAIN
  const out: number[] = []
  const u16 = (n: number) => out.push((n >> 8) & 0xff, n & 0xff)
  u16(id)
  // A response, authoritative, with the query's opcode and recursion desired kept, recursion available.
  u16(0x8000 | (q.flags & 0x7900) | 0x0400 | 0x0080 | rcode)
  u16(1)
  u16(answers.length)
  u16(0)
  u16(0)
  out.push(...msg.subarray(12, q.end))
  for (const data of answers) {
    // The name is a pointer to the question's, at offset 12. TTL 0, so a resolver never keeps a value a scenario changes.
    u16(0xc00c)
    u16(TXT)
    u16(1)
    out.push(0, 0, 0, 0)
    u16(data.length)
    out.push(...data)
  }
  return Uint8Array.from(out)
}

/** Serves records over UDP on port. */
export async function serveDns(port: number, records: TxtRecords) {
  return Bun.udpSocket({
    port,
    socket: {
      data(socket, data, fromPort, address) {
        const res = answer(new Uint8Array(data), records)
        if (res) socket.send(res, fromPort, address)
      },
    },
  })
}

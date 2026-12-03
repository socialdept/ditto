// XRPC over HTTP itself. The XRPC spec maps a query to GET and a procedure to POST, and encourages CORS without
// requiring it. It names no status for the wrong HTTP method, so those checks only require a refusal and leave the
// status to the comparison. HEAD and CORS answers are compared, and checked only for not failing on the server.

import { happy, sad, suite } from '../../src/scenario.ts'

const ORIGIN = 'https://app.ditto.test'

export default suite('server.http', [
  sad('a query called with POST is refused', async (t) => {
    const res = await t.http('POST', '/xrpc/com.atproto.server.describeServer', { body: {} })
    t.check(res.status >= 400 && res.status < 500, `describeServer called with POST answers ${res.status}.`)
  }),

  sad('a procedure called with GET is refused', async (t) => {
    const s = await t.createAccount('getproc')
    const res = await t.http('GET', '/xrpc/com.atproto.server.createSession', { query: { identifier: s.handle, password: s.password } })
    t.check(res.status >= 400 && res.status < 500, `createSession called with GET answers ${res.status}.`)
  }),

  happy('HEAD on a query answers without a server error', async (t) => {
    const res = await t.http('HEAD', '/xrpc/com.atproto.server.describeServer')
    t.check(res.status < 500, `HEAD on describeServer answers ${res.status}.`)
  }),

  happy('a CORS preflight for a procedure answers without a server error', async (t) => {
    const res = await t.http('OPTIONS', '/xrpc/com.atproto.server.createSession', {
      headers: { origin: ORIGIN, 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization, content-type' },
    })
    t.check(res.status < 500, `The preflight answers ${res.status}.`)
  }),
])

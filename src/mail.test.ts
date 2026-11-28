import { afterAll, expect, test } from 'bun:test'
import { messages } from './mail.ts'

// One fake catcher answering in each API's shape.
const server = Bun.serve({
  port: 0,
  fetch(req) {
    const url = new URL(req.url)
    if (url.pathname === '/api/v1/search') return Response.json({ messages: [{ ID: 'p1', Subject: 'Confirm your email' }], query: url.searchParams.get('query') })
    if (url.pathname === '/api/v1/message/p1') return Response.json({ Text: 'Your code is ABCDE-12345.' })
    if (url.pathname === '/api/v2/search') return Response.json({ items: [{ ID: 'h1', Content: { Headers: { Subject: ['Reset'] }, Body: 'Code 12345-ABCDE' } }] })
    if (url.pathname === '/mail/messages') return Response.json({ messages: [{ id: 'a1', subject: 'PLC', text: 'XXXXX-YYYYY' }] })
    return new Response('not found', { status: 404 })
  },
})
const base = `http://127.0.0.1:${server.port}/`
afterAll(() => server.stop())

test('reads Mailpit, MailHog and Atmosfera in one shape', async () => {
  expect(await messages('mailpit', base, 'a@b.test')).toEqual([{ id: 'p1', subject: 'Confirm your email', text: 'Your code is ABCDE-12345.' }])
  expect(await messages('mailhog', base, 'a@b.test')).toEqual([{ id: 'h1', subject: 'Reset', text: 'Code 12345-ABCDE' }])
  expect(await messages('atmosfera', base, 'a@b.test')).toEqual([{ id: 'a1', subject: 'PLC', text: 'XXXXX-YYYYY' }])
})

test('a catcher error names the status', async () => {
  await expect(messages('mailpit', `${base}missing`, 'a@b.test')).rejects.toThrow('answered 404')
})

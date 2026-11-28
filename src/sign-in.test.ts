import { afterAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadExpectations, parseExpectations } from './expectations.ts'
import { REFERENCE_SIGN_IN, parseSignIn, signIn } from './sign-in.ts'

// A form sign-in in the shape of Cocoon's: authorize redirects to a form, the form sets a cookie and redirects back,
// consent redirects to the callback.
const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const url = new URL(req.url)
    const signedIn = req.headers.get('cookie')?.includes('session=s1')
    if (url.pathname === '/oauth/authorize' && req.method === 'GET') {
      if (!signedIn) return new Response(null, { status: 303, headers: { location: `/account/signin?${url.searchParams}` } })
      return new Response('consent page')
    }
    if (url.pathname === '/account/signin') {
      const form = new URLSearchParams(await req.text())
      if (form.get('password') !== 'pw') return new Response('wrong', { status: 401 })
      return new Response(null, { status: 303, headers: { location: `/oauth/authorize?${form.get('query_params')}`, 'set-cookie': 'session=s1; Path=/; HttpOnly' } })
    }
    if (url.pathname === '/oauth/authorize' && req.method === 'POST') {
      const form = new URLSearchParams(await req.text())
      const back = form.get('accept_or_reject') === 'accept' ? 'code=c1&state=st' : 'error=access_denied'
      return new Response(null, { status: 303, headers: { location: `http://127.0.0.1/callback?${back}&iss=${encodeURIComponent('https://pds.example')}` } })
    }
    return new Response('not found', { status: 404 })
  },
})
afterAll(() => server.stop(true))

const FORM_STEPS = parseSignIn(
  {
    'sign-in': [
      { get: '{authorize}' },
      { post: '{redirect}', form: { username: '{handle}', password: '{password}', query_params: '{redirect.query}' } },
      { get: '{redirect}' },
      { post: '/oauth/authorize', form: { request_uri: '{request_uri}', accept_or_reject: '{consent}' } },
    ],
  },
  'test',
)!
const input = (over = {}) => ({ url: server.url.href, issuer: 'https://pds.example', clientId: 'http://localhost', requestUri: 'urn:req:1', handle: 'alice.test', did: 'did:plc:alice', password: 'pw', consent: 'accept' as const, ...over })

describe('sign-in steps', () => {
  test('play a form sign-in to the callback', async () => {
    const back = await signIn(FORM_STEPS, input())
    expect(back.searchParams.get('code')).toBe('c1')
  })

  test('carry a refused consent to the callback', async () => {
    const back = await signIn(FORM_STEPS, input({ consent: 'reject' }))
    expect(back.searchParams.get('error')).toBe('access_denied')
  })

  test('name the step that failed', async () => {
    await expect(signIn(FORM_STEPS, input({ password: 'nope' }))).rejects.toThrow('Sign-in step 2 (POST /account/signin) answered 401')
  })

  test('name a value that is missing', async () => {
    const def = parseSignIn({ 'sign-in': [{ get: '/x?c={cookie.none}' }] }, 'test')!
    await expect(signIn(def, input())).rejects.toThrow('{cookie.none} has no value here')
  })

  test('parse the reference sign-in', () => {
    expect('steps' in REFERENCE_SIGN_IN && REFERENCE_SIGN_IN.steps.length).toBe(4)
  })

  test('refuse malformed steps', () => {
    expect(() => parseSignIn({ 'sign-in': [{ get: '/a', post: '/b' }] }, 'f')).toThrow('step 1 needs one of get or post')
    expect(() => parseSignIn({ 'sign-in': [{ get: '/a', form: {} }] }, 'f')).toThrow('a get has no body')
    expect(() => parseSignIn({ 'sign-in': [{ post: '/a', click: 'x' }] }, 'f')).toThrow('unknown keys click')
    expect(() => parseSignIn({ 'sign-in': './x.ts', callback: '{json.url}' }, 'f')).toThrow('only goes with sign-in steps')
  })

  test('read a module path from a .ditto.yml', () => {
    expect(parseExpectations('oauth:\n  sign-in: ./sign-in.ts\n', 'f').signIn).toEqual({ module: './sign-in.ts' })
  })

  test('run a module named by a .ditto.yml, relative to it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ditto-sign-in-'))
    writeFileSync(join(dir, '.ditto.yml'), 'oauth:\n  sign-in: ./sign-in.ts\n')
    writeFileSync(
      join(dir, 'sign-in.ts'),
      `export default async function (o) {
        let res = await o.fetch('/oauth/authorize?request_uri=' + encodeURIComponent(o.requestUri))
        const signin = new URL(res.headers.get('location'), o.issuer)
        const form = (b) => ({ method: 'POST', body: new URLSearchParams(b), headers: { 'content-type': 'application/x-www-form-urlencoded' } })
        await o.fetch(signin.pathname, form({ username: o.handle, password: o.password, query_params: signin.search.slice(1) }))
        res = await o.fetch('/oauth/authorize', form({ request_uri: o.requestUri, accept_or_reject: o.consent }))
        return res.headers.get('location')
      }`,
    )
    const set = await loadExpectations(join(dir, '.ditto.yml'))
    const back = await signIn(set.signIn!, input())
    expect(back.searchParams.get('code')).toBe('c1')
  })
})

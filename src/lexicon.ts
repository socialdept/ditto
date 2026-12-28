// Checks responses against the reference implementation's own lexicons, from @atproto/api.

import { lexicons } from '@atproto/api'
import { jsonToLex } from '@atproto/lexicon'
import type { Response } from './xrpc.ts'

/** Error names any XRPC method may return without declaring them. */
export const GENERIC_ERRORS = new Set([
  'InvalidRequest',
  'ExpiredToken',
  'InvalidToken',
  'AuthenticationRequired',
  'AuthRequired',
  'Forbidden',
  'NotFound',
  'PayloadTooLarge',
  'UpstreamFailure',
  'NotEnoughResources',
  'InternalServerError',
  'MethodNotImplemented',
  'UpstreamTimeout',
  'RateLimitExceeded',
])

/**
 * Error names from the auth layer: service auth tokens, space credentials and OAuth scopes. Any method that takes them
 * may answer these, and no lexicon declares them. A scope refusal is ScopeMissingError on the reference, and
 * InsufficientScope or RFC 6750's insufficient_scope on others.
 */
export const AUTH_ERRORS = new Set([
  'BadJwt',
  'BadJwtIss',
  'BadJwtAudience',
  'BadJwtLexiconMethod',
  'BadJwtSignature',
  'JwtExpired',
  'InvalidCredential',
  'BadSpaceSignature',
  'BadSpaceAudience',
  'ScopeMissingError',
  'InsufficientScope',
  'insufficient_scope',
  'invalid_token',
])

export type LexiconProblem = { kind: 'output' | 'error-name' | 'unknown-method'; detail: string }

export function checkResponse(res: Response): LexiconProblem | undefined {
  const def = lexicons.getDef(res.nsid) as { type?: string; errors?: { name: string }[]; output?: { encoding?: string } } | undefined
  // com.example is reserved for examples, so scenarios name made-up methods there, such as ones a stub answers.
  if (!def) return res.status >= 400 || res.nsid.startsWith('com.example.') ? undefined : { kind: 'unknown-method', detail: `${res.nsid} is not in the lexicons.` }

  if (res.status >= 400) {
    if (!res.error) return undefined
    const declared = (def.errors ?? []).map((e) => e.name)
    if (GENERIC_ERRORS.has(res.error) || AUTH_ERRORS.has(res.error) || declared.includes(res.error)) return undefined
    // INFO: a lexicon with no errors list usually lacks the name, where one with a list means the PDS chose another.
    const rest = declared.length ? `. Declared: ${declared.join(', ')}.` : ', which declares no error names.'
    return { kind: 'error-name', detail: `${res.error} is not declared by ${res.nsid}${rest}` }
  }

  if (def.output?.encoding !== 'application/json' || res.body === undefined) return undefined
  try {
    lexicons.assertValidXrpcOutput(res.nsid, jsonToLex(res.body))
  } catch (err) {
    return { kind: 'output', detail: (err as Error).message }
  }
  return undefined
}

/** Checks a firehose message body against subscribeRepos's message union. */
export function checkFrame(t: string | undefined, body: Record<string, unknown>): LexiconProblem | undefined {
  if (!t) return { kind: 'output', detail: 'The frame has no message type.' }
  try {
    lexicons.assertValidXrpcMessage('com.atproto.sync.subscribeRepos', { $type: `com.atproto.sync.subscribeRepos${t}`, ...body })
  } catch (err) {
    return { kind: 'output', detail: (err as Error).message }
  }
  return undefined
}

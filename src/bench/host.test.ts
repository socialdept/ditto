import { expect, test } from 'bun:test'
import { blueskyImage } from './host.ts'

test('the bench runs the Bluesky PDS image ditto ci pins', async () => {
  expect(await blueskyImage()).toMatch(/^ghcr\.io\/bluesky-social\/pds:[\d.]+@sha256:[0-9a-f]{64}$/)
})

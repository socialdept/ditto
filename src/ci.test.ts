import { expect, test } from 'bun:test'
import { join } from 'node:path'
import { candidateFile, subnet } from './ci.ts'

test('a candidate is a built-in name or a compose file', () => {
  expect(candidateFile('cocoon')).toEndWith(join('ci', 'candidates', 'cocoon.yml'))
  expect(candidateFile(join(import.meta.dir, '../ci/candidates/cocoon.yml'))).toEndWith('cocoon.yml')
  expect(() => candidateFile('nothing-here')).toThrow('No candidate named "nothing-here"')
})

test('a run subnet is a /24 under 10.200 to 10.249, with the DNS address in its lower half and the range above it', () => {
  expect(subnet(() => 0)).toEqual({ DITTO_SUBNET: '10.200.0.0/24', DITTO_IP_RANGE: '10.200.0.128/25', DITTO_DNS_IP: '10.200.0.53' })
  expect(subnet(() => 0.9999)).toEqual({ DITTO_SUBNET: '10.249.255.0/24', DITTO_IP_RANGE: '10.249.255.128/25', DITTO_DNS_IP: '10.249.255.53' })
})

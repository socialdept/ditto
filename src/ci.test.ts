import { expect, test } from 'bun:test'
import { join } from 'node:path'
import { candidateFile } from './ci.ts'

test('a candidate is a built-in name or a compose file', () => {
  expect(candidateFile('cocoon')).toEndWith(join('ci', 'candidates', 'cocoon.yml'))
  expect(candidateFile(join(import.meta.dir, '../ci/candidates/cocoon.yml'))).toEndWith('cocoon.yml')
  expect(() => candidateFile('nothing-here')).toThrow('No candidate named "nothing-here"')
})

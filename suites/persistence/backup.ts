// The same checks as persistence.restart, across a backup: ditto backs the PDS up, empties its data directory and
// restores the backup, with the PDS's own commands when it names them (src/ci.ts operateOn).

import { persistenceScenarios } from '../../src/persistence.ts'
import { suite } from '../../src/scenario.ts'

export default suite('persistence.backup', persistenceScenarios('backup'))

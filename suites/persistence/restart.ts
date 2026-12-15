// What a PDS holds, its sessions, its emailed codes and its firehose, before and after it restarts. The PDS gets 30 s
// to shut down. The scenarios run alone, one target at a time (src/persistence.ts).

import { persistenceScenarios } from '../../src/persistence.ts'
import { suite } from '../../src/scenario.ts'

export default suite('persistence.restart', persistenceScenarios('restart'))

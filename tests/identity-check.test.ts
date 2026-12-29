import { describe, it, expect } from 'vitest'
import { contributorConflict } from '@/lib/ai/identity-check'
import { edgeToFact } from '@/lib/ai/profile-facts'
import type { EdgeView } from '@/lib/analytics/types'

const r = (name: string, zip?: string, employer?: string) => ({ name, zip, employer })

describe('contributorConflict', () => {
  it('accepts one person who moved but kept an employer, or changed jobs but not address', () => {
    expect(contributorConflict([r('Example, Ann D.', '96814', 'Sample Corp.'), r('Example, Ann', '96789', 'SAMPLE CORPORATION')])).toBeNull()
    expect(contributorConflict([r('Example, Ann', '96744', 'Old Job'), r('Example, Ann', '96744', 'New Job'), r('Example, Ann', '96744')])).toBeNull()
    expect(contributorConflict([r('Example, Ann'), r('Example, Ann K.', '96744')])).toBeNull()
  })
  it('rejects different initials, a suffix on some records, and unrelated addresses', () => {
    expect(contributorConflict([r('Example, Ann C.', '96734'), r('Example, Ann J.', '96734')])).toMatch(/C, J/)
    expect(contributorConflict([r('Example, Lee', '96734'), r('Example, Lee Jr.', '96734')])).toMatch(/suffix/)
    expect(contributorConflict([r('Example, Ann', '96734', 'Retired'), r('Example, Ann', '96786', 'Retired')])).toMatch(/nothing in common/)
  })
})

describe('party names in facts', () => {
  const text = (name: string, raw: string) => edgeToFact({ id: 'e', type: 'contributed_to', document_id: 'd', from_id: 'x', to_id: 'y',
    from_name: name, from_name_raw: raw, to_name: 'Pat Alpha', to_name_raw: 'Alpha, Pat', amount: '100', start_date: '2024-01-02' } as unknown as EdgeView)!.text
  it('uses the profile name when the record gives the same one', () => {
    expect(text('Ann Example', 'EXAMPLE, ANN K.')).toMatch(/^Ann Example contributed \$100 to Pat Alpha/)
  })
  it('keeps the recorded name when it is a different party', () => {
    expect(text('Sample Employees Association', 'Sample Employees Association PAC')).toMatch(/^Sample Employees Association PAC contributed/)
    expect(text('Ann Example', 'Example, Ann & Lee')).toMatch(/^Ann & Lee Example contributed/)
  })
})

/** Centrality values checked against hand-worked graphs. */
import { describe, it, expect } from 'vitest'
import { betweennessCentrality, buildAdjacency, eigenvectorCentrality } from '@/lib/analytics/graph/centrality'
import type { GraphLink } from '@/lib/analytics/types'

const graph = (nodes: string[], pairs: [string, string][]) =>
  buildAdjacency(nodes, pairs.map(([source, target]) => ({ source, target, type: 'co_donor', value: 1 }) as GraphLink))

describe('betweennessCentrality', () => {
  it('ranks the middle of a path highest', () => {
    const c = betweennessCentrality(graph(['a', 'b', 'c', 'd', 'e'], [['a', 'b'], ['b', 'c'], ['c', 'd'], ['d', 'e']]))
    // Ordered pairs through c: 8 of 12; through b and d: 6 of 12. Scaled by 2 / ((n - 1)(n - 2)).
    expect(c.get('c')).toBeCloseTo(8 / 6, 10)
    expect(c.get('b')).toBeCloseTo(1, 10)
    expect(c.get('d')).toBeCloseTo(1, 10)
    expect(c.get('a')).toBe(0)
  })

  it('splits credit between equal shortest paths and handles unconnected nodes', () => {
    const c = betweennessCentrality(graph(['a', 'b', 'c', 'd', 'alone'], [['a', 'b'], ['a', 'c'], ['b', 'd'], ['c', 'd']]))
    for (const id of ['a', 'b', 'c', 'd']) expect(c.get(id)).toBeCloseTo(1 / 6, 10)
    expect(c.get('alone')).toBe(0)
  })

  it('handles an empty graph', () => expect(betweennessCentrality(graph([], [])).size).toBe(0))
})

describe('eigenvectorCentrality', () => {
  it('scores a triangle evenly and above its pendant node', () => {
    const c = eigenvectorCentrality(graph(['a', 'b', 'c', 'd'], [['a', 'b'], ['b', 'c'], ['a', 'c'], ['a', 'd']]))
    expect(c.get('b')).toBeCloseTo(c.get('c')!, 6)
    expect(c.get('a')!).toBeGreaterThan(c.get('b')!)
    expect(c.get('b')!).toBeGreaterThan(c.get('d')!)
  })
})

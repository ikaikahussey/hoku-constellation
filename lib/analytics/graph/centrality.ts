/**
 * Pure-TS centrality algorithms. No external deps.
 * - betweenness(): Brandes' algorithm, unweighted.
 * - eigenvector(): power iteration.
 * - degree(): simple neighbor count.
 *
 * Input graph representation is an adjacency map built from GraphLink[].
 */
import type { GraphLink } from '../types'

export type AdjMap = Map<string, Set<string>>

export function buildAdjacency(nodeIds: string[], links: GraphLink[]): AdjMap {
  const adj: AdjMap = new Map()
  for (const n of nodeIds) adj.set(n, new Set())
  for (const l of links) {
    const s = String(l.source), t = String(l.target)
    if (!adj.has(s) || !adj.has(t)) continue
    adj.get(s)!.add(t)
    adj.get(t)!.add(s)
  }
  return adj
}

export function degreeCentrality(adj: AdjMap): Map<string, number> {
  const out = new Map<string, number>()
  const n = adj.size
  for (const [id, neigh] of adj) {
    out.set(id, n > 1 ? neigh.size / (n - 1) : 0)
  }
  return out
}

/** Compressed adjacency: neighbours of node i are `targets[offsets[i]..offsets[i + 1]]`. */
function toIndexed(adj: AdjMap): { nodes: string[]; offsets: Int32Array; targets: Int32Array } {
  const nodes = [...adj.keys()]
  const index = new Map(nodes.map((id, i) => [id, i]))
  const offsets = new Int32Array(nodes.length + 1)
  nodes.forEach((id, i) => { offsets[i + 1] = offsets[i] + adj.get(id)!.size })
  const targets = new Int32Array(offsets[nodes.length])
  let k = 0
  for (const id of nodes) for (const m of adj.get(id)!) targets[k++] = index.get(m)!
  return { nodes, offsets, targets }
}

/**
 * Brandes' betweenness (unweighted), O(V·E), on typed arrays so graphs with millions of links stay
 * tractable. Values are scaled by 2 / ((n - 1)(n - 2)); callers compare them with the graph's maximum.
 */
export function betweennessCentrality(adj: AdjMap): Map<string, number> {
  const { nodes, offsets, targets } = toIndexed(adj)
  const n = nodes.length
  const cb = new Float64Array(n)
  const sigma = new Float64Array(n)
  const delta = new Float64Array(n)
  const dist = new Int32Array(n).fill(-1)
  const order = new Int32Array(n)

  for (let s = 0; s < n; s++) {
    let head = 0, tail = 0
    sigma[s] = 1; dist[s] = 0; order[tail++] = s
    while (head < tail) {
      const v = order[head++]
      const next = dist[v] + 1
      for (let k = offsets[v]; k < offsets[v + 1]; k++) {
        const w = targets[k]
        if (dist[w] < 0) { dist[w] = next; order[tail++] = w }
        if (dist[w] === next) sigma[w] += sigma[v]
      }
    }
    for (let i = tail - 1; i > 0; i--) {
      const w = order[i]
      const share = (1 + delta[w]) / sigma[w]
      const prev = dist[w] - 1
      for (let k = offsets[w]; k < offsets[w + 1]; k++) {
        const v = targets[k]
        if (dist[v] === prev) delta[v] += sigma[v] * share
      }
      cb[w] += delta[w]
    }
    for (let i = 0; i < tail; i++) { const v = order[i]; sigma[v] = 0; delta[v] = 0; dist[v] = -1 }
  }
  // Normalize: divide by (n-1)(n-2) for undirected
  const norm = n > 2 ? 2 / ((n - 1) * (n - 2)) : 0
  return new Map(nodes.map((id, i) => [id, cb[i] * norm]))
}

/** Power iteration for eigenvector centrality. Deterministic start vector. */
export function eigenvectorCentrality(adj: AdjMap, iterations = 50, tol = 1e-6): Map<string, number> {
  const { nodes, offsets, targets } = toIndexed(adj)
  const n = nodes.length
  let x = new Float64Array(n).fill(1 / n)
  for (let iter = 0; iter < iterations; iter++) {
    const y = new Float64Array(n)
    let norm = 0
    for (let i = 0; i < n; i++) {
      for (let k = offsets[i]; k < offsets[i + 1]; k++) y[i] += x[targets[k]]
      norm += y[i] * y[i]
    }
    norm = Math.sqrt(norm) || 1
    let diff = 0
    for (let i = 0; i < n; i++) { y[i] /= norm; diff += Math.abs(y[i] - x[i]) }
    x = y
    if (diff < tol) break
  }
  return new Map(nodes.map((id, i) => [id, x[i]]))
}

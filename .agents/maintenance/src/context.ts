import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { describe } from './catalog.ts'
import { contentId, knownIds, parseGuide } from './instructions.ts'
import { readTrace } from './trials.ts'

type GuideRef = { kind: string, name: string }
type Block = { id: string, origins: { document: number, index: number }[], reused: boolean, text?: string }
type Session = { task: string, reads: { kind: string, source: string, text: string }[] }
type Cost = {
  kind: string
  source: string
  id: string
  baseline: number
  candidate: number
  first?: { step: number, paragraph: number }
}

// Keep fenced examples whole. Preserve separators in the cost ledger so all bytes reconcile.
function paragraphs (text: string) {
  const blocks = []
  let fence
  let start = 0
  let blank = false
  for (const match of text.matchAll(/[^\n]*\n|[^\n]+$/g)) {
    const line = match[0]
    if (blank && line.trim()) {
      blocks.push(text.slice(start, match.index))
      start = match.index
    }
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (marker && !fence) fence = marker
    else if (fence && marker?.startsWith(fence) && line.trim() === marker) fence = undefined
    blank = !fence && !line.trim()
  }
  blocks.push(text.slice(start))
  return blocks
}

const identify = (text: string) => contentId('paragraph-v1', text.trimEnd())

function guide (kind: string, name: string) {
  if (kind === 'rule') return describe({ kind, name })
  if (kind !== 'profile') {
    assert.ok(kind === 'skill' || kind === 'role', 'Choose a catalog guide')
    return describe({ kind, name })
  }
  // Only load a host profile with a corresponding, trusted role.
  const role = describe({ kind: 'role', name })
  const file = '.github/agents/' + role.name + '.agent.md'
  const { metadata, body } = parseGuide(readFileSync(new URL('../../../' + file, import.meta.url), 'utf8'), file)
  return { ...metadata, body, file }
}

export function guideBundle ({ guides, seen = [] }: { guides: GuideRef[], seen?: string[] }) {
  assert.ok(Array.isArray(guides) && guides.length && guides.length <= 30, 'Choose up to 30 guides')
  const known = knownIds(seen)
  const blocks = new Map<string, Block>()
  const documents = guides.map(({ name, kind }, document) => {
    const { body, ...metadata } = guide(kind, name)
    const ids = paragraphs(body).map((text, index) => {
      const id = identify(text)
      let block = blocks.get(id)
      if (!block) {
        const reused = known.has(id)
        block = { id, origins: [], reused, ...(!reused && { text: text.trimEnd() }) }
        blocks.set(id, block)
      }
      block.origins.push({ document, index })
      return id
    })
    return { ...metadata, kind, ids }
  })
  return { documents, blocks: [...blocks.values()] }
}

// Reconstruct ordered inventories, but never echo source text or log payloads.
export function contextReplay ({ baseline, candidate }: { baseline: Session, candidate: Session }) {
  assert.ok(typeof baseline?.task === 'string' && baseline.task.trim() && baseline.task === candidate?.task, 'Different or missing task')
  const costs = new Map<string, Cost>()
  function inventory (arm: 'baseline' | 'candidate', { reads }: Session) {
    const trace = readTrace({ reads })
    const steps = trace.steps.map((step, index) => {
      const blocks = paragraphs(reads[index].text).map((text, paragraph) => {
        const id = identify(text)
        const bytes = Buffer.byteLength(text)
        const key = JSON.stringify([step.kind, step.source, id])
        let record = costs.get(key)
        if (!record) {
          record = { kind: step.kind, source: step.source, id, baseline: 0, candidate: 0 }
          costs.set(key, record)
        }
        record[arm] += bytes
        if (arm === 'candidate' && !record.first) record.first = { step: step.step, paragraph: paragraph + 1 }
        return { id, bytes }
      })
      return { ...step, blocks }
    })
    return { ...trace, steps }
  }
  const before = inventory('baseline', baseline)
  const after = inventory('candidate', candidate)
  const changes = [...costs.values()].filter(row => row.baseline !== row.candidate)
    .map(row => ({ ...row, delta: row.candidate - row.baseline })).sort((a, b) => b.delta - a.delta)
  return {
    baseline: before,
    candidate: after,
    byteDelta: after.bytes - before.bytes,
    largestIncrease: changes.find(row => row.delta > 0) ?? null,
    changes
  }
}

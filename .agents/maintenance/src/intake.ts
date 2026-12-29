import assert from 'node:assert/strict'

const filled = value => typeof value === 'string' && value.trim() &&
  !/^(?:_?no response_?|n\/?a|none|unknown|todo|tbd|待填写|待补充|未知|无|\.\.\.|…)[。.?!]?$/i.test(value.trim())

// Inspect the rendered GitHub form locally. Never return report text, links or logs.
export function issueReport (body) {
  const sections = new Map()
  let heading
  let fence
  for (const line of body.replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/)) {
    const marker = /^\s*(```+|~~~+)/.exec(line)?.[1]
    if (marker) {
      if (!fence) fence = marker
      else if (marker.startsWith(fence)) fence = undefined
      continue
    }
    const title = !fence && /^###\s+(.+)/.exec(line)
    if (title) heading = title[1].trim()
    else if (heading && filled(line)) sections.set(heading, (sections.get(heading) ?? '') + line + '\n')
  }
  const get = label => sections.get(label) ?? ''
  const version = get('Taro 版本')
  const system = get('环境信息')
  const platform = get('相关平台')
  const selected = platform.split('\n').filter(line => /^\s*[-*] \[x\]\s+\S/i.test(line))
  const narrative = [get('问题描述'), get('复现步骤'), system, get('编译器')].join('\n')
  const exact = /\bv?\d+\.\d+\.\d+\b/i.test(version) ||
    /(?:@tarojs\/(?:cli|taro)\b|\btaro(?: cli)?\b)[ \t:@=|-]*v?\d+\.\d+\.\d+\b/i.test(system)
  const checks: Record<string, boolean> = {
    version: exact,
    framework: !!get('使用框架'),
    platform: selected.length > 0,
    description: !!get('问题描述'),
    reproduction: /https?:\/\/[^\s)]+/i.test(get('复现链接')),
    steps: !!get('复现步骤'),
    environment: !!system,
    compiler: /(?:^|[^\w/@-])(?:rspack|vite|webpack5?)(?![\w/-])/i.test(narrative)
  }
  if (selected.some(line => line.includes('小程序'))) checks.baseLibrary = /\d+\.\d+/.test(get('小程序基础库版本'))
  return { missing: Object.keys(checks).filter(field => !checks[field]), checks }
}

// Shared case, command and environment identify comparable observations.
export function evidenceReport (record) {
  assert.ok(record && typeof record === 'object' && !Array.isArray(record), 'Expected a regression record')
  const gaps = []
  for (const key of ['case', 'command', 'environment', 'assertion', 'control']) {
    if (!filled(record[key])) gaps.push(key)
  }
  for (const [phase, status] of [['before', 'assertion-failed'], ['after', 'passed']]) {
    const run = record[phase]
    for (const key of ['case', 'command', 'environment', 'assertion']) {
      if (run && Object.hasOwn(run, key) && run[key] !== record[key]) gaps.push(phase + '.' + key)
    }
    if (!filled(run?.revision)) gaps.push(phase + '.revision')
    if (run?.status !== status) gaps.push(phase + '.status')
    if (!filled(run?.observed)) gaps.push(phase + '.observed')
    if (run?.control !== 'passed') gaps.push(phase + '.control')
  }
  const before = record.before?.revision
  const after = record.after?.revision
  if (filled(before) && filled(after) && before.trim() === after.trim()) {
    gaps.push('distinct revisions')
  }
  return { complete: !gaps.length, gaps }
}

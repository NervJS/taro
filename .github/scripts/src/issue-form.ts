// This module also runs from a sparse checkout without workspace dependencies.
export const filled = (value: unknown) => typeof value === 'string' && value.trim().length > 0 &&
  !/^(?:_?no response_?|n\/?a|none|unknown|todo|tbd|待填写|待补充|未知|无|\.\.\.|…)[。.?!]?$/i.test(value.trim())

function sectionsOf (body: string) {
  const sections = new Map<string, string[]>()
  let section: string[] | undefined
  let fence: string | undefined
  for (const line of body.replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/)) {
    const marker = /^\s*(```+|~~~+)/.exec(line)?.[1]
    if (marker) {
      if (!fence) fence = marker
      else if (marker.startsWith(fence)) fence = undefined
      continue
    }
    const title = !fence && /^###\s+(.+)/.exec(line)
    if (title) {
      const key = title[1].trim()
      section = sections.get(key) ?? []
      sections.set(key, section)
    } else if (section && filled(line)) section.push(line)
  }
  return (name: string) => sections.get(name)?.join('\n').trim() ?? ''
}

// Only the reproduction field can supply a link. Template footers and links in
// logs are common, even when the author has provided no reproduction.
export function parseForm (body: string) {
  const get = sectionsOf(body)
  const version = get('Taro 版本')
  const system = get('环境信息')
  const framework = get('使用框架') || get('相关框架')
  const platform = get('相关平台').split('\n').flatMap(line => {
    const checked = /^\s*[-*] \[x\]\s+(.+)/i.exec(line)
    return checked ? [checked[1].trim()] : []
  })
  const major = /^v?(\d+)(?:\.\d+\.\d+(?:[-+][\w.-]+)?)?$/i.exec(version)
  const exact = /\bv?\d+\.\d+\.\d+\b/i.test(version) ||
    /(?:@tarojs\/(?:cli|taro)|\btaro(?: cli)?)(?![\w/-])[ \t:@=|]*(?:[~^]?[\w.*+-]{1,64}[ \t]*=>[ \t]*)?v?\d+\.\d+\.\d+\b/i.test(system)
  const narrative = [get('问题描述'), get('复现步骤'), get('功能描述'), system].join('\n')
  const compiler = get('编译器')
  const source = compiler || narrative
  const compilers = [...new Set(Array.from(source.matchAll(/(?<![\w/@-])(rspack|vite|webpack(?: *5)?)(?![\w/-])/gi),
    match => match[1].toLowerCase().replaceAll(' ', '')))]
  const checks: Record<string, boolean> = {
    version: exact,
    framework: !!framework,
    platform: platform.length > 0,
    description: !!get('问题描述'),
    reproduction: /https?:\/\/[^\s)]+/i.test(get('复现链接')),
    steps: !!get('复现步骤'),
    environment: !!system,
    compiler: compilers.length > 0
  }
  if (platform.some(name => name.includes('小程序'))) checks.baseLibrary = /\d+\.\d+/.test(get('小程序基础库版本'))
  return {
    checks,
    compilers,
    selectedCompiler: /^(?:Rspack|Vite|Webpack 5)$/i.test(compiler) ? compilers[0] : undefined,
    fields: { version: [major ? 'v' + major[1] : version], framework: [framework], platform, area: [get('相关领域')] }
  }
}

export function issueReport (body: string) {
  const { checks } = parseForm(body)
  return { missing: Object.keys(checks).filter(field => !checks[field]), checks }
}

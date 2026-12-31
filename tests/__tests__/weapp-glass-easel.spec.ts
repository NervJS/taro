import { Template } from '../../packages/taro-platform-weapp/src/template'

function buildTemplate (useXS: boolean, platform = 'weapp') {
  const template = new Template()
  template.Adapter.type = platform
  template.baseLevel = 3
  template.isUseXS = useXS
  const markup = template.buildTemplate({
    includes: new Set(['block', 'audio', 'view', 'input', 'native-slot']),
    exclude: new Set<string>(),
    thirdPartyComponents: new Map([
      ['my-card', new Set(['id', 'data-sid', 'onTap', 'bindtap', '@tap', 'onItemClick', 'bind:item-click', 'title'])]
    ]),
    includeAll: false
  })
  return { markup, template }
}

describe.each([true, false])('WeChat glass-easel templates (WXS: %s)', useXS => {
  test('keeps the child loop but omits node attributes from logical blocks', () => {
    const { markup } = buildTemplate(useXS)
    expect(markup).not.toMatch(/<block\s[^>]*(?:id|data-sid)=/)
    expect(markup.match(/<block>\s*<template [^>]*wx:for="{{i\.cn}}"/g)).toHaveLength(2)
  })

  test('emits a single node identity without changing the audio property aliases', () => {
    const { markup, template } = buildTemplate(useXS)
    expect(template.componentsAlias.audio.id).toBeDefined()
    for (const name of ['audio', 'view', 'input', 'slot', 'my-card']) {
      const tags = markup.match(new RegExp(`<${name} [^>]*>`, 'g')) || []
      expect(tags.length).toBeGreaterThanOrEqual(name === 'input' ? 2 : 1)
      for (const tag of tags) {
        expect(tag.match(/ id="[^"]*"/g)).toEqual([' id="{{i.uid||i.sid}}"'])
        expect(tag.match(/ data-sid="[^"]*"/g)).toEqual([' data-sid="{{i.sid}}"'])
      }
    }
  })

  test('deduplicates third-party attributes after mapping event names', () => {
    const { markup } = buildTemplate(useXS)
    const tags = markup.match(/<my-card [^>]*>/g) || []
    expect(tags).toHaveLength(2)
    for (const tag of tags) {
      expect(tag.match(/ bindtap="eh"/g)).toHaveLength(1)
      expect(tag.match(/ bind:item-click="eh"/g)).toHaveLength(1)
      expect(tag).toContain('title="{{i.title}}"')
    }
  })
})

test('retains attributes injected into a logical block', () => {
  const template = new Template()
  template.internalComponents = { ...template.internalComponents, Block: { slot: '' } }
  template.baseLevel = 2
  const markup = template.buildTemplate({
    includes: new Set(['block']),
    exclude: new Set<string>(),
    thirdPartyComponents: new Map(),
    includeAll: false
  })
  expect(markup).toContain(`<block slot="{{i.${template.componentsAlias.block.slot}}}">`)
})

test('preserves node attributes for platforms reusing the WeChat template', () => {
  expect(buildTemplate(true, 'qq').markup).toMatch(/<block\s+id="[^"]+" data-sid="[^"]+">/)
})

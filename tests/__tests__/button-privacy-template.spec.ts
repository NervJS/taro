import { Template as AlipayTemplate } from '../../packages/taro-platform-alipay/src/template'
import { Template as WeappTemplate } from '../../packages/taro-platform-weapp/src/template'

const config = {
  includes: new Set(['button']),
  exclude: new Set<string>(),
  thirdPartyComponents: new Map<string, Set<string>>(),
  includeAll: false
}

describe('Button privacy authorization event', () => {
  test('preserves camel case in Alipay AXML', () => {
    const axml = new AlipayTemplate().buildTemplate(config)
    expect(axml).toContain('onAgreePrivacyAuthorization="eh"')
    expect(axml).not.toContain('onagreeprivacyauthorization=')
  })

  test('keeps the lowercase binding in WeChat WXML', () => {
    const template = new WeappTemplate()
    template.baseLevel = 2
    const wxml = template.buildTemplate(config)
    expect(wxml).toContain('bindagreeprivacyauthorization="eh"')
    expect(wxml).not.toContain('bindAgreePrivacyAuthorization=')
  })
})

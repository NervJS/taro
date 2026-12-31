import { Shortcuts, UnRecursiveTemplate } from '@tarojs/shared/dist/template'

import type { Attributes } from '@tarojs/shared/dist/template'
import type { IOptions } from './index'

export class Template extends UnRecursiveTemplate {
  pluginOptions: IOptions
  supportXS = true
  Adapter = {
    if: 'wx:if',
    else: 'wx:else',
    elseif: 'wx:elif',
    for: 'wx:for',
    forItem: 'wx:for-item',
    forIndex: 'wx:for-index',
    key: 'wx:key',
    xs: 'wxs',
    type: 'weapp'
  }

  transferComponents: Record<string, Record<string, string>> = {}

  constructor (pluginOptions?: IOptions) {
    super()
    this.pluginOptions = pluginOptions || {}
    this.nestElements.set('root-portal', 3)
  }

  setInputCursorColor (cursorColor: string) {
    if (this.internalComponents.Input['cursor-color'] === cursorColor) return

    this.internalComponents = {
      ...this.internalComponents,
      Input: {
        ...this.internalComponents.Input,
        'cursor-color': cursorColor
      }
    }
    if (this.miniComponents) {
      this.miniComponents = this.createMiniComponents(this.internalComponents)
    }
  }

  buildXsTemplate (filePath = './utils') {
    return `<wxs module="xs" src="${filePath}.wxs" />`
  }

  protected buildComponentAttrs (attrs: Attributes, nodeName: string) {
    if (this.Adapter.type !== 'weapp') return super.buildComponentAttrs(attrs, nodeName)

    // glass-easel 采用第一个同名属性。保留框架统一生成的节点标识，
    // 只在输出时排除 audio 等组件声明的 id，避免改变运行时的属性别名。
    if ('id' in attrs || 'data-sid' in attrs) {
      attrs = { ...attrs }
      delete attrs.id
      delete attrs['data-sid']
    }
    // 逻辑节点 block 不支持 id 和 data-sid，但仍需保留插件注入的 slot 等属性。
    return super.buildComponentAttrs(attrs, nodeName, nodeName !== 'block')
  }

  protected getThirdPartyAttrNames (attrs: Set<string>) {
    const names = super.getThirdPartyAttrNames(attrs)
    if (this.Adapter.type !== 'weapp') return names
    // 不同写法的事件可能映射到同一个 WXML 属性，例如 onTap 和 bindtap。
    const unique = new Set(names)
    unique.delete('id')
    unique.delete('data-sid')
    return Array.from(unique)
  }

  createMiniComponents (components): any {
    const result = super.createMiniComponents(components)

    // PageMeta & NavigationBar
    this.transferComponents['page-meta'] = result['page-meta']
    this.transferComponents['navigation-bar'] = result['navigation-bar']
    delete result['page-meta']
    delete result['navigation-bar']

    return result
  }

  replacePropName (name: string, value: string, componentName: string, componentAlias) {
    if (value === 'eh') {
      const nameLowerCase = name.toLowerCase()
      if (nameLowerCase === 'bindlongtap' && componentName !== 'canvas') return 'bindlongpress'
      return nameLowerCase
    }
    if (componentName === 'share-element') {
      const mapKeyAlias = componentAlias.mapkey
      if (value === `i.${mapKeyAlias}`) return 'key'
    }
    return name
  }

  buildXSTepFocus (nn: string) {
    if (this.pluginOptions.enablekeyboardAccessory) {
      const textarea = this.componentsAlias.textarea._num
      const input = this.componentsAlias.input._num
      const ka = this.componentsAlias['keyboard-accessory']._num
      return `function(i, prefix) {
      var s = i.focus !== undefined ? 'focus' : 'blur'
      var r = prefix + i.${nn} + '_' + s
      if ((i.nn === '${textarea}' || i.nn === '${input}') && i.cn[0] && i.cn[0].nn === '${ka}') {
        r = r + '_ka'
      }
      return r
    }`
    } else {
      return super.buildXSTepFocus(nn)
    }
  }

  modifyTemplateResult = (res: string, nodeName: string, _, children) => {
    if (nodeName === 'keyboard-accessory') return ''

    if ((nodeName === 'textarea' || nodeName === 'input') && this.pluginOptions.enablekeyboardAccessory) {
      const list = res.split('</template>')
      const componentAlias = this.componentsAlias[nodeName]
      const nodeNameAlias = componentAlias._num
      const xs = `xs.a(c, item.${Shortcuts.NodeName}, l)`

      const target = `
    <keyboard-accessory style="{{i.cn[0].st}}" class="{{i.cn[0].cl}}" bindtap="eh"  id="{{i.cn[0].uid||i.cn[0].sid}}" data-sid="{{i.cn[0].sid}}">
      <block wx:for="{{i.cn[0].cn}}" wx:key="sid">
        <template is="{{${xs}}}" data="{{i:item,c:c+1,l:xs.f(l,item.${Shortcuts.NodeName})}}" />
      </block>
    </keyboard-accessory>
  `

      const templateFocus = list[1]
        .replace(children, target)
        .replace(`_${nodeNameAlias}_focus`, `_${nodeNameAlias}_focus_ka`)

      const templateBlur = list[2]
        .replace(children, target)
        .replace(`_${nodeNameAlias}_blur`, `_${nodeNameAlias}_blur_ka`)

      list.splice(3, 0, templateFocus, templateBlur)
      return list.join('</template>')
    }

    return res
  }

  buildPageTemplate = (baseTempPath: string, page) => {
    let pageMetaTemplate = ''
    const pageConfig = page?.content

    if (pageConfig?.enablePageMeta) {
      const getComponentAttrs = (componentName: string, dataPath: string) => {
        return Object.entries(this.transferComponents[componentName]).reduce((sum, [key, value]) => {
          sum += `${key}="${value === 'eh' ? value : `{{${value.replace('i.', dataPath)}}}`}" `
          return sum
        }, '')
      }
      const pageMetaAttrs = getComponentAttrs('page-meta', 'pageMeta.')
      const navigationBarAttrs = getComponentAttrs('navigation-bar', 'navigationBar.')

      pageMetaTemplate = `
<wxs module="xs" src="${baseTempPath.replace('base.wxml', 'utils.wxs')}" />
<page-meta data-sid="{{pageMeta.sid}}" ${pageMetaAttrs}>
  <navigation-bar ${navigationBarAttrs}/>
</page-meta>`
    }

    const template = `<import src="${baseTempPath}"/>${pageMetaTemplate}
<template is="taro_tmpl" data="{{${this.dataKeymap('root:root')}}}" />`

    return template
  }
}

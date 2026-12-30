# `@tarojs/plugin-platform-weapp`

Taro 插件。用于支持编译为微信小程序。

## 在 WebView 页面使用 glass-easel

微信基础库 3.8.12 起支持在 WebView 中使用 glass-easel。先在应用配置中开启按需注入，再为需要启用的页面设置组件框架。

```ts
// app.config.ts
export default defineAppConfig({
  pages: ['pages/index/index'],
  lazyCodeLoading: 'requiredComponents'
})
```

```ts
// pages/index/index.config.ts
export default definePageConfig({
  componentFramework: 'glass-easel',
  glassEaselWebview: true
})
```

`componentFramework` 启用 glass-easel WXML 编译器，`glassEaselWebview` 确保 WebView 同时使用对应的运行时。可在 vConsole 路由日志中确认实际运行时。若要全局启用，将这两个字段一起移至应用配置。

页面依赖的自定义组件也会使用新的编译器。迁移时请检查共享组件、原生 WXML 和节点查询选择器，详见[微信 glass-easel 适配指引](https://developers.weixin.qq.com/miniprogram/dev/framework/custom-component/glass-easel/migration.html)。

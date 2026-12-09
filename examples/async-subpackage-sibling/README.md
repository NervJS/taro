# 微信混合开发：并列异步分包 + 组件入口多页复用 + `node_modules` 规则示例

本示例演示在宿主微信小程序**主包零侵入**（连 `runtime.js` / `app.js` / `base.wxml` 都必须落在分包内）的前提下，使用顶层 `asyncSubPackages` 完成以下 4 个典型业务闭环：

1. **同步与异步并列分包（无嵌套）**：`outputRoot: 'dist/cart'` 搭配 `asyncSubPackages[].root: '../cart-async'`，构建产物直接产出两个平级分包目录，宿主 `miniapp/app.json` 分别注册 `pages/cart` 和 `pages/cart-async`，`runtime.js` 自动生成 `require.async('../cart-async/...')`。
2. **主页作为 `component` 多页复用**：`app.config.js` 配置 `pages: [], components: ['pages/cart/index']`，宿主 `pages/entry/index`（首页挂载）和 `pages/modal-host/index`（独立页/弹层挂载）均通过 `usingComponents` + `componentPlaceholder` 复用同一个购物车组件，异步分包样式自动回填到购物车组件的 `.wxss`。
3. **`test` 同时匹配 `src` 与 `node_modules`**：规则使用 Webpack 风格 `test: [/^src\/components\/popups\//, /^node_modules\/mock-cart-popup\//]`，将源码弹窗组件与跨团队 npm 组件包一并拆入 `../cart-async`。
4. **同步链 + 异步链共用三方库去重**：`mock-shared-ui` 同时被同步入口与异步弹窗引用，构建不报错，且只打一份落在同步包内。

## 构建与预览

在仓库根目录执行：

```bash
pnpm install
pnpm --filter @tarojs/runner-utils build
pnpm --filter @tarojs/webpack5-runner build
pnpm --filter async-subpackage-sibling-example run build
```

构建完成后，`plugin-mv/index.js` 会将 `taro-project/dist/cart` 与 `taro-project/dist/cart-async` 同步到 `miniapp/pages/cart` 与 `miniapp/pages/cart-async`。

如需验证纯组件构建模式（`taro build native-components --type weapp --new-blended`，不产出 `app.js` / `app.json`），可直接执行：

```bash
rm -rf examples/async-subpackage-sibling/taro-project/dist
pnpm --filter async-subpackage-sibling-example run build:native
```

使用微信开发者工具导入 `examples/async-subpackage-sibling/miniapp`：
1. 进入首页即可看到挂载的购物车组件，点击按钮分别动态加载 `src` 弹窗和 `node_modules` 弹窗；
2. 点击跳转“独立页 / 弹层宿主页”，验证同一购物车组件在另一页面同样能正常触发 `require.async('../cart-async/...')` 并命中回填样式。

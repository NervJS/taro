# 共享运行时（split 模式）接入指南

面向业务接入方的使用文档。只讲怎么用，以及自动维护产物和残留清理的必要行为，不展开内部实现。

## 一、这是什么

开启后，Taro / React 运行时不再打进每个业务包，而是由一个独立的异步核分包 `shared-async-v1` 统一提供；业务包内只保留一个体积很小的同步核 `taro-shared-sync.js`。

**收益**：多个独立编译的业务包接入同一个宿主小程序时，共享同一份运行时，业务包体积各减约 200KB（Taro + React 运行时）。

**适用**：微信小程序（weapp）、React 框架、webpack5 编译器。`compiler` 可写为 `'webpack5'` 或 `{ type: 'webpack5' }`，缺省时使用 webpack5；Vite 不支持共享运行时。其它限制见下方「五、限制与报错」。

## 二、开启命令

在业务包的构建命令后加两个 flag：

```bash
taro build --type weapp --shared-runtime --shared-runtime-mode split
```

- `--shared-runtime`：开启共享运行时。
- `--shared-runtime-mode split`：模式，当前仅支持 `split`（可省略，默认即 `split`）。
- 两个 flag 必须一起用：单独给 `--shared-runtime-mode` 会报错。

通常与 `--new-blended` 一起用（业务包作为分包接入原生宿主）：

```bash
taro build --type weapp --new-blended --shared-runtime --shared-runtime-mode split
```

## 三、配置项（`config` 的 `mini` 段）

全部可选。按需配置：

| 字段 | 类型 | 作用 |
|------|------|------|
| `sharedRuntimeAsyncRequest` | `string` | 异步核分包的加载路径。默认 `shared-async-v1/index`；业务包搬进原生宿主后通常需按实际布局覆盖。配置后默认不新增 `shared-async-v1/` 产出；关闭产出时按归属标记清理旧自动产物。**详见下方「配置项详解」。** |
| `sharedRuntimeEmitAsyncProvider` | `boolean` | 是否在当前项目 `dist/` 产出异步核分包 `shared-async-v1/` 并注册到 `dist/app.json`。未配置时跟随 `sharedRuntimeAsyncRequest`（未配 `sharedRuntimeAsyncRequest` 默认 `true`，已配则默认 `false`）。关闭产出时会清理当前项目归属标记匹配的旧自动产物；外部/宿主或旧版无标记产物只告警。 |
| `sharedRuntimeExtraPackages` | `string[]` | 额外纳入共享的包名（随异步核加载）。用于把接入方自己的运行时插件（如私有 API 注入插件的 mini runtime）一起 external 到共享核。适合命令式 API 定义、异步初始化等**不参与首屏时序**的功能。多业务包共享同一份。 |
| `sharedRuntimeSyncExtraPackages` | `string[]` | 与上一个平行，但随**同步核**加载（执行更早）。适合**必须在首屏之前就位**的副作用（如需在页面首屏渲染前注册好的监听器、写全局状态）。代价：每个业务包各打包一份，不共享。 |
| `sharedRuntimeWebpackChain` | `(chain, webpack, data) => void` | 定制两个运行时核（同步核 / 异步核）各自的 webpack 子构建。**详见下方「定制运行时核子构建」。** |

配置示例：

```ts
// config/index.ts
export default {
  mini: {
    sharedRuntimeAsyncRequest: '../shared-async-v1/index',
    sharedRuntimeExtraPackages: ['@your-scope/your-plugin/runtime-mini'],
    sharedRuntimeSyncExtraPackages: ['@your-scope/your-plugin/runtime-mini-sync-critical'],
  },
}
```

> `ExtraPackages` vs `SyncExtraPackages` 怎么选：默认放 `ExtraPackages`（共享、省体积）；只有当某段副作用**必须先于首屏就位**、放异步核会导致首屏拿不到时，才拆一个薄入口放 `SyncExtraPackages`。

### 配置项详解：`sharedRuntimeAsyncRequest`

**作用**：业务包的同步核 `taro-shared-sync.js` 在运行时用 `require.async('<此值>')` 去加载异步核分包 `shared-async-v1`。这个值就是「从同步核所在位置，到异步核分包入口 `shared-async-v1/index` 的相对路径」，会在编译时烧进产物。

**默认值**：`shared-async-v1/index`。它假设同步核与 `shared-async-v1/` 目录**同级**（业务包 `dist/` 直接打开的场景就是如此：`dist/taro-shared-sync.js` 与 `dist/shared-async-v1/` 同级），因此可直接预览、无需配置。

**为什么常需要覆盖**：业务包编译时并不知道自己会被搬到宿主的哪个目录。一旦产物被搬进原生宿主，同步核和异步核在宿主里的**相对层级会变**，默认值就不再指向正确位置，必须按宿主实际布局覆盖。

**怎么算这个路径**（两条约束）：

1. 相对基准是「同步核 `taro-shared-sync.js` 在宿主里的所在目录」，终点是「异步核分包入口 `shared-async-v1/index`」。用 `path.relative(同步核目录, 'shared-async-v1')` + `/index` 即得。
2. `shared-async-v1` 必须先注册为宿主分包（`subPackages[].pages` 注册占位页 `["placeholder"]`，见「四、产物结构与宿主接线」），而 `sharedRuntimeAsyncRequest` 仍指向纯 JS 入口 `.../shared-async-v1/index`（低版本微信如基础库 2.15.0 中，`require.async` 仅支持纯 JS 文件，不能有同名 `.wxml`/`.json`）。

**常见布局对照**：

| 宿主布局 | 同步核位置 | 异步核分包位置 | `sharedRuntimeAsyncRequest` |
|----------|-----------|---------------|------------------------------|
| 业务包 `dist/` 直接预览（不搬宿主） | `dist/taro-shared-sync.js` | `dist/shared-async-v1/` | `shared-async-v1/index`（默认，不用配） |
| 业务分包与异步核平级同在宿主 `pages/` 下 | `pages/<业务分包>/taro-shared-sync.js` | `pages/shared-async-v1/` | `../shared-async-v1/index` |
| 同步核在宿主 `components/` 下、异步核在 `pages/` 下（native-components 场景） | `components/<xxx>/taro-shared-sync.js` | `pages/shared-async-v1/` | `../../pages/shared-async-v1/index` |

**配错的症状**：路径不对时，同步核 `require.async` 找不到异步核分包，运行时核加载失败，页面白屏或运行时报错（如找不到 `@tarojs/runtime`）。改对相对路径 + 确认宿主 `app.json` 已注册 `shared-async-v1` 分包即可。

### 配置项详解：`sharedRuntimeEmitAsyncProvider`

**默认行为**（未显式配置时）：

- **未配置 `sharedRuntimeAsyncRequest`**：默认 `true`——在 `dist/` 产出 `shared-async-v1/` 并自动注册到 `dist/app.json`，使 `dist/` 可直接用开发者工具打开预览。
- **已配置 `sharedRuntimeAsyncRequest`**：默认 `false`——视为业务消费包，不新增 `dist/shared-async-v1/` 或 `dist/app.json` 自动注册；若当前项目存在归属标记，会清理本项目此前生成的旧 provider 与自动注册，避免残留覆盖宿主统一维护的共享异步核。外部/宿主复制的 provider、旧版无标记产物不会被自动删除，只输出 clean build 告警。

**何时显式配置**：

- 宿主侧或独立提供方项目同时配置了 `sharedRuntimeAsyncRequest` 且仍需要本次构建产出 `dist/shared-async-v1/`（如搬运脚本要从 `dist/` 拷贝异步核）：设 `sharedRuntimeEmitAsyncProvider: true`。
- 未配置 `sharedRuntimeAsyncRequest` 但仍不希望产出 `dist/shared-async-v1/`：设 `sharedRuntimeEmitAsyncProvider: false`。

**归属标记与残留清理**：产出异步核时，框架会在 `dist/` 写入 `.taro-shared-runtime-owner.json` 并在 `shared-async-v1/runtime-manifest.json` 记录当前项目的 `ownerId`。后续关闭异步核产出时：

- 目录存在：owner marker 与 manifest `ownerId` 均匹配当前项目时，删除旧 `shared-async-v1/` 并清理旧自动注册；
- 目录已缺失：owner marker 匹配当前项目时，仍清理 `dist/app.json` 中的旧自动声明与 `preloadRule`；
- 无当前项目归属标记：外部/宿主复制的异步核或旧版本无标记产物不会被自动删除，框架只输出告警并提示执行 clean build。

### 配置项详解：`sharedRuntimeWebpackChain`（定制运行时核子构建）

**背景**：两个运行时核（同步核 `taro-shared-sync.js` / 异步核 `shared-async-v1/async-provider.js`）是**两份独立的 webpack 子构建**，与主构建互不共享配置——项目根 `config` 里配的 `webpackChain`、`modifyWebpackChain` 只作用于主构建，**改不到这两核**。

**默认行为**（无需配置即已生效）：

- **ES5 转译**：两核内置 babel-loader，把打进产物的 `@tarojs/*`、react 全家桶、`sharedRuntime(Sync)ExtraPackages`、平台插件 runtime 与运行时模板全部降为 ES5。转译配置**复用业务项目根的 `babel.config.js`**（即 babel-preset-taro，与主构建给业务代码用的同一套 targets，默认 ios 9 / android 5），保证两核与业务包语法基线一致——宿主开发者工具常配 `"es6": false`，ES6+ 产物在低版本基础库真机会语法报错。
- `regenerator-runtime` alias 钉死到 Taro runner 自带的那份（与主构建同源），不随业务项目依赖布局漂移。

**什么时候需要配**：`sharedRuntime(Sync)ExtraPackages` 引入的私有 runtime 需要 loader / resolve 级定制时——例如它含 TypeScript 或私有语法需要额外 loader、需要特殊 alias、需要在核内追加 plugin。

**签名**（同步核、异步核**各调用一次**，用 `data.name` 区分当前是哪个核）：

```ts
// config/index.ts
export default {
  mini: {
    sharedRuntimeExtraPackages: ['@your-scope/your-plugin/runtime-mini'],
    sharedRuntimeWebpackChain (chain, webpack, data) {
      // data.name === 'taro-shared-sync'（同步核）或 'async-provider'（异步核）
      if (data.name === 'async-provider') {
        chain.resolve.alias.set('@your-scope/your-plugin', '/abs/path/to/your-plugin')
      }
    },
  },
}
```

`data` 的完整字段见类型定义 `ISharedRuntimeChainData`（`@tarojs/taro` 类型包）。chain 是标准 [webpack-chain](https://github.com/neutrinojs/webpack-chain) `Config` 实例，与主构建 `webpackChain` 收到的同构，用法一致。钩子在两核内置配置（含 externals）装配完之后调用，最后写的赢——你在钩子里对 externals / loader / plugin 的覆盖与追加都会生效。

**注意**：不要移除内置的 `script` 规则（babel-loader）——它承担两核的 ES5 转译；微调（追加 loader、改 resolve）叠加即可。


## 四、产物结构与宿主接线

构建产物（`dist/`）：

- `app.js`：头部会自动 `require('./taro-shared-sync')`。
- `taro-shared-sync.js`：同步核，随业务包。
- `shared-async-v1/`：异步核分包，含 `async-provider.js`、纯 JS 入口 `index.js`、独立占位页 `placeholder.js/wxml/json` 及 `runtime-manifest.json`（仅在 `sharedRuntimeEmitAsyncProvider` 生效为 `true` 时产出）。
- `.taro-shared-runtime-owner.json`：框架生成的异步核归属标记，记录当前项目 owner 信息；仅在产出异步核时写入，请勿手动编辑或作为业务配置使用。
- `app.json`：产出异步核时会自动注册 `shared-async-v1` 分包（`pages: ["placeholder"]`）与 `preloadRule`，因此未配置 `sharedRuntimeAsyncRequest` 时 **`dist/` 本身即可直接用开发者工具打开预览**；配置 `sharedRuntimeAsyncRequest` 后默认不新增自动注册，但关闭产出且当前项目归属标记匹配时会清理此前的旧自动注册。

**接入原生宿主时**（blended 场景），需要把产物搬进宿主并在宿主 `app.json` 里注册：

1. 业务包产物（含 `taro-shared-sync.js`）搬进宿主一个业务分包目录（如 `pages/xxx/`）。
2. `shared-async-v1/` 搬进宿主，作为一个独立分包（与业务分包平级，如宿主 `pages/shared-async-v1/`）。
3. 宿主 `app.json` 的 `subPackages` 里注册这两个分包，其中 `shared-async-v1` 的 `pages` 须配为 `["placeholder"]`；`preloadRule` 里对业务页预下载 `shared-async-v1`，缩小首屏异步窗口。
4. 按业务分包与异步核在宿主里的实际层级，配好 `sharedRuntimeAsyncRequest`（仍指向 `.../shared-async-v1/index`，见上表）。

多个业务包接入同一宿主时，`shared-async-v1` 只需搬一份、共用。**要求所有业务包与该异步核用同一 Taro 版本编译**。运行时只校验协议版本；manifest 中包版本的来源与人工核对方式见[版本一致性](./shared-runtime-scope.md#版本一致性)。

完整可运行示例见 `examples/shared-runtime`。

## 五、限制与报错（fail-fast）

以下组合构建时会**直接报错退出**，请避免：

| 组合 | 报错信息（节选） |
|------|------|
| `--shared-runtime-mode` 未配 `--shared-runtime` | `--shared-runtime-mode 必须与 --shared-runtime 一起使用。` |
| `--shared-runtime-mode` 非 `split` | `--shared-runtime-mode 仅支持 "split"，收到 "xxx"。` |
| 小程序插件（`--plugin`）模式 | `小程序插件（--plugin）模式不适用共享运行时（split 模式）…` |
| 非小程序端（h5 / rn / harmony） | `--shared-runtime 当前仅支持小程序端…` |
| 非 webpack5 编译器（如 Vite） | `--shared-runtime 当前仅支持 compiler: 'webpack5'…` |
| 业务配置占用 `shared-async-v1` 保留目录 | 报出冲突 root 或页面路径，在分包编译前拒绝构建 |
| 非 React 框架（vue3 / solid） | `--shared-runtime 当前仅支持 framework: 'react'…` |

另：共享 native-component **不能放进宿主的 independent（独立）分包**（独立分包运行时隔离，拉不到异步核），构建期无法拦截，需接入方自行保证。

## 六、注意事项：不要在模块顶层同步调用命令式 API

**这是接入共享运行时后最需要注意的一点。**

命令式 API（如 `Taro.getSystemInfoSync()`、`Taro.showToast()`、`Taro.getStorageSync()` 等）在运行时核加载完成前不可用。**在模块顶层（import 时即执行）同步调用它们，会拿到空操作、静默失效**——例如某个开关判断为 `false`、某个值取到 `undefined`，导致功能异常且不报错。

构建时会有编译期告警提示这类调用：

```
[taro-shared][shared-runtime] 检测到【模块顶层】同步调用 Taro 命令式 API，
运行时核加载完成前调用会告警/静默失效。请挪到组件函数体内 / useReady / useEffect / 事件回调：
  src/xxx.ts:12  Taro.getSystemInfoSync  →  Taro.getSystemInfoSync()
```

**如何适配**：把命令式 API 调用从模块顶层挪到「运行时已就位」的时机：

- 组件函数体内、`useReady` / `useEffect` / `useLoad` 等 hooks 里；
- 事件回调、请求发起时等运行时调用点；
- 注意同步 API（如 `Taro.getSystemInfoSync`）和异步 API（如 `Taro.getSystemInfo`、`Taro.request`）都打包在异步核内，在运行时就绪前调用均不会生效（Promise 链式调用如 `.then()` 甚至会因占位值为空操作而报错），因此两者都必须等待运行时就绪后再调用。

**典型错误示例**：

```ts
// ❌ 模块顶层同步调用——运行时未就位，拿到空值
const systemInfo = Taro.getSystemInfoSync()
export const isSmallScreen = systemInfo.screenWidth < 375

// ✅ 改为读取时才求值（此时运行时已就位）
export function getIsSmallScreen() {
  return Taro.getSystemInfoSync().screenWidth < 375
}
```

> 告警只是「粗筛」提示，不阻断构建；但请认真对待——顶层同步调用在共享运行时下大概率行为不符预期。若某模块级常量依赖命令式 API，改成惰性求值（首次读取时才算）。

## 七、仓库内回归测试

本节面向修改 `@tarojs/webpack5-runner` 的仓库开发者，不是业务项目的接入步骤。

测试前先按根目录 [CONTRIBUTING.md](../../../CONTRIBUTING.md#1-环境准备) 完成依赖安装与 workspace 包编译。仅安装依赖不够：测试虽然会加载部分 `src` 文件，但 `@tarojs/runner-utils` 的包导出仍指向 `dist`，`@tarojs/helper` 的入口也依赖其构建产物。相关 workspace 依赖必须已编译，修改依赖源码后还需更新对应产物。

`test` 脚本只执行 `vitest run`，不会自动编译依赖，也没有将这些包统一 alias 到源码。缺少 `dist` 时，模块解析可能在断言执行前失败，不能把这种失败当作功能回归；已有 `dist` 时测试通过，也不能证明未构建 checkout 可以直接运行测试。

从仓库根目录运行扫描器与 manifest 回归测试：

```bash
pnpm --filter @tarojs/webpack5-runner exec vitest run \
  tests/scan-imperative-api.spec.ts tests/runtime-manifest.spec.ts \
  --maxWorkers=1 --minWorkers=1
```

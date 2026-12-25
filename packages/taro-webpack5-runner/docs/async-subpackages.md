# Taro 微信小程序顶层异步分包 (asyncSubPackages) 用户指南

`asyncSubPackages` 是 Taro 提供的一项面向微信小程序的源码级异步分包路由与优化能力。它允许开发者在 `app.config.ts` 中通过直观的规则配置，将特定的重型业务组件、第三方复杂库或独立功能模块在构建期自动打包到指定的独立异步分包中，并在运行时利用微信小程序的 `require.async` 机制按需加载。

---

## 目录
- [一、背景与核心痛点](#一背景与核心痛点)
- [二、运作原理](#二运作原理)
- [三、使用前置条件](#三使用前置条件)
- [四、配置参考](#四配置参考)
  - [4.1 类型定义](#41-类型定义)
  - [4.2 规则配置项详解](#42-规则配置项详解)
  - [4.3 典型场景示例](#43-典型场景示例)
- [五、业务代码编写规范](#五业务代码编写规范)
- [六、示例工程与体验](#六示例工程与体验)
- [七、常见问题与排错 (FAQ)](#七常见问题与排错-faq)

---

## 一、背景与核心痛点

在微信小程序开发中，包体积大小受到微信官方平台的严格限制（单个主包不超过 2MB，单个普通分包不超过 2MB，整包总体积通常上限 20MB）。随着业务复杂度提升，经常面临以下痛点：

1. **重组件挂载导致分包超限**：
   页面内部某些极低频触发的重度功能（如数据大屏、富文本编辑器、三维模型渲染、复杂图表），一旦被某个分包页面静态或动态引用，默认会被打包进该分包的主 chunk 中，极易导致分包直接突破 2MB 限制。
2. **多页面共用重组件导致主包膨胀**：
   如果多个普通分包共同引用一个大型基础组件，常规构建工具往往会将其提升到主包公共 chunk（如 `common.js`），间接挤占极其宝贵的主包体积。
3. **传统异步分包侵入性高**：
   传统方式需要为每个异步组件手工单独建页面或维护复杂的微信独立分包配置，开发体验与代码维护成本极高。

通过顶层配置 `asyncSubPackages`，业务方无需重构页面结构，仅需像配置 Webpack 规则一样指定源码匹配条件与目标异步分包目录，构建工具会自动完成**代码拆分、私有依赖收敛、样式回填与分包注册**全流程。

---

## 二、运作原理

顶层异步分包在编译阶段全自动执行以下流程：

```text
源码模块 (Source Modules)
   │
   ├─ 命中 asyncSubPackages[i].test 规则
   │       ↓
   │  沿 Module Graph 追踪私有依赖 (helpers / 本地依赖 / 私有样式)
   │       ↓
   │  SplitChunks 生成独立异步分包 JS Chunk
   │       ↓
   │  提取组件样式，构建期自动回填至对应消费页样式文件 (保留相对引用)
   │       ↓
   │  生成微信占位三件套 (index.js / index.json / index.wxml) 并注册至 app.json
   │       ↓
运行时消费端通过 require.async (动态 import) 按需加载该异步分包
```

1. **模块路径匹配（支持 `src` 与 `node_modules`）**：
   规则的 `test`、`include`、`exclude` 类比 Webpack 规则，支持匹配项目源码（`src/...`，同时向后兼容不带 `src/` 前缀的相对路径）以及三方/跨团队 npm 包（`node_modules/<pkg>/...`，自动归一化 pnpm 嵌套路径与 monorepo workspace 软链）。
2. **私有依赖与样式自动跟随**：
   命中的重型组件所私有引用的辅助函数文件（如 `helper.js`）、内部子组件和本地图片资源，会自动跟随该组件一并收敛归属到目标异步分包，不会发生文件碎裂或遗漏；若某个三方库同时被同步链与异步链引用，则自动沉淀到同步包（`vendors`）只打一份，不会报错也不会重复打包。
   组件引用的样式（SCSS/CSS）会被抽取并在构建期搬迁并合并到所有实际调用该组件的消费页面或组件（支持 `appConfig.components` 入口）样式产物中，且相对路径引用（如 `@import` 或 `url()`）会被自动 rebase 重写。
3. **微信协议与占位入口集成**：
   Taro 编译器会自动在每个生成或使用的异步分包根目录下生成符合微信规范的占位入口（`<asyncRoot>/index.{js,json,wxml}`），并自动将其注入到微信小程序的 `app.json` 的 `subPackages` 字段中。在开发过程中业务开发者**无需**手动在 `app.json` 中定义这些异步子包。注意：该占位入口仅用于满足微信 `require.async` 分包加载协议，**不可作为业务页面直接导航（如 `navigateTo`）**。
4. **多候选 Root 自动预算装箱 (`maxSize`)**：
   当一个或多个规则的产物可能很大、超出单个分包 2MB 上限时，可以配置一组候选目录池（`root: ['pages/async-1', 'pages/async-2']`）并指定单包上限 `maxSize`。编译器会基于确定性贪心算法进行跨规则装箱拆分，优先填满前序目录，超出时平滑溢出到后续候选目录。

---

## 三、使用前置条件

- **平台要求**：微信小程序（`weapp`）。
- **编译参数**：需启用新版混合开发构建模式（添加 `--new-blended` 参数），支持以下两种构建命令：
  - **常规混合模式**：`taro build --type weapp --new-blended`（支持同时包含 `pages`、`subPackages` 和 `components`）。
  - **纯原生组件模式**：`taro build native-components --type weapp --new-blended`（仅构建 `app.config.ts` 中的 `components`，产物不生成 `app.js` 与 `app.json`，适合纯组件交付场景）。
- **跨平台兼容行为**：
  若在其他平台（如 H5、支付宝小程序、京东小程序等）或非 `--new-blended` 构建中，Taro 会在读取配置阶段安全忽略该字段，并在终端输出友好提示，不会影响其他平台的正常打包。
- **与 `mainPackageRoot` 的关系**：
  `mainPackageRoot` 已废弃、不鼓励继续使用；它与顶层 `asyncSubPackages` 不兼容，混用时构建会直接报错。请移除 `mainPackageRoot`，统一使用顶层 `asyncSubPackages`。

---

## 四、配置参考

### 4.1 类型定义

`asyncSubPackages` 规则类型如下：

```typescript
type AsyncResourceCondition =
  | string
  | RegExp
  | ((resource: string) => boolean)
  | Array<string | RegExp | ((resource: string) => boolean)>

interface AsyncSubPackageRule {
  test?: AsyncResourceCondition
  include?: AsyncResourceCondition
  exclude?: AsyncResourceCondition
  root: string | string[]
  priority?: number
  minChunks?: number
  minSize?: number
  maxSize?: number
}
```

在 `src/app.config.ts` 中配置顶层属性 `asyncSubPackages`：

```typescript
export default defineAppConfig({
  pages: [
    'pages/index/index'
  ],
  // 顶层异步分包路由规则列表
  asyncSubPackages: [
    {
      test: 'components/heavy-chart/index',
      include: /^components\//,
      exclude: /__tests__/,
      root: ['pages/heavy-async-a', 'pages/heavy-async-b'],
      priority: 10,
      maxSize: 200 * 1024,
    }
  ],
  // 建议配合微信组件按需注入开启
  lazyCodeLoading: 'requiredComponents'
})
```

### 4.2 规则配置项详解

| 属性名 | 类型 | 必填 | 默认值 | 说明 |
| :--- | :--- | :---: | :---: | :--- |
| `test` | `AsyncResourceCondition` | 条件必填 | - | 匹配模块逻辑路径（统一 `/` 正斜杠，无前导 `/`）。支持匹配 `src/...`（向后兼容不带 `src/` 的存量写法）与 `node_modules/<pkg>/...`。字符串匹配完整路径或去掉脚本扩展名后的完整路径。对源码，函数接收相对源码目录的路径，如 `components/Panel.js`。正则优先匹配该相对路径，仅以 `^src\/` 开头的正则（默认源码目录）还会尝试带目录前缀的路径。跨目录可写成数组，如 `[/^src\/components\//, /^node_modules\/pkg\//]`。常规规则必填；配置了 `minChunks` 的共享/兜底规则可省略（默认匹配所有符合阈值的纯异步模块）。 |
| `include` | `AsyncResourceCondition` | 否 | - | 白名单范围收窄条件。 |
| `exclude` | `AsyncResourceCondition` | 否 | - | 黑名单排除条件。 |
| `root` | `string \| string[]` | 是 | - | 产物输出的目标分包路径（相对于 `outputRoot`）。支持任意多级前导 `../` 指向 `outputRoot` 外部的并列或跨层级异步分包（如 `'../cart-async'`、`'../../subpackages/cart-async'`），便于宿主小程序零主包侵入集成。传入数组表示候选分包池（必须配合 `maxSize` 使用）。 |
| `priority` | `number` | 否 | `0` | 规则优先级。严格遵循分层顺序：**常规规则（未配 `minChunks`）> 共享规则（`minChunks >= 2`）> 兜底规则（`minChunks: 1`）**；同层级多条规则同时命中时，数值较高者胜出。 |
| `minChunks` | `number` | 否 | - | 共享/兜底异步分包规则阈值（整数，须 `>= 1`）。`>= 2` 时，对被 `>= minChunks` 个**不同常规异步分包**（或不同消费分包根，支持两者混用）共同引用的纯异步模块（JS / CSS / JSON，`src/` 与 `node_modules/` 均可）抽离一份到目标 `root`。设为 `1` 时作为最低优先级兜底规则，仅承接未命中任何常规规则与 `minChunks >= 2` 规则的纯异步 chunk（`exclude` 对 chunk 内全部模块生效，`test`/`include` 匹配 chunk 根模块后私有样式与 helper 自动跟随）。同步与异步双侧共用的模块仍留在同步包。 |
| `minSize` | `number` | 否 | `0` | 共享/兜底异步分包规则的最小拆分体积阈值（**必须配合 `minChunks` 使用**，单位：**字节 Bytes**，须 `>= 0` 且不大于 `maxSize`）。按异步分包内实际留存的 JS/JSON 模块体积估算校验（样式会搬迁回消费页，纯样式共享 chunk 不会生成空异步分包）；小于该阈值时不会拆入该规则对应的异步分包。 |
| `maxSize` | `number` | 否 | - | 目标分包的容量上限预算（单位：**字节 Bytes**）。当 `root` 为数组时**必填**。此预算按模块未压缩代码体积估算，并在构建最终产物时复核。 |

> [!NOTE]
> - `root` 路径为业务自定义的存放分包路径（如 `pages/heavy-async`），但不可使用 Taro 框架底层保留字 `shared-async-v1`。
> - **直接打开 `dist` 独立运行（不接入宿主原生小程序）**：使用 `taro build --type weapp --new-blended`，`outputRoot` 保持默认（如 `'dist'`），`root` 不要带前导 `../`（例如 `'pages/cart-async'`）。构建会把异步分包与占位入口直接生成在 `dist/` 内并自动注册到 `dist/app.json`，开发者工具直接打开 `dist` 即可运行。
> - **接入宿主原生小程序（零主包侵入）**：`root` 带前导 `../` 时，构建不会将该外部异步分包写入 `dist/app.json`，需由宿主小程序的 `app.json` 分别注册同步分包与异步分包（详见下方场景 4）。

### 4.3 典型场景示例

#### 场景 1：提取单个重型组件（精确文件匹配）
业务中有一个复杂的图表或渲染大组件 `src/components/heavy-content/index.jsx`：

```typescript
export default defineAppConfig({
  asyncSubPackages: [
    {
      // 匹配 components/heavy-content/index (可省略脚本扩展名)
      test: 'components/heavy-content/index',
      root: 'pages/heavy-async',
      priority: 10,
    }
  ]
})
```
*构建效果*：`heavy-content` 及其私有引入的 `helper.js`、样式文件将统一打包进 `dist/pages/heavy-async/` 目录，并在消费页面中按需加载。

#### 场景 2：按业务目录整体隔离异步分包（正则匹配）
将整套报表相关组件自动拆分为一个异步分包：

```typescript
export default defineAppConfig({
  asyncSubPackages: [
    {
      test: /^components\/reports\//,
      root: 'pages/reports-async'
    }
  ]
})
```

#### 场景 3：多目录聚合与多候选分包动态预算装箱 (`maxSize`)
将图表库与富文本编辑器组合归集，若总代码量超出单个分包 1.5MB 限制，自动溢出到第二个分包：

```typescript
export default defineAppConfig({
  asyncSubPackages: [
    {
      // 条件数组实现多目录并集
      test: [/^components\/charts\//, /^components\/editor\//],
      root: ['pages/visualization-async-1', 'pages/visualization-async-2'],
      maxSize: 1_500_000 // 1.5MB 预算装箱
    }
  ]
})
```

#### 场景 4：宿主零主包侵入的并列分包 + 组件入口 + `node_modules` 跨团队组件包
当宿主小程序不允许将 `runtime.js` / `app.js` / `base.wxml` 放入主包时，可将 `outputRoot` 设为 `'dist/cart'`，异步分包 `root` 设为 `'../cart-async'`，并在 `app.config.ts` 中使用 `components` 输出主组件：

```typescript
export default defineAppConfig({
  pages: [],
  components: ['pages/cart/index'],
  asyncSubPackages: [
    {
      test: [
        /^src\/components\/popups\//,
        /^node_modules\/@example\/cart-popup\//,
      ],
      root: '../cart-async',
    }
  ]
})
```
*构建效果*：产物直接输出为两个并列分包目录 `dist/cart/` 与 `dist/cart-async/`，`runtime.js` 自动生成 `require.async('../cart-async/...')`，且异步分包样式自动回填到购物车组件的 `.wxss` 中。
- 若该项目仅作为纯组件交付、不希望分包产物包含 `app.js` 和 `app.json`，可直接使用 `taro build native-components --type weapp --new-blended` 构建。
- 宿主其他原生页面复用该组件时，在页面 `.json` 中通过 `usingComponents`（跨分包时补 `componentPlaceholder`）声明，并在 WXML 中通过 `props="{{cartProps}}"` 传递属性。
- **宿主同步/异步分包不在同级或深度不同时**：不要求同级，只要让编译期目录结构与宿主保持一致即可。通用配法为 `outputRoot: 'dist/<宿主同步分包root>'`，`asyncSubPackages[].root` 填 `path.posix.relative('<宿主同步分包root>', '<宿主异步分包root>')`（例如同步在 `pages/cart`、异步在 `subpackages/order/cart-async` 时，配 `outputRoot: 'dist/pages/cart'` 与 `root: '../../subpackages/order/cart-async'`）。注意 `outputRoot` 在 `dist/` 下的层级需不小于 `root` 中前导 `../` 的级数，避免产物写出 `dist/` 之外。
- **跨独立构建的目标目录归属**：单次编译内的冲突校验无法感知其他独立构建；多个业务工程共用同一发布树时，构建/发布层须汇总所有工程的同步与异步目标目录，拒绝相同或互相嵌套的目录（不要只校验异步目标是否各有唯一产出方），避免某个工程替换整个目标目录时误删另一工程的产物或覆盖固定的 `index.js` 入口。
- **通过自定义 `mv` 插件将 `dist/` 产物同步到宿主小程序时**：不要用旧的嵌套配置（`outputRoot: 'dist'` + `root: 'pages/cart-async'`）构建后再由脚本把异步目录硬拆到并列路径（会导致 `runtime.js` 中的 `require.async` 相对路径错位）。应按上述方式让同步/异步分包在 `dist/` 内先产出对应层级，`mv` 插件在 `onBuildFinish` 中分别原样拷贝同步目录（`ctx.paths.outputPath`）与异步目录（`path.resolve(ctx.paths.outputPath, asyncRoot)`）到宿主对应分包目录即可（完整示例见 `examples/async-subpackage-sibling/taro-project/plugin-mv/index.js`）。

#### 场景 5：多异步分包共享模块自动抽离 (`minChunks` / `minSize`)
当多个异步分包（如 `async1`、`async2`）共同引用未知的公共源码组件或三方库，且不希望重复打包或逐个枚举 `test` 时，可追加一条带 `minChunks: 2` 的共享规则：

```typescript
export default defineAppConfig({
  asyncSubPackages: [
    { test: /^src\/pages\/page1\//, root: 'async1' },
    { test: /^src\/pages\/page2\//, root: 'async2' },
    // 所有被 >= 2 个异步分包共同引用的纯异步模块（src 与 node_modules），统一抽离一份到 async-shared
    { minChunks: 2, root: 'async-shared' },
  ]
})
```

如需进一步区分三方库与业务公共模块、跳过极小文件，或给所有未命中常规规则的动态 `import()` 提供统一兜底分包，也可组合 `test`、`priority`、`minSize`、`maxSize` 与 `minChunks: 1`：

```typescript
asyncSubPackages: [
  { test: /^src\/pages\/page1\/async\//, root: 'async1' },
  { test: /^src\/pages\/page2\/async\//, root: 'async2' },
  { test: /^node_modules\//, minChunks: 2, root: 'async-vendors', priority: 10 },
  { minChunks: 2, minSize: 10 * 1024, root: ['async-common-1', 'async-common-2'], maxSize: 1_500_000, priority: 0 },
  // 可选：兜底所有未命中常规规则与 minChunks >= 2 的纯异步 chunk，防止漏回主包
  { minChunks: 1, root: 'async-fallback' },
]
```

> [!NOTE]
> 若常规规则的 `test`（如 `/^src\/pages\/page1\//`）覆盖了页面入口文件本身，该页面内直接 `import()` 的未知模块会沿依赖跟随规则进入 `async1`，而不会落入 `minChunks: 1`；若希望仅页面内的 `async/` 子目录进 `async1`、其余页面直连的未知组件交由 `minChunks: 1` 兜底，请将常规规则 `test` 收窄为 `/^src\/pages\/page1\/async\//`。

*构建效果*：
- 仅被 `async1` 和 `async2` 共同引用的纯异步 `src/`、`node_modules/`、JSON 及对应样式，只打一份进入 `async-shared`（样式自动回填到所有消费页）；若配置了多候选 `root` + `maxSize`，超限共享池会自动切分并装箱。
- 当页面直接 `import()` 未命中常规规则的组件时：`minChunks >= 2` 按消费方归属分包根数量统计（跨分包复用自动进 `async-shared`，同分包内多页复用不误拆）；未命中时可由 `minChunks: 1` 统一兜底到 `async-fallback`。
- 同时被同步页引用的公共模块仍留在同步 `common.js` / `vendors.js`，不会被 `minChunks` 抢走；仅在单个异步分包内部复用的模块仍留在原分包。
- 若未配置 `minChunks` 共享规则，跨异步分包重复打包的 `node_modules` 会在构建期输出冗余体积 Warning，跨异步分包共享的 `src/` 模块仍会报错并提示补充 `{ minChunks: 2, root: 'async-shared' }`。

---

## 五、业务代码编写规范

### 1. 动态按需加载规范
在业务页面或组件中使用标准的 ES 动态 `import()` 或 `React.lazy`：

```tsx
import React, { Suspense, useState } from 'react'
import { View, Button } from '@tarojs/components'

// 使用 React.lazy 动态加载异步分包组件
const HeavyContent = React.lazy(() => import('../../components/heavy-content'))

export default function OrderPage () {
  const [showHeavy, setShowHeavy] = useState(false)

  return (
    <View className="order-page">
      <Button onClick={() => setShowHeavy(true)}>加载重型功能</Button>
      {showHeavy && (
        <Suspense fallback={<View>加载中...</View>}>
          <HeavyContent />
        </Suspense>
      )}
    </View>
  )
}
```

### 2. 依赖隔离守卫原则
在业务代码中，**避免在一个动态 import() 的同一个入口容器文件中同时引入未受管模块与已受管模块**。
例如，不要编写如下混杂容器：
```javascript
// ❌ 反模式：container.js
import './heavy-content' // 命中了 asyncSubPackages 规则
import './light-content' // 未命中任何规则的项目源码组件
```
*原因*：Webpack 会默认将同一个动态加载入口内的所有静态依赖打包在同一个 chunk 内。当编译器检测到一个 chunk 混杂了“需移入异步分包的受管代码”与“未声明的源码模块”时，为了防止轻量模块被错误连带搬迁，编译器会**主动报错阻断**：
> `[taro asyncSubPackage] 异步 chunk 同时包含已归属与未归属的源码模块，无法安全拆分...`

*正例*：请分别对独立功能模块进行独立的 `import()` 调用。

---

## 六、示例工程与体验

Taro 仓库内附带了两个开箱即用的完整示例工程：
* **常规异步分包示例**：[`examples/subpackage-indie-async`](../../../examples/subpackage-indie-async)
* **并列分包 + 组件入口多页复用 + `node_modules` 规则示例**：[`examples/async-subpackage-sibling`](../../../examples/async-subpackage-sibling)

### 运行体验步骤：
1. **安装依赖并编译 Taro Runner**：
   ```bash
   pnpm install
   pnpm --filter @tarojs/runner-utils build
   pnpm --filter @tarojs/webpack5-runner build
   ```
2. **构建示例小程序**：
   ```bash
   pnpm --filter subpackage-indie-async-example run build
   # 体验并列分包 + 组件入口 + node_modules 规则示例（--new-blended）：
   pnpm --filter async-subpackage-sibling-example run build
   # 或以纯原生组件模式构建（native-components + --new-blended，不产出 app.js / app.json）：
   pnpm --filter async-subpackage-sibling-example run build:native
   ```
3. **在微信开发者工具中预览**：
   使用微信开发者工具分别导入 `examples/subpackage-indie-async/miniapp` 或 `examples/async-subpackage-sibling/miniapp` 目录，在模拟器中进入页面点击体验动态加载，可以在调试器 Network / Console 面板中观察到对应的异步子包通过 `require.async` 顺畅拉取与渲染。

---

## 七、常见问题与排错 (FAQ)

### Q1: 报错 `[taro asyncSubPackage] 不允许同时使用旧的 subPackageIndie 异步配置与顶层 asyncSubPackages`
- **原因**：项目同时配置了老旧的 `subPackageIndie[].subPackageRoots[].asyncSubPackage` 与新的顶层 `asyncSubPackages`。
- **解决方法**：两者互斥，请统一迁移至顶层 `asyncSubPackages` 配置。

### Q2: 报错 `[taro asyncSubPackage] 异步 chunk 同时包含已归属与未归属的源码模块，无法安全拆分`
- **原因**：如[业务代码编写规范](#2-依赖隔离守卫原则)所述，某次动态 `import` 的依赖链中同时混杂了命中规则的模块和无规则的未受管项目代码。
- **解决方法**：为相关未受管代码补充 `test` 匹配规则，或拆开两者的动态引入边界。

### Q3: 为什么构建警告 `async root "xxx" 最终产物超出预算`？
- **原因**：编译期的装箱算法是基于模块未压缩体积进行的估算，当最终编译、摇树（Tree-shaking）及代码生成后的最终 JS 产物体积依然大于 `maxSize` 时，编译器会给出 Warning。
- **解决方法**：检查该分包是否引入了额外的公共库，或在配置中适当调整 `maxSize` 数值或增加备选 `root` 候选目录。

### Q4: 样式文件被搬迁后，图片或相对路径样式会 404 吗？
- **解答**：不会。Taro 异步分包插件在搬迁样式到消费页面时，会自动比对源文件目录与消费页面目录。当跨目录搬迁时，内部的 `@import "./xxx.wxss"` 和 `url("./xxx.png")` 相对引用均会被自动重写计算（Rebase），确保加载正常。

### Q5: 可以直接用 `navigateTo` 跳转到异步分包生成的 `<asyncRoot>/index` 页面吗？
- **解答**：不可以。`<asyncRoot>/index.{js,json,wxml}` 只是为了让微信小程序将目录识别为可 `require.async` 加载的合法分包而生成的技术占位入口，并非可渲染的业务页面；直接导航会白屏并触发微信运行时异常，请仅在业务页面中通过动态 `import()` 按需加载对应模块，并在自动化路由巡检中排除异步分包占位路径。

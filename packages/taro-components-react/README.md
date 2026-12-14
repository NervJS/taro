# @tarojs/components-react

Taro 组件库（React 版本）。

`@tarojs/components` 使用了基于 `Web Components` 的 **Stencil** 框架进行开发，于部分手机会出现兼容性问题：

* 多行文字截断失效
* 部分安卓机（OV居多），样式 `visibility` 切换失败导致页面白屏

因此开发者可以使用此包对 **React** 框架的 H5 组件库进行替代，来提高兼容性。

## 使用方法

### Taro 项目

本特性还没发布，需要 link 到本地使用。

#### 1. 下载 Taro 仓库，切换分支

```shell
git clone https://github.com/NervJS/taro.git
cd taro
git checkout components-compat
```

#### 2. 安装、编译

```shell
yarn
yarn run bootstrap
yarn run build
```

#### 3. 把相关依赖 link 到全局

```shell
cd packages/taro-webpack-runner
npm link
cd ../packages/taro-loader
npm link
cd ../packages/taro-components-react
npm link
```

### 项目

#### 1. 设置项目配置 `h5.useHtmlComponents`

```js
// config/index.js
module.exports = {
  h5: {
    useHtmlComponents: true
  }
}
```

#### 2. 把相关依赖 link 到本地

```shell
npm link @tarojs/webpack-runner
npm link @tarojs/taro-loader
npm link @tarojs/components-react
```

#### 3. 开始编译

```shell
taro build --type h5 --watch
```

## 改造方法

目前只适配了 `View`、`Text`、`Swiper` 组件，开发者可以根据使用到的组件按以下改造方法进行适配：

### 拷贝 Taro v2 的对应组件，进行修改

从[这里](https://github.com/NervJS/taro/tree/2.x/packages/taro-components/src/components)拷贝 Taro2 的对应组件到 `taro/packages/taro-components-react/src/components` 目录下。

组件需要修改的地方有：

1. 把 `Nerv` 相关的引用修改为 `react`
2. 文件改为 `.tsx`，增加 Typings（可选）

### 修改引用入口、rollup 配置

在入口文件增加组件的导出：

```js
// taro-components/react/index
export { xxxx } from './dist/xxx'
```

修改 rollup 配置，添加 input：

```js
// taro-components/rollup.config.js
export default {
  input: {
    'xxx/index': 'src/components/xxx/index.[jsx|tsx]'
  }
}
```

### 编译组件库

```shell
cd taro/packages/taro-components-react
npm run dev
# 完成后重新刷新浏览器即可
```

## 独立样式产物使用说明

从当前版本起，组件库支持在主包打包的同时，自动生成**每个组件独立的样式产物**，并采用新的产物结构：

### 如何引入组件样式

- **JS/TS 方式**
  ```js
  import '@tarojs/components-react/dist/components/picker/react-style/style.css';
  import '@tarojs/components-react/dist/components/button/react-style/style.css';
  // 其它组件同理
  ```
- **CSS/SCSS 方式**
  ```css
  @import '~@tarojs/components-react/dist/components/picker/react-style/style.css';
  @import '~@tarojs/components-react/dist/components/button/react-style/style.css';
  /* 其它组件同理 */
  ```

### 产物位置

- 所有独立样式产物均输出在 `dist/components/{组件名}/react-style/style.css` 路径下。
- 例如：
  - `dist/components/picker/react-style/style.css`
  - `dist/components/button/react-style/style.css`

### 扩展说明

- 未来如需新增其它样式产物，只需在 `rollup.config.mjs` 的 `styleBundles` input 里添加入口文件即可。
- 主包产物和类型完全不受影响。


## Picker：Hybrid H5 iPhone Duo

适配直接维护在 `src/components/picker/index.tsx`，窗口监听在同目录 `hybrid-layout.ts`，无需 UI 库包装。此处是 React/HTML Picker；业务使用 `@tarojs/components` 时，需由 H5 的 `useHtmlComponents` 路径解析到本组件。

- 仅 `TARO_ENV=h5`、`window.jmfe.callNative` 可用，且 `JDHybridScreenPlugin.isFoldable` 成功返回 `isFoldable: true` 时启用。普通 H5、非折叠设备、桥失败/超时沿用原来的布局与安全区处理。
- 首次缺桥探测有界退出；SDK 建议提前加载，之后窗口变化、`load` / `pageshow` 或新的 Picker 打开可再次探测，不持续轮询。在途期间收到的就绪/窗口事件会合并保留，当前请求失败或超时后只补一次重试；成功、明确非 Duo 或关闭后清除，不自行循环。请求失败/超时可重试，旧请求晚到不覆盖新请求，明确非 Duo 时同一订阅周期内不重复探测。
- 已生效后，临时 0/无效尺寸只等待新尺寸，不清除最后有效窗口或切回原生安全区距离。
- 同一 WebView 中，折叠和屏幕监听分别复用已成功或仍在进行的原生注册。注册失败或等待 1.5 秒仍未确认的方法可在下次打开 Picker 时重试。超时后收到成功确认也会保留注册记录。关闭时清空当前 Picker 的视口，最后一个 Picker 关闭时移除本地事件监听。
- Picker 打开期间查询并监听折叠、屏幕和 DOM resize；窗口大小来自 DOM 的 CSS 视口，不取设备屏幕宽高，也不按旧设备尺寸将分屏窗口再对半。
- 蒙层覆盖当前 WebView，面板高度限制在当前窗口；不隐藏/恢复原生导航或侧栏。
- 底部占位用 `env(safe-area-inset-bottom, 0px)` 替代原生 `safeArea` 算出的距离，不重复叠加。容器已排除安全区域时，CSS env 为 0 是正常情况。
- 已由业务处理安全区时，可设置 `--taro-picker-hybrid-safe-area-bottom: 0px`。
- 非 H5 的 native/mini 行为、Picker 选值/取消回调和 `showPicker` / `hidePicker` ref 均保持原样。

宿主需加载支持这些桥的 JSSDK（指南基础版本为 4.6.8，App 16.1.30），不由本组件新增 SDK 依赖。自绘导航栏局部遮挡仍由业务按需查询 `getReservedRegions`。

自动测试覆盖环境隔离、共享订阅、异步失败与退出、窗口更新、原生安全区不回归、选值/取消与 ref；真实 Hybrid 容器上的折叠/旋转通知时序、底部 CSS 安全区和滚轮触摸仍须设备验证。源码改动需构建并接入消费方使用的 Taro 包后才生效。

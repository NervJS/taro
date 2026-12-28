# `@tarojs/rspack-runner`

Taro Rspack 编译运行器（支持 H5 与小程序端编译，基于 `@rspack/core` 2.x）。

## 环境要求

- Node.js `^20.19.0 || >=22.12.0`（与 `@rspack/core` 2.x 一致）

## 安装

```bash
pnpm add -D @tarojs/rspack-runner
```

## 使用方式

在项目 `config/index.ts`（或 `config/index.js`）中将 `compiler` 配置为 `'rspack'`：

```ts
export default {
  compiler: 'rspack',
  // 或对象形式：
  // compiler: {
  //   type: 'rspack',
  // }
}
```

# @tarojs/taro-h5

暴露给 `@tarojs/taro` 的 H5 端 API。

需要配合 `babel-plugin-transform-taroapi` 才能使用 ES6 default import 的语法，相关配置详情在 `babel-preset-taro` 中。

## H5 离屏画布类型

H5 项目通过 `@tarojs/taro` 调用离屏画布时，可在 H5 专用 tsconfig 的 `compilerOptions.types` 中加入 `@tarojs/taro-h5/types/h5`，或在 H5 专用声明文件中引用：

```ts
/// <reference types="@tarojs/taro-h5/types/h5" />
```

此入口为 `Taro.createOffscreenCanvas().getContext()` 提供可空的浏览器 2D/WebGL 类型。调用方应先判断上下文是否存在。小程序项目继续使用默认类型入口。

## H5 file system

See [file storage, supported methods and browser limits](./docs/files.md).

## H5 性能数据类型

同一入口也会让 `Taro.getPerformance()` 使用浏览器 Performance API 的类型：性能数据为浏览器的 `PerformanceEntry`，不包含 `path` 等小程序专属字段，`supportedEntryTypes` 为类型名称数组，`observe` 可传入浏览器支持的类型名称（如 `paint`、`largest-contentful-paint`），使用 `type` 时可传入 `buffered`，监听回调收到浏览器的 `PerformanceObserverEntryList`。小程序项目继续使用默认类型入口。

// 顶层 asyncSubPackages 按源码模块指定动态 import 产物的输出目录，
// 不依赖 subPackageIndie 是否存在。
export default {
  pages: [],
  subPackages: [
    { root: 'pages/sub1', pages: ['index'] },
    { root: 'pages/sub2', pages: ['index'] },
  ],
  // test 匹配 sourceRoot 相对路径，root 为 outputRoot 相对目录。
  asyncSubPackages: [
    { test: 'pages/sub1/OnlySub1', root: 'pages/sub1-async' },
    { test: 'pages/sub2/OnlySub2', root: 'pages/sub2-async' },
    {
      test: 'components/heavy-content/index',
      root: 'pages/heavy-async',
      priority: 10,
    },
    // 共享异步分包规则（minChunks: 2）：无需枚举 test，自动收敛：
    // 1) 被 OnlySub1 与 OnlySub2 共同引用的纯异步模块与 JSON（components/auto-shared）
    // 2) 被 sub1 与 sub2 直接 import() 的未匹配组件（components/SharedBySub1Sub2，按消费分包根计数 = 2）
    { minChunks: 2, root: 'pages/shared-async' },
    // 全局纯异步兜底规则（minChunks: 1）：承接未命中任何常规规则与共享规则的纯异步 chunk（如 FallbackPanel），防止漏回主包
    { minChunks: 1, root: 'pages/fallback-async' },
  ],
  window: {
    backgroundTextStyle: 'light',
    navigationBarBackgroundColor: '#fff',
    navigationBarTitleText: 'Async SubPackage 示例',
    navigationBarTextStyle: 'black',
  },
  lazyCodeLoading: 'requiredComponents',
}

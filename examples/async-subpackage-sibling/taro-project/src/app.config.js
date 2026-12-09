export default {
  pages: [],
  // 购物车主页作为自定义组件输出，供宿主多个页面（首页、独立页、弹层等）复用
  components: ['pages/cart/index'],
  // test 支持同时匹配 src 与 node_modules；root 使用前导 ../ 与 outputRoot (dist/cart) 并列输出
  asyncSubPackages: [
    {
      test: [
        /^src\/components\/popups\//,
        /^node_modules\/mock-cart-popup\//,
      ],
      root: '../cart-async',
    },
  ],
  window: {
    backgroundTextStyle: 'light',
    navigationBarBackgroundColor: '#fff',
    navigationBarTitleText: '并列异步分包组件示例',
    navigationBarTextStyle: 'black',
  },
  lazyCodeLoading: 'requiredComponents',
}

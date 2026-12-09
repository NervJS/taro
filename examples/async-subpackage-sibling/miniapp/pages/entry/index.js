Page({
  data: {
    cartProps: {
      scene: '首页挂载',
    },
  },
  openModalHost () {
    wx.navigateTo({
      url: '/pages/modal-host/index',
    })
  },
})

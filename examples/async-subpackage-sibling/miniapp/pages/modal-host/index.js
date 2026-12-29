Page({
  data: {
    showPopupCart: true,
    cartProps: {
      scene: '独立页 / 弹层复用',
    },
  },
  toggleCart () {
    this.setData({ showPopupCart: !this.data.showPopupCart })
  },
})

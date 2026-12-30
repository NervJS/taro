import Taro from '@tarojs/taro'

import { getPxTransform } from '../src/tools'

describe('pxtransform', () => {
  test('pxTransform', () => {
    Taro.initPxTransform({
      designWidth: 750,
      deviceRatio: {
        640: 2.34 / 2,
        750: 1,
        828: 1.81 / 2,
      },
    })
    expect(Taro.pxTransform(20)).toBe('20rpx')
  })

  test('pxTransform, designWidth=640', () => {
    Taro.initPxTransform({
      designWidth: 640,
      deviceRatio: {
        640: 2.34 / 2,
        750: 1,
        828: 1.81 / 2,
      },
    })
    expect(Taro.pxTransform(20)).toBe('23.4rpx')
  })

  test('pxTransform, targetUnit=px', () => {
    Taro.initPxTransform({
      designWidth: 750,
      deviceRatio: {
        640: 2.34 / 2,
        750: 1,
        828: 1.81 / 2,
      },
      targetUnit: 'px'
    })
    expect(Taro.pxTransform(20)).toBe('10px')
  })

  test('pxTransform, targetUnit=px, designWidth=640', () => {
    Taro.initPxTransform({
      designWidth: 640,
      deviceRatio: {
        640: 2.34 / 2,
        750: 1,
        828: 1.81 / 2,
      },
      targetUnit: 'px'
    })
    expect(Taro.pxTransform(20)).toBe('11.7px')
  })

  test('pxTransform, targetUnit=rem', () => {
    Taro.initPxTransform({
      designWidth: 750,
      deviceRatio: {
        640: 2.34 / 2,
        750: 1,
        828: 1.81 / 2,
      },
      targetUnit: 'rem'
    })
    expect(Taro.pxTransform(20)).toBe('0.5rem')
  })

  test('pxTransform, targetUnit=rem, designWidth=640', () => {
    Taro.initPxTransform({
      designWidth: 640,
      deviceRatio: {
        640: 2.34 / 2,
        750: 1,
        828: 1.81 / 2,
      },
      targetUnit: 'rem'
    })
    expect(Taro.pxTransform(20)).toBe('0.585rem')
  })

  test.each([
    ['rpx', '25rpx'],
    ['px', '12.5px'],
    ['rem', '0.625rem'],
  ])('preserves fractional sizes when converting to %s', (targetUnit, expected) => {
    Taro.initPxTransform({
      designWidth: 375,
      deviceRatio: { 375: 2 },
      targetUnit,
    })

    expect(Taro.pxTransform(12.5)).toBe(expected)
  })

  test.each([
    [0.5, '1rpx'],
    [-12.5, '-25rpx'],
    [0, '0rpx'],
    [-20, '-40rpx'],
  ])('converts size %s with a custom device ratio', (size, expected) => {
    Taro.initPxTransform({
      designWidth: 375,
      deviceRatio: { 375: 2 },
    })

    expect(Taro.pxTransform(size)).toBe(expected)
  })

  test('applies unitPrecision after converting a fractional size', () => {
    Taro.initPxTransform({ unitPrecision: 2 })

    expect(Taro.pxTransform(12.3456)).toBe('12.35rpx')
  })

  test.each([
    [12.25, '12rpx'],
    [12.75, '13rpx'],
  ])('rounds size %s when unitPrecision is zero', (size, expected) => {
    Taro.initPxTransform({ unitPrecision: 0 })

    expect(Taro.pxTransform(size)).toBe(expected)
  })

  test('passes the original fractional size to a functional designWidth', () => {
    const designWidth = jest.fn(size => size < 20 ? 375 : 750)
    Taro.initPxTransform({
      designWidth,
      deviceRatio: { 375: 2, 750: 1 },
    })

    expect(Taro.pxTransform(12.5)).toBe('25rpx')
    expect(designWidth).toHaveBeenCalledWith(12.5)
    expect(Taro.pxTransform(20)).toBe('20rpx')
  })

  test('uses the default configuration for fractional sizes', () => {
    expect(getPxTransform({})(12.5)).toBe('12.5rpx')
  })

  test('uses an explicit designWidth for fractional sizes', () => {
    const taro = { config: { designWidth: 750, deviceRatio: { 375: 2, 750: 1 } } }

    expect(getPxTransform(taro, 375)(12.5)).toBe('25rpx')
  })

  test('keeps the error for a missing device ratio', () => {
    Taro.initPxTransform({ designWidth: 375 })

    expect(() => Taro.pxTransform(12.5)).toThrow('deviceRatio 配置中不存在 375 的设置！')
  })
})

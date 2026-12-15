import 'whatwg-fetch'

import Taro from '@tarojs/api'

import { getParameterError, shouldBeObject } from '../../../utils'
import { MethodHandler } from '../../../utils/handler'

export const getVideoInfo: typeof Taro.getVideoInfo = async function (options) {
  // options must be an Object
  const isObject = shouldBeObject(options)
  if (!isObject.flag) {
    const res = { errMsg: `getVideoInfo:fail ${isObject.msg}` }
    console.error(res.errMsg)
    return Promise.reject(res)
  }
  const res: Partial<Taro.getVideoInfo.SuccessCallbackResult> = {
    orientation: 'up',
    type: '',
    duration: 0,
    size: 0,
    height: 0,
    width: 0,
    fps: 30,
    bitrate: 0,
  }
  const {
    src,
    success,
    fail,
    complete,
  } = options
  const handle = new MethodHandler({ name: 'getVideoInfo', success, fail, complete })

  if (typeof src !== 'string') {
    res.errMsg = getParameterError({
      para: 'src',
      correct: 'String',
      wrong: src
    })
    return handle.fail(res)
  }

  const video = document.createElement('video')
  video.crossOrigin = 'Anonymous'
  video.preload = 'metadata'

  return new Promise((resolve, reject) => {
    const clearListeners = () => {
      video.onloadedmetadata = null
      video.onerror = null
    }

    video.onerror = () => {
      clearListeners()
      handle.fail({
        errMsg: video.error?.message || 'Failed to load video'
      }, { resolve, reject })
    }

    video.onloadedmetadata = () => {
      clearListeners()
      const { duration } = video
      res.duration = duration
      res.height = video.videoHeight
      res.width = video.videoWidth

      fetch(src)
        .then(async response => {
          if (!response.ok) {
            throw new Error(`HTTP ${response.status}`)
          }
          const blob = await response.blob()
          res.type = blob.type
          res.size = blob.size / 1000
          res.bitrate = duration > 0 ? res.size * 8 / duration : 0

          handle.success(res, { resolve, reject })
        })
        .catch(e => {
          handle.fail({
            errMsg: e.toString()
          }, { resolve, reject })
        })
    }

    video.src = src
  })
}

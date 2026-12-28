import Taro from '@tarojs/api'

import { createDownload, shouldBeObject } from '../../utils'
import { MethodHandler } from '../../utils/handler'
import { entry, load, savedIdentity } from './store'

export const saveFileToDisk: typeof Taro.saveFileToDisk = async options => {
  const name = 'saveFileToDisk'
  const validation = shouldBeObject(options)
  if (!validation.flag) return new MethodHandler({ name }).fail({ errMsg: validation.msg })

  const { filePath, success, fail, complete } = options
  const handler = new MethodHandler({ name, success, fail, complete })
  if (typeof filePath !== 'string' || !filePath.trim()) {
    return handler.fail({ errMsg: 'filePath must be a non-empty string' })
  }

  try {
    const url = new URL(filePath, document.baseURI)
    const savedId = url.protocol === 'data:' ? savedIdentity(filePath) : undefined
    let downloadUrl = url.href
    if (savedId) {
      const { value } = entry(load(), filePath, false)
      if (!value.savedUrl || savedIdentity(value.savedUrl) !== savedId) {
        throw new Error('file is not a saved H5 file')
      }
      downloadUrl = value.savedUrl
    }
    if (!savedId && url.protocol !== 'blob:' &&
      ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.origin !== window.location.origin)) {
      throw new Error('filePath must be a same-origin HTTP(S) URL or a Blob URL')
    }
    createDownload(downloadUrl)
  } catch (error) {
    return handler.fail({ errMsg: error instanceof Error ? error.message : String(error) })
  }
  return handler.success()
}

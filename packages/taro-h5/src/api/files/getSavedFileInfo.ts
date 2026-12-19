import Taro from '@tarojs/api'

import { fileOperation } from './FileSystemManager'
import { bytes, entry, load } from './store'

export const getSavedFileInfo: typeof Taro.getSavedFileInfo = options => fileOperation('getSavedFileInfo', options, () => {
  const { value } = entry(load(), options.filePath, false)
  if (!value.savedUrl) throw new Error('not a saved file')
  return { size: bytes(value).length, createTime: value.created }
}) as ReturnType<typeof Taro.getSavedFileInfo>

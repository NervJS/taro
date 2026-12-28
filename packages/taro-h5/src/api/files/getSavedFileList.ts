import Taro from '@tarojs/api'

import { forwardFileOperation } from './FileSystemManager'

export const getSavedFileList: typeof Taro.getSavedFileList = options => forwardFileOperation('getSavedFileList', options) as ReturnType<typeof Taro.getSavedFileList>

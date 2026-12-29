import Taro from '@tarojs/api'

import { forwardFileOperation } from './FileSystemManager'

export const getFileInfo: typeof Taro.getFileInfo = options => forwardFileOperation('getFileInfo', options) as ReturnType<typeof Taro.getFileInfo>

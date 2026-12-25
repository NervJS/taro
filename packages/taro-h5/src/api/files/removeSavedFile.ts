import Taro from '@tarojs/api'

import { forwardFileOperation } from './FileSystemManager'

export const removeSavedFile: typeof Taro.removeSavedFile = options => forwardFileOperation('removeSavedFile', options) as ReturnType<typeof Taro.removeSavedFile>

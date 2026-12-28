import Taro from '@tarojs/api'

import { forwardFileOperation } from './FileSystemManager'

export const saveFile: typeof Taro.saveFile = options => forwardFileOperation('saveFile', options) as ReturnType<typeof Taro.saveFile>

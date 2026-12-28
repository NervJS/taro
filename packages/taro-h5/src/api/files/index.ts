import { temporarilyNotSupport } from '../../utils'

// 文件
export * from './saveFileToDisk'
export const saveFile = /* @__PURE__ */ temporarilyNotSupport('saveFile')
export const removeSavedFile = /* @__PURE__ */ temporarilyNotSupport('removeSavedFile')
export const openDocument = /* @__PURE__ */ temporarilyNotSupport('openDocument')
export const getSavedFileList = /* @__PURE__ */ temporarilyNotSupport('getSavedFileList')
export { getFileSystemManager } from './FileSystemManager'
export { getSavedFileInfo } from './getSavedFileInfo'
export const getFileInfo = /* @__PURE__ */ temporarilyNotSupport('getFileInfo')

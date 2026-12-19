import Taro from '@tarojs/api'
import { eventCenter } from '@tarojs/runtime'

import { MethodHandler } from '../../utils/handler'
import { readAsync } from './store'

let revision = 0
let activeDocument: { previousFocus: Element | null, dispose: (restoreFocus?: boolean) => void } | undefined

/** H5 uses the local browser PDF viewer. Office files are never uploaded to a conversion service. */
export const openDocument: typeof Taro.openDocument = async options => {
  const current = ++revision
  const handler = new MethodHandler({ ...options, name: 'openDocument' })
  let cancelled = false
  let dispose: ((restoreFocus?: boolean) => void) | undefined
  const onRoute = () => { cancelled = true; dispose?.(false) }
  eventCenter.on('__taroRouterChange', onRoute)
  let objectUrl: string | undefined
  try {
    if (!options || typeof options.filePath !== 'string' || !options.filePath) throw new Error('filePath must be a non-empty string')
    if (options.fileType !== undefined && options.fileType !== 'pdf') throw new Error('only PDF preview is supported on H5; Office formats are not supported')
    if (options.showMenu !== undefined && typeof options.showMenu !== 'boolean') throw new Error('showMenu must be a boolean')
    if (navigator.pdfViewerEnabled === false) throw new Error('browser PDF viewer is not available')
    const { data } = await readAsync(options.filePath)
    if (cancelled || current !== revision) throw new Error('preview cancelled or superseded')
    const header = new TextDecoder('latin1').decode(data.subarray(0, 1024))
    if (!header.includes('%PDF-')) throw new Error('only PDF documents can be previewed on H5')

    const previousFocus = activeDocument?.previousFocus ?? document.activeElement
    const container = document.createElement('div')
    container.setAttribute('role', 'dialog')
    container.setAttribute('aria-modal', 'true')
    container.setAttribute('aria-label', '文档预览')
    container.style.cssText = 'position:fixed;inset:0;z-index:2000;background:white;display:flex;flex-direction:column;'
    const toolbar = document.createElement('div')
    toolbar.style.cssText = 'display:flex;gap:16px;align-items:center;padding:12px;'
    const close = document.createElement('button')
    close.type = 'button'
    close.textContent = '关闭预览'
    toolbar.appendChild(close)
    objectUrl = URL.createObjectURL(new Blob([data], { type: 'application/pdf' }))
    if (options.showMenu) {
      const download = document.createElement('a')
      download.textContent = '下载文档'
      download.href = objectUrl
      download.download = 'document.pdf'
      toolbar.appendChild(download)
    }
    const frame = document.createElement('iframe')
    frame.title = 'PDF 文档'
    frame.style.cssText = 'border:0;width:100%;flex:1;min-height:0;'
    frame.src = objectUrl
    container.append(toolbar, frame)
    const background = new Map<HTMLElement, boolean>()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); dispose?.() }
    }
    let disposed = false
    dispose = (restoreFocus = true) => {
      if (disposed) return
      disposed = true
      container.removeEventListener('keydown', onKey)
      eventCenter.off('__taroRouterChange', onRoute)
      frame.src = 'about:blank'
      container.remove()
      background.forEach((inert, element) => { element.inert = inert })
      if (objectUrl) { URL.revokeObjectURL(objectUrl); objectUrl = undefined }
      if (activeDocument?.dispose === dispose) activeDocument = undefined
      if (restoreFocus && previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus()
    }
    close.addEventListener('click', () => dispose?.(), { once: true })
    container.addEventListener('keydown', onKey)
    activeDocument?.dispose(false)
    document.body.appendChild(container)
    for (const element of Array.from(document.body.children)) {
      if (element instanceof HTMLElement && element !== container) {
        background.set(element, element.inert)
        element.inert = true
      }
    }
    activeDocument = { previousFocus, dispose }
    close.focus()
  } catch (error) {
    eventCenter.off('__taroRouterChange', onRoute)
    if (objectUrl) URL.revokeObjectURL(objectUrl)
    return handler.fail({ errMsg: error instanceof Error ? error.message : String(error) })
  }
  return handler.success()
}

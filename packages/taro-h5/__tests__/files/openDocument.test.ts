import { TextDecoder, TextEncoder } from 'node:util'

import { eventCenter } from '@tarojs/runtime'
import { getFileSystemManager, openDocument } from '@tarojs/taro-h5'

Object.assign(global, { TextEncoder, TextDecoder })
const pdf = 'data:application/pdf;base64,JVBERi0xLjQKJSVFT0Y='
let index = 0
beforeEach(() => {
  localStorage.clear()
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: jest.fn(() => `blob:http://localhost/pdf-${++index}`) })
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: jest.fn() })
  Object.defineProperty(navigator, 'pdfViewerEnabled', { configurable: true, value: true })
})
afterEach(() => {
  eventCenter.trigger('__taroRouterChange')
  document.body.replaceChildren()
  jest.restoreAllMocks()
})

it('previews a locally saved PDF, restores focus and releases the URL on close', async () => {
  const fs = getFileSystemManager()
  fs.writeFileSync('temporary.pdf', '%PDF-1.4\n%%EOF')
  const saved = fs.saveFileSync('temporary.pdf')
  const background = document.body.appendChild(document.createElement('button'))
  background.focus()
  const success = jest.fn()
  const complete = jest.fn()
  const result = await openDocument({ filePath: saved, fileType: 'pdf', showMenu: true, success, complete })
  expect(result.errMsg).toBe('openDocument:ok')
  expect(success).toHaveBeenCalledTimes(1)
  expect(complete).toHaveBeenCalledTimes(1)
  const frame = document.querySelector('iframe')!
  expect(frame.src).toMatch(/^blob:/)
  expect(document.querySelector('a')?.download).toBe('document.pdf')
  expect(background.inert).toBe(true)
  document.querySelector('div[role="dialog"] button')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  expect(document.querySelector('iframe')).toBeNull()
  expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1)
  expect(background.inert).not.toBe(true)
  expect(document.activeElement).toBe(background)
})

it('cleans up on route changes and replaces an existing preview', async () => {
  await openDocument({ filePath: pdf })
  const first = document.querySelector('iframe')!.src
  expect(document.querySelector('a')).toBeNull()
  await openDocument({ filePath: pdf })
  expect(document.querySelectorAll('iframe')).toHaveLength(1)
  expect(URL.revokeObjectURL).toHaveBeenCalledWith(first)
  eventCenter.trigger('__taroRouterChange')
  expect(document.querySelector('iframe')).toBeNull()
  expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2)
})

it('rejects Office formats and mislabeled non-PDF data without opening a viewer', async () => {
  await expect(openDocument({ filePath: pdf, fileType: 'docx' })).rejects.toMatchObject({ errMsg: expect.stringContaining('Office formats are not supported') })
  await expect(openDocument({ filePath: 'data:text/html,%3Ch1%3Enot%20a%20PDF', fileType: 'pdf' })).rejects.toMatchObject({ errMsg: expect.stringContaining('only PDF documents') })
  expect(URL.createObjectURL).not.toHaveBeenCalled()
  expect(document.querySelector('iframe')).toBeNull()
})

it('fails once when PDF viewing is unavailable and does not fabricate success', async () => {
  Object.defineProperty(navigator, 'pdfViewerEnabled', { configurable: true, value: false })
  const success = jest.fn()
  const fail = jest.fn()
  const complete = jest.fn()
  const result = await openDocument({ filePath: pdf, success, fail, complete })
  expect(result.errMsg).toBe('openDocument:fail browser PDF viewer is not available')
  expect(success).not.toHaveBeenCalled()
  expect(fail).toHaveBeenCalledTimes(1)
  expect(complete).toHaveBeenCalledTimes(1)
})

it('cancels pending opens after navigation and keeps only the latest call', async () => {
  const cancelled = openDocument({ filePath: pdf })
  eventCenter.trigger('__taroRouterChange')
  await expect(cancelled).rejects.toMatchObject({ errMsg: expect.stringContaining('cancelled') })
  const first = openDocument({ filePath: pdf })
  const second = openDocument({ filePath: pdf })
  await expect(first).rejects.toMatchObject({ errMsg: expect.stringContaining('superseded') })
  await expect(second).resolves.toEqual({ errMsg: 'openDocument:ok' })
  expect(document.querySelectorAll('iframe')).toHaveLength(1)
})

it('closes with Escape and preserves a background element that was already inert', async () => {
  const background = document.body.appendChild(document.createElement('div'))
  background.inert = true
  await openDocument({ filePath: pdf })
  document.querySelector('div[role="dialog"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  expect(document.querySelector('iframe')).toBeNull()
  expect(background.inert).toBe(true)
})

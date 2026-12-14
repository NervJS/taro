import Taro from '@tarojs/taro'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import React from 'react'

import Picker, { PickerRef } from '../src/components/picker'

const mockViewProps: any[] = []
jest.mock('@tarojs/components', () => {
  const React = require('react')
  const MockView = React.forwardRef((props: any, ref: any) => {
    mockViewProps.push(props)
    const rest = { ...props }
    delete rest.ariaAction
    delete rest.onAriaAction
    return React.createElement('div', { ...rest, ref })
  })
  MockView.displayName = 'MockView'
  return { View: MockView }
})
jest.mock('../src/components/picker/picker-group', () => ({ PickerGroup: () => <div>group</div> }))
let bridge: jest.Mock
const nativeAppearance = jest.fn()
function size(width: number, height: number) {
  Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: width })
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height })
}
async function flush() { await act(async () => { await Promise.resolve(); await Promise.resolve() }) }
function open(extra: Record<string, unknown> = {}) {
  const ref = React.createRef<PickerRef>()
  const view = render(<Picker ref={ref} range={['one', 'two']} value={1} {...extra}>open</Picker>)
  act(() => ref.current!.showPicker())
  return { ...view, ref }
}
function safeProps() {
  return [...mockViewProps].reverse().find(p => p.className?.includes('taro-picker__safe-area'))
}
beforeEach(() => {
  jest.useFakeTimers()
  process.env.TARO_ENV = 'h5'
  size(800, 600)
  mockViewProps.length = 0
  nativeAppearance.mockClear()
  ;(Taro as any).JDNavigationBar = { setIOSDialogAppearanceSync: nativeAppearance }
  ;(Taro.getSystemInfoSync as jest.Mock).mockReturnValue({
    platform: 'ios',
    version: '99.0.0',
    windowWidth: 375,
    windowHeight: 667,
    screenWidth: 1170,
    lengthScaleRatio: 0.9,
    foldState: 'halfOpen',
    safeArea: { bottom: 217 }
  })
  bridge = jest.fn((_plugin, method) => Promise.resolve({ status: '0', data: method === 'isFoldable' ? { isFoldable: true } : {} }))
  ;(window as any).jmfe = { callNative: bridge }
})
afterEach(() => {
  cleanup()
  delete (window as any).jmfe
  delete (window as any).__TARO_PICKER_HYBRID_VIEWPORT__
  jest.useRealTimers()
  process.env.TARO_ENV = 'h5'
})

it('adapts the actual Taro Picker only while open, with CSS-safe spacing replacing native spacing', async () => {
  const ref = React.createRef<PickerRef>()
  const view = render(<Picker ref={ref} range={['one', 'two']} value={1}>open</Picker>)
  expect(bridge).not.toHaveBeenCalled()
  act(() => ref.current!.showPicker())
  await flush()
  const overlay = view.container.querySelector('.taro-picker__overlay') as HTMLElement
  const panel = view.container.querySelector('.taro-picker') as HTMLElement
  expect(overlay.style.width).toBe('800px')
  expect(overlay.style.height).toBe('600px')
  expect(panel.style.maxHeight).toBe('600px')
  expect([...mockViewProps].reverse().find(p => p.className?.startsWith('taro-picker__overlay')).style.bottom).toBe('auto')
  expect(view.container.querySelectorAll('.taro-picker__safe-area')).toHaveLength(1)
  expect(safeProps().style.height).toBe('var(--taro-picker-hybrid-safe-area-bottom, env(safe-area-inset-bottom, 0px))')
  expect(nativeAppearance).not.toHaveBeenCalled()
  act(() => ref.current!.hidePicker())
  expect(view.container.querySelector('.taro-picker__overlay')).toBeNull()
})

it('does not halve a split WebView or use event/device/physical coordinates', async () => {
  const view = open()
  await flush()
  size(390, 700)
  act(() => window.dispatchEvent(new CustomEvent('onFoldScreenChanged', {
    detail: { foldState: 2, screenDisplayState: 2, viewportWidth: 1200, pageWidth: 3900, deviceWidth: 1170 }
  })))
  const overlay = view.container.querySelector('.taro-picker__overlay') as HTMLElement
  expect(overlay.style.width).toBe('390px')
  expect(overlay.style.height).toBe('700px')
  const panel = view.container.querySelector('.taro-picker') as HTMLElement
  expect(panel.style.left).toBe('')
  expect(nativeAppearance).not.toHaveBeenCalled()
})

it('re-reads DOM after a native event that precedes the actual WebView layout change', async () => {
  const view = open()
  await flush()
  act(() => window.dispatchEvent(new Event('onJDScreenChanged')))
  size(420, 300)
  act(() => jest.advanceTimersByTime(120))
  const overlay = view.container.querySelector('.taro-picker__overlay') as HTMLElement
  expect(overlay.style.width).toBe('420px')
  expect(overlay.style.height).toBe('300px')
})

it('keeps the original selection and cancel callbacks and public ref methods', async () => {
  const onChange = jest.fn()
  const onCancel = jest.fn()
  const view = open({ onChange, onCancel })
  await flush()
  fireEvent.click(view.getByText('确定'))
  expect(onChange).toHaveBeenCalledWith({ detail: { value: 1 } })
  expect(view.container.querySelector('.taro-picker__overlay')).toBeNull()
  act(() => view.ref.current!.showPicker())
  await flush()
  fireEvent.click(view.getByText('取消'))
  expect(onCancel).toHaveBeenCalledTimes(1)
  expect(view.container.querySelector('.taro-picker__overlay')).toBeNull()
})

it.each(['dynamic', 'harmony', 'weapp'])('preserves native/mini behavior in %s even if jmfe exists', async (env) => {
  process.env.TARO_ENV = env
  const view = open()
  await flush()
  expect(bridge).not.toHaveBeenCalled()
  const overlay = view.container.querySelector('.taro-picker__overlay') as HTMLElement
  expect(overlay.style.width).toBe('')
  expect(view.container.querySelector('.taro-picker__safe-area')).toBeNull()
  const bodies = view.container.querySelectorAll('.taro-picker__bd')
  expect((bodies[bodies.length - 1] as HTMLElement).style.height).toBe('500px')
})

it.each([
  { status: '0', data: { isFoldable: false } },
  { status: '1', data: { isFoldable: true } },
  { status: '0', data: { isFoldable: 'true' } }
])('leaves H5 unchanged when the device is unconfirmed: %p', async (response) => {
  bridge.mockResolvedValue(response)
  const view = open()
  await flush()
  expect((view.container.querySelector('.taro-picker__overlay') as HTMLElement).style.width).toBe('')
  expect(view.container.querySelector('.taro-picker__safe-area')).toBeNull()
})

it('leaves ordinary H5 unchanged and handles late SDK injection during initialization', async () => {
  delete (window as any).jmfe
  const view = open()
  await flush()
  expect(view.container.querySelector('.taro-picker__safe-area')).toBeNull()
  ;(window as any).jmfe = { callNative: bridge }
  await act(async () => { jest.advanceTimersByTime(100); await Promise.resolve() })
  expect((view.container.querySelector('.taro-picker__overlay') as HTMLElement).style.width).toBe('800px')
})

it.each(['throw', 'reject'])('keeps original H5 behavior for a bridge %s', async (mode) => {
  bridge.mockImplementation(() => { if (mode === 'throw') throw new Error('unsupported'); return Promise.reject(new Error('unsupported')) })
  const view = open()
  await flush()
  expect(view.container.querySelector('.taro-picker__safe-area')).toBeNull()
})

it('shares bridge initialization across Pickers and removes local listeners when the last closes', async () => {
  const add = jest.spyOn(window, 'addEventListener')
  const remove = jest.spyOn(window, 'removeEventListener')
  const first = open()
  const second = open()
  await flush()
  expect(bridge.mock.calls.filter(call => call[1] === 'isFoldable')).toHaveLength(1)
  const events = add.mock.calls.filter(call => call[0] === 'onFoldScreenChanged' || call[0] === 'onJDScreenChanged')
  act(() => first.ref.current!.hidePicker())
  size(390, 700)
  act(() => window.dispatchEvent(new Event('resize')))
  expect((second.container.querySelector('.taro-picker__overlay') as HTMLElement).style.width).toBe('390px')
  act(() => second.ref.current!.hidePicker())
  events.forEach(([event, handler]) => expect(remove).toHaveBeenCalledWith(event, handler))
  add.mockRestore(); remove.mockRestore()
})

function registrations(method: string) {
  return bridge.mock.calls.filter(call => call[1] === method).length
}

it('reuses native listeners across close, reopen and alternating Pickers in one WebView', async () => {
  const first = open()
  await flush()
  act(() => first.ref.current!.hidePicker())
  act(() => first.ref.current!.showPicker())
  await flush()
  const second = open()
  await flush()
  act(() => first.ref.current!.hidePicker())
  act(() => second.ref.current!.hidePicker())
  act(() => second.ref.current!.showPicker())
  await flush()

  expect(registrations('isFoldable')).toBe(3)
  expect(registrations('listenFoldScreenChange')).toBe(1)
  expect(registrations('listenScreenChange')).toBe(1)
  size(420, 700)
  act(() => window.dispatchEvent(new Event('onFoldScreenChanged')))
  expect((second.container.querySelector('.taro-picker__overlay') as HTMLElement).style.width).toBe('420px')
})

it('shares a pending registration even if the last Picker closes before it completes', async () => {
  let finish: (value: unknown) => void
  bridge.mockResolvedValueOnce({ status: '0', data: { isFoldable: true } })
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const view = open()
  await flush()
  act(() => view.ref.current!.hidePicker())
  act(() => view.ref.current!.showPicker())
  await flush()
  expect(registrations('listenFoldScreenChange')).toBe(1)
  finish!({ status: '0' })
  await flush()
  expect(registrations('listenScreenChange')).toBe(1)
})

it('retries a timed-out listener on the next open and ignores its late failure', async () => {
  let rejectOld: (error: Error) => void
  bridge.mockResolvedValueOnce({ status: '0', data: { isFoldable: true } })
    .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectOld = reject }))
  const view = open()
  await flush()
  act(() => view.ref.current!.hidePicker())
  act(() => jest.advanceTimersByTime(1600))
  expect(registrations('listenFoldScreenChange')).toBe(1)
  act(() => view.ref.current!.showPicker())
  await flush()
  expect(registrations('listenFoldScreenChange')).toBe(2)

  rejectOld!(new Error('late failure'))
  await flush()
  act(() => view.ref.current!.hidePicker())
  act(() => view.ref.current!.showPicker())
  await flush()
  expect(registrations('listenFoldScreenChange')).toBe(2)
  expect(registrations('listenScreenChange')).toBe(1)
})

it.each(['none', 'failure', 'timeout'])('remembers a late listener success across opens (retry: %s)', async retry => {
  let finishOld: (value: unknown) => void
  let failRetry: (error: Error) => void
  const foldable = { status: '0', data: { isFoldable: true } }
  bridge.mockResolvedValueOnce(foldable)
    .mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve }))
  const view = open()
  await flush()
  act(() => view.ref.current!.hidePicker())
  act(() => jest.advanceTimersByTime(1600))

  if (retry !== 'none') {
    bridge.mockResolvedValueOnce(foldable)
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { failRetry = reject }))
    act(() => view.ref.current!.showPicker())
    await flush()
    expect(registrations('listenFoldScreenChange')).toBe(2)
    act(() => view.ref.current!.hidePicker())
  }

  finishOld!({ status: '0' })
  await flush()
  if (retry === 'failure') failRetry!(new Error('retry failed'))
  if (retry === 'timeout') act(() => jest.advanceTimersByTime(1600))
  await flush()
  act(() => view.ref.current!.showPicker())
  await flush()
  expect(registrations('listenFoldScreenChange')).toBe(retry === 'none' ? 1 : 2)
  expect(registrations('listenScreenChange')).toBe(1)
})

it('does not render the previous Hybrid viewport while reopening before confirmation', async () => {
  const view = open()
  await flush()
  act(() => view.ref.current!.hidePicker())
  size(390, 700)
  mockViewProps.length = 0
  bridge.mockImplementationOnce(() => new Promise(() => {}))
  act(() => view.ref.current!.showPicker())
  const overlay = mockViewProps.find(p => p.className?.startsWith('taro-picker__overlay'))
  expect(overlay).toBeDefined()
  expect(overlay.style?.width).toBeUndefined()
  expect(safeProps()).toBeUndefined()
})

it.each(['throw', 'reject', 'status'])('retries only the failed native registration after %s', async mode => {
  bridge.mockResolvedValueOnce({ status: '0', data: { isFoldable: true } })
    .mockImplementationOnce(() => {
      if (mode === 'throw') throw new Error('unsupported')
      if (mode === 'reject') return Promise.reject(new Error('registration failed'))
      return Promise.resolve({ status: '1' })
    })
  const first = open()
  await flush()
  const second = open()
  await flush()
  expect(registrations('listenFoldScreenChange')).toBe(2)
  expect(registrations('listenScreenChange')).toBe(1)

  act(() => first.ref.current!.hidePicker())
  act(() => second.ref.current!.hidePicker())
  act(() => first.ref.current!.showPicker())
  await flush()
  expect(registrations('listenFoldScreenChange')).toBe(2)
  expect(registrations('listenScreenChange')).toBe(1)
})

it.each([false, true])('ignores late isFoldable completion after closing/timeout (timeout=%s)', async (timeout) => {
  let complete: (value: unknown) => void = () => {}
  bridge.mockImplementation(() => new Promise(resolve => { complete = resolve }))
  const view = open()
  if (timeout) act(() => jest.advanceTimersByTime(1600))
  else act(() => view.ref.current!.hidePicker())
  await act(async () => complete({ status: '0', data: { isFoldable: true } }))
  expect(bridge).toHaveBeenCalledTimes(1)
  expect(view.container.querySelector('.taro-picker__safe-area')).toBeNull()
})

it.each([0, NaN, Infinity])('keeps Hybrid CSS spacing and last window during an invalid frame (%s)', async (invalid) => {
  const view = open()
  await flush()
  size(invalid, invalid)
  act(() => window.dispatchEvent(new Event('onFoldScreenChanged')))
  expect(view.container.querySelectorAll('.taro-picker__safe-area')).toHaveLength(1)
  expect(safeProps().style.height).toContain('safe-area-inset-bottom')
  expect((view.container.querySelector('.taro-picker__overlay') as HTMLElement).style.width).toBe('800px')
  size(390, 700)
  act(() => window.dispatchEvent(new Event('resize')))
  expect((view.container.querySelector('.taro-picker__overlay') as HTMLElement).style.width).toBe('390px')
})

it.each(['resize', 'load', 'pageshow'])('recovers SDK readiness on %s after initial polling expires', async (event) => {
  delete (window as any).jmfe
  const view = open()
  await act(async () => { jest.advanceTimersByTime(1000); await Promise.resolve() })
  ;(window as any).jmfe = { callNative: bridge }
  act(() => window.dispatchEvent(new Event(event)))
  await flush()
  expect((view.container.querySelector('.taro-picker__overlay') as HTMLElement).style.width).toBe('800px')
  expect(view.container.querySelectorAll('.taro-picker__safe-area')).toHaveLength(1)
  expect(bridge.mock.calls.filter(call => call[1] === 'isFoldable')).toHaveLength(1)
})

it('recovers on another Picker opening but does not restart endless polling in ordinary H5', async () => {
  delete (window as any).jmfe
  const first = open()
  await act(async () => { jest.advanceTimersByTime(1000); await Promise.resolve() })
  expect(jest.getTimerCount()).toBe(0)
  for (let i = 0; i < 5; i++) act(() => window.dispatchEvent(new Event('resize')))
  expect(jest.getTimerCount()).toBe(0)
  ;(window as any).jmfe = { callNative: bridge }
  const second = open()
  await flush()
  expect(first.container.querySelector('.taro-picker__safe-area')).not.toBeNull()
  expect(second.container.querySelector('.taro-picker__safe-area')).not.toBeNull()
  expect(bridge.mock.calls.filter(call => call[1] === 'isFoldable')).toHaveLength(1)
})

it('keeps an explicit non-Duo device unchanged without repeatedly querying it', async () => {
  bridge.mockResolvedValue({ status: '0', data: { isFoldable: false } })
  const view = open()
  await flush()
  for (const event of ['resize', 'load', 'pageshow']) act(() => window.dispatchEvent(new Event(event)))
  await flush()
  expect(bridge).toHaveBeenCalledTimes(1)
  expect(view.container.querySelector('.taro-picker__safe-area')).toBeNull()
})

it('allows a rejected probe to recover on the next page event', async () => {
  bridge.mockRejectedValueOnce(new Error('not ready'))
  const view = open()
  await flush()
  act(() => window.dispatchEvent(new Event('pageshow')))
  await flush()
  expect(view.container.querySelector('.taro-picker__safe-area')).not.toBeNull()
  expect(bridge.mock.calls.filter(call => call[1] === 'isFoldable')).toHaveLength(2)
})

it('cannot apply a timed-out probe or overlap it with a newer pending probe', async () => {
  let oldResponse: (value: unknown) => void = () => {}
  let newResponse: (value: unknown) => void = () => {}
  bridge.mockImplementationOnce(() => new Promise(resolve => { oldResponse = resolve }))
    .mockImplementationOnce(() => new Promise(resolve => { newResponse = resolve }))
  const view = open()
  act(() => jest.advanceTimersByTime(1600))
  act(() => window.dispatchEvent(new Event('resize')))
  await act(async () => oldResponse({ status: '0', data: { isFoldable: true } }))
  expect(view.container.querySelector('.taro-picker__safe-area')).toBeNull()
  act(() => window.dispatchEvent(new Event('pageshow')))
  expect(bridge.mock.calls.filter(call => call[1] === 'isFoldable')).toHaveLength(2)
  await act(async () => newResponse({ status: '0', data: { isFoldable: true } }))
  expect(view.container.querySelector('.taro-picker__safe-area')).not.toBeNull()
})


it.each(['reject', 'status', 'malformed', 'timeout'])('coalesces in-flight readiness events and replays once after %s', async (mode) => {
  let reply: (value: unknown) => void = () => {}
  let fail: (error: Error) => void = () => {}
  bridge.mockImplementationOnce(() => new Promise((resolve, reject) => { reply = resolve; fail = reject }))
  const view = open()
  await flush()
  for (const event of ['pageshow', 'load', 'resize']) act(() => window.dispatchEvent(new Event(event)))
  size(390, 700)
  await act(async () => {
    if (mode === 'reject') fail(new Error('not ready'))
    else if (mode === 'status') reply({ status: '1' })
    else if (mode === 'malformed') reply({ status: '0', data: { isFoldable: 'true' } })
    else jest.advanceTimersByTime(1600)
    await Promise.resolve()
  })
  await flush()
  expect((view.container.querySelector('.taro-picker__overlay') as HTMLElement).style.width).toBe('390px')
  expect(bridge.mock.calls.filter(call => call[1] === 'isFoldable')).toHaveLength(2)
})

it('clears queued readiness when the response explicitly identifies non-Duo', async () => {
  let reply: (value: unknown) => void = () => {}
  bridge.mockImplementationOnce(() => new Promise(resolve => { reply = resolve }))
  const view = open()
  await flush()
  act(() => window.dispatchEvent(new Event('pageshow')))
  await act(async () => reply({ status: '0', data: { isFoldable: false } }))
  expect(view.container.querySelector('.taro-picker__safe-area')).toBeNull()
  expect(bridge).toHaveBeenCalledTimes(1)
})

it('does not loop when its one queued retry also fails', async () => {
  let fail: (error: Error) => void = () => {}
  bridge.mockRejectedValue(new Error('still unavailable'))
  bridge.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject }))
  const view = open()
  await flush()
  act(() => window.dispatchEvent(new Event('pageshow')))
  await act(async () => { fail(new Error('first failure')); await Promise.resolve() })
  await flush()
  act(() => jest.advanceTimersByTime(5000))
  expect(view.container.querySelector('.taro-picker__safe-area')).toBeNull()
  expect(bridge).toHaveBeenCalledTimes(2)
})

it('does not consume a newer queued event when an old timed-out probe rejects', async () => {
  let oldFailure: (error: Error) => void = () => {}
  let newFailure: (error: Error) => void = () => {}
  bridge.mockImplementationOnce(() => new Promise((_resolve, reject) => { oldFailure = reject }))
    .mockImplementationOnce(() => new Promise((_resolve, reject) => { newFailure = reject }))
  const view = open()
  await flush()
  act(() => jest.advanceTimersByTime(1600))
  act(() => window.dispatchEvent(new Event('resize')))
  act(() => window.dispatchEvent(new Event('pageshow')))
  await act(async () => oldFailure(new Error('stale failure')))
  expect(bridge).toHaveBeenCalledTimes(2)
  await act(async () => { newFailure(new Error('current failure')); await Promise.resolve() })
  await flush()
  expect(registrations('isFoldable')).toBe(3)
  size(390, 700)
  act(() => window.dispatchEvent(new Event('resize')))
  expect((view.container.querySelector('.taro-picker__overlay') as HTMLElement).style.width).toBe('390px')
  expect(bridge.mock.calls.filter(call => call[1] === 'isFoldable')).toHaveLength(3)
})

it('drops queued readiness when the last subscriber closes before the probe fails', async () => {
  let fail: (error: Error) => void = () => {}
  bridge.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject }))
  const view = open()
  await flush()
  act(() => window.dispatchEvent(new Event('pageshow')))
  act(() => view.ref.current!.hidePicker())
  await act(async () => fail(new Error('late failure after close')))
  act(() => jest.advanceTimersByTime(3000))
  expect(bridge).toHaveBeenCalledTimes(1)
})


it('uses the latest dimensions and clears queued events when the original probe succeeds', async () => {
  let reply: (value: unknown) => void = () => {}
  bridge.mockImplementationOnce(() => new Promise(resolve => { reply = resolve }))
  const view = open()
  await flush()
  for (const event of ['resize', 'pageshow', 'load']) act(() => window.dispatchEvent(new Event(event)))
  size(390, 700)
  await act(async () => reply({ status: '0', data: { isFoldable: true } }))
  expect((view.container.querySelector('.taro-picker__overlay') as HTMLElement).style.width).toBe('390px')
  expect(bridge.mock.calls.filter(call => call[1] === 'isFoldable')).toHaveLength(1)
})

it('cannot apply or replay an old probe after closing and reopening the same component', async () => {
  let oldReply: (value: unknown) => void = () => {}
  let newReply: (value: unknown) => void = () => {}
  bridge.mockImplementationOnce(() => new Promise(resolve => { oldReply = resolve }))
    .mockImplementationOnce(() => new Promise(resolve => { newReply = resolve }))
  const view = open()
  await flush()
  const event = 'pageshow'
  act(() => window.dispatchEvent(new Event(event)))
  act(() => view.ref.current!.hidePicker())
  size(390, 700)
  act(() => view.ref.current!.showPicker())
  await act(async () => oldReply({ status: '0', data: { isFoldable: true } }))
  expect(view.container.querySelector('.taro-picker__safe-area')).toBeNull()
  expect(bridge).toHaveBeenCalledTimes(2)
  await act(async () => newReply({ status: '0', data: { isFoldable: true } }))
  expect((view.container.querySelector('.taro-picker__overlay') as HTMLElement).style.width).toBe('390px')
  expect(bridge.mock.calls.filter(call => call[1] === 'isFoldable')).toHaveLength(2)
})

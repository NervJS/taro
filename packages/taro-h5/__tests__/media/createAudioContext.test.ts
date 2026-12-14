import { Current, hooks } from '@tarojs/runtime'
import { createAudioContext } from '@tarojs/taro-h5'
import { Component, createElement, createRef, Fragment } from 'react'
import { findDOMNode, flushSync, unstable_batchedUpdates } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { createApp, h, nextTick, ref as vueRef } from 'vue'

import { setReconciler as setReactReconciler } from '../../../taro-framework-react/src/runtime/connect'
import { setReconciler as setVueReconciler } from '../../../taro-framework-vue3/src/runtime/connect'

import type { ComponentPublicInstance } from 'vue'

describe('createAudioContext', () => {
  const originalPage = Current.page

  function mount (path: string, id: string) {
    const page = document.createElement('div')
    page.id = path
    const host = document.createElement('taro-audio-core')
    host.id = id
    const audio = document.createElement('audio')
    host.appendChild(audio)
    page.appendChild(host)
    document.body.appendChild(page)
    Current.page = { path } as typeof Current.page
    return { page, audio }
  }

  afterEach(() => {
    hooks.off('getComponentDOMRoots')
    Current.page = originalPage
    document.body.replaceChildren()
    jest.restoreAllMocks()
  })

  it('controls the component and keeps the context scoped to its original page', () => {
    const id = 'track" [1]'
    const first = mount('/pages/first', id)
    const context = createAudioContext(id)
    const second = mount('/pages/second', id)
    const play = jest.spyOn(first.audio, 'play').mockResolvedValue(undefined)
    const pause = jest.spyOn(first.audio, 'pause').mockImplementation(() => {})
    const otherPlay = jest.spyOn(second.audio, 'play').mockResolvedValue(undefined)

    context.setSrc('/track.mp3')
    context.seek(8)
    context.play()
    context.pause()
    expect(first.audio.src).toBe('http://localhost/track.mp3')
    expect(first.audio.currentTime).toBe(8)
    expect(play).toHaveBeenCalledTimes(1)
    expect(pause).toHaveBeenCalledTimes(1)
    expect(otherPlay).not.toHaveBeenCalled()

    first.page.remove()
    context.play()
    expect(play).toHaveBeenCalledTimes(1)
    expect(otherPlay).not.toHaveBeenCalled()
  })

  it('does not fall back to the current page for an unmounted React page instance', () => {
    setReactReconciler()
    const first = mount('/pages/first', 'track')
    const instance = { $taroPath: first.page.id }
    const originalPlay = jest.spyOn(first.audio, 'play').mockResolvedValue(undefined)
    createAudioContext('track', instance).play()
    expect(originalPlay).toHaveBeenCalledTimes(1)

    first.page.remove()
    const second = mount('/pages/second', 'track')
    const play = jest.spyOn(second.audio, 'play').mockResolvedValue(undefined)

    createAudioContext('track', instance).play()

    expect(play).not.toHaveBeenCalled()
  })

  it('uses the mounted React class instance rather than an Audio with the same ID outside it', () => {
    setReactReconciler({ findDOMNode, unstable_batchedUpdates })
    const outside = mount('/pages/audio', 'track')
    const outsidePlay = jest.spyOn(outside.audio, 'play').mockResolvedValue(undefined)
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)

    class Player extends Component {
      render () {
        return createElement('taro-audio-core', { id: 'track' }, createElement('audio'))
      }
    }

    const ref = createRef<Player>()
    try {
      flushSync(() => root.render(createElement(Player, { ref })))
      const inside = container.querySelector('audio')!
      const insidePlay = jest.spyOn(inside, 'play').mockResolvedValue(undefined)
      createAudioContext('track', ref.current!).play()
      expect(insidePlay).toHaveBeenCalledTimes(1)
      expect(outsidePlay).not.toHaveBeenCalled()
    } finally {
      root.unmount()
    }
  })

  it.each([true, false])('keeps React Fragment sibling lookup inside the class (owns second root: %s)', ownsAudio => {
    setReactReconciler({ findDOMNode, unstable_batchedUpdates })
    const container = document.body.appendChild(document.createElement('div'))
    const root = createRoot(container)
    const audio = (key: string) => createElement('taro-audio-core', { id: 'track', key }, createElement('audio'))

    class Player extends Component<{ ownsAudio: boolean }> {
      render () {
        const first = createElement('div')
        return this.props.ownsAudio ? createElement(Fragment, null, first, audio('inside')) : first
      }
    }

    const ref = createRef<Player>()
    const render = (ownsAudio: boolean) => createElement(Fragment, null,
      audio('before'),
      createElement(Player, { ref, ownsAudio }),
      ownsAudio ? null : audio('after')
    )

    try {
      // Commit an update too: the instance can still point at the other Fiber after it.
      flushSync(() => root.render(render(!ownsAudio)))
      flushSync(() => root.render(render(ownsAudio)))
      expect(Array.from(container.children, el => el.localName)).toEqual(['taro-audio-core', 'div', 'taro-audio-core'])
      const [before, second] = Array.from(container.querySelectorAll('audio'), node =>
        jest.spyOn(node, 'play').mockResolvedValue(undefined)
      )
      const instance = ref.current!
      createAudioContext('track', instance).play()
      expect(before).not.toHaveBeenCalled()
      expect(second).toHaveBeenCalledTimes(ownsAudio ? 1 : 0)

      flushSync(() => root.render(audio('before')))
      createAudioContext('track', instance).play()
      expect(before).not.toHaveBeenCalled()
    } finally {
      root.unmount()
    }
  })

  it('limits Vue multi-root lookup to the mounted component fragment', () => {
    setVueReconciler()
    const container = document.createElement('div')
    document.body.appendChild(container)
    const player = {
      render: () => [h('div'), h('taro-audio-core', { id: 'track' }, h('audio'))]
    }
    const component = vueRef<ComponentPublicInstance>()
    const app = createApp({
      render: () => [
        h('taro-audio-core', { id: 'track' }, h('audio')),
        h(player, { ref: component })
      ]
    })
    app.mount(container)
    try {
      const instance = component.value!
      expect(instance.$el.nodeType).toBe(Node.TEXT_NODE)
      const [outside, inside] = Array.from(container.querySelectorAll('audio'))
      const outsidePlay = jest.spyOn(outside, 'play').mockResolvedValue(undefined)
      const insidePlay = jest.spyOn(inside, 'play').mockResolvedValue(undefined)

      const context = createAudioContext('track', instance)
      context.play()
      expect(insidePlay).toHaveBeenCalledTimes(1)
      expect(outsidePlay).not.toHaveBeenCalled()
    } finally {
      app.unmount()
    }
  })

  it.each(['react', 'vue'])('follows replaced %s component roots for an existing context', async framework => {
    const outside = mount('/pages/outside', 'track')
    const outsidePlay = jest.spyOn(outside.audio, 'play').mockResolvedValue(undefined)
    const container = document.body.appendChild(document.createElement('div'))
    let instance: any
    let replace: () => Promise<void>
    let unmount: () => void
    if (framework === 'react') {
      setReactReconciler({ findDOMNode, unstable_batchedUpdates })
      class Player extends Component<{ version: number }> {
        render () {
          return createElement(Fragment, null, createElement('div'),
            createElement('taro-audio-core', { id: 'track', key: this.props.version }, createElement('audio')))
        }
      }
      const ref = createRef<Player>()
      const root = createRoot(container)
      flushSync(() => root.render(createElement(Player, { ref, version: 0 })))
      instance = ref.current!
      replace = async () => { flushSync(() => root.render(createElement(Player, { ref, version: 1 }))) }
      unmount = () => root.unmount()
    } else {
      setVueReconciler()
      const version = vueRef(0)
      const app = createApp({
        render: () => [h('div'), h('taro-audio-core', { id: 'track', key: version.value }, h('audio'))]
      })
      instance = app.mount(container)
      replace = async () => { version.value++; await nextTick() }
      unmount = () => app.unmount()
    }
    let mounted = true
    try {
      const context = createAudioContext('track', instance)
      const oldAudio = container.querySelector('audio')!
      await replace()
      const audio = container.querySelector('audio')!
      expect(audio).not.toBe(oldAudio)
      const play = jest.spyOn(audio, 'play').mockResolvedValue(undefined)
      const pause = jest.spyOn(audio, 'pause').mockImplementation(() => {})
      context.play()
      context.pause()
      context.seek(3)
      context.setSrc('/replacement.mp3')
      expect(play).toHaveBeenCalledTimes(1)
      expect(pause).toHaveBeenCalledTimes(1)
      expect(audio.currentTime).toBe(3)
      expect(audio.src).toBe('http://localhost/replacement.mp3')
      expect(outsidePlay).not.toHaveBeenCalled()
      unmount()
      mounted = false
      context.play()
      expect(play).toHaveBeenCalledTimes(1)
      expect(outsidePlay).not.toHaveBeenCalled()
    } finally {
      if (mounted) unmount()
    }
  })

  it('accepts legacy browsers whose play method returns undefined', () => {
    const { audio } = mount('/pages/audio', 'track')
    jest.spyOn(audio, 'play').mockReturnValue(undefined as any)
    expect(() => createAudioContext('track').play()).not.toThrow()
  })

  it('handles a browser playback rejection for the void API', async () => {
    const { audio } = mount('/pages/audio', 'track')
    const error = new DOMException('Playback blocked', 'NotAllowedError')
    jest.spyOn(audio, 'play').mockRejectedValue(error)
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})

    expect(createAudioContext('track').play()).toBeUndefined()
    await Promise.resolve()
    expect(warn).toHaveBeenCalledWith('AudioContext.play:', error)
  })
})

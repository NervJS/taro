import Taro from '@tarojs/api'
import { hooks } from '@tarojs/runtime'

import { findDOM } from '../../../utils'

export const createAudioContext: typeof Taro.createAudioContext = (id, component) => {
  if (typeof id !== 'string' || !id) {
    throw new TypeError('createAudioContext: id must be a non-empty string')
  }
  const fixedRoots = component == null
    ? [findDOM() as HTMLElement]
    : component instanceof Element
      ? [component]
      : []

  function findAudio () {
    const roots = component != null && !(component instanceof Element)
      ? hooks.call('getComponentDOMRoots', component) ?? []
      : fixedRoots
    for (const root of roots) {
      if (!root.isConnected) continue
      const host = root.localName === 'taro-audio-core' && root.id === id
        ? root
        : Array.from(root.querySelectorAll('taro-audio-core[id]')).find(element => element.id === id)
      if (host) return host.querySelector('audio')
    }
  }

  return {
    play () {
      const audio = findAudio()
      if (!audio) return
      Promise.resolve(audio.play()).catch(error => {
        // The public method returns void, but the native promise can reject (e.g. autoplay policy).
        console.warn('AudioContext.play:', error)
      })
    },
    pause () {
      findAudio()?.pause()
    },
    seek (position) {
      const audio = findAudio()
      if (audio && Number.isFinite(position) && position >= 0) audio.currentTime = position
    },
    setSrc (src) {
      const audio = findAudio()
      if (audio) audio.src = src
    },
  }
}

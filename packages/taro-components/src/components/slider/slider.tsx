import { Component, h, ComponentInterface, Prop, Event, EventEmitter, State, Watch, Host, Element } from '@stencil/core'

// A finite number as an exact decimal: its shortest string form, -1.5e-7 -> { digits: -15n, scale: 8 }
function toDecimal (num: number) {
  const [mantissa, exponent = '0'] = String(num).split('e')
  const [whole, fraction = ''] = mantissa.split('.')
  const scale = fraction.length - Number(exponent)
  const digits = BigInt(whole + fraction)
  return scale >= 0 ? { digits, scale } : { digits: digits * BigInt('1' + '0'.repeat(-scale)), scale: 0 }
}

// Allowed values are min, min + step, min + 2 * step, ... up to max, counted in the decimals the
// numbers are written in, so 3 * 0.1 is 0.3 and not 0.30000000000000004. The count runs on
// BigInt, so no step or range size can introduce rounding error. Returns the nearest step, ties up.
function snapToStep (value: number, min: number, max: number, step: number) {
  if (![value, min, max].every(Number.isFinite) || min > max) {
    return Math.min(Math.max(value, min), max)
  }
  // Only min is reachable
  if (step === Infinity) return min
  if (typeof BigInt === 'undefined') {
    const q = (value - min) / step
    const adj = Number.EPSILON * Math.abs(q) * 32
    const index = Math.min(Math.max(Math.round(q + adj), 0), Math.floor((max - min) / step))
    return Math.min(min + step * index, max)
  }
  const decimals = [value, min, max, step].map(toDecimal)
  const scale = Math.max(...decimals.map(decimal => decimal.scale))
  const [v, lo, hi, size] = decimals.map(decimal => decimal.digits * BigInt('1' + '0'.repeat(scale - decimal.scale)))
  const last = (hi - lo) / size
  let index = BigInt(0)
  if (v > lo) {
    index = (v - lo) / size
    if ((v - lo - index * size) * BigInt(2) >= size) index += BigInt(1)
    if (index > last) index = last
  }
  return Number(`${lo + index * size}e-${scale}`)
}

@Component({
  tag: 'taro-slider-core',
  styleUrl: './style/index.scss'
})
export class Slider implements ComponentInterface {
  private sliderInsRef: HTMLDivElement
  private handler: HTMLDivElement

  @Element() el: HTMLElement

  @Prop() min = 0
  @Prop() max = 100
  @Prop() step = 1
  @Prop() disabled = false
  @Prop({ mutable: true, reflect: true }) value: number = 0
  @Prop() activeColor = '#1aad19'
  @Prop() backgroundColor = '#e9e9e9'
  @Prop() blockSize = 28
  @Prop() blockColor = '#ffffff'
  @Prop() showValue = false
  @Prop() name = ''

  @State() totalWidth = 1
  @State() touching = false
  @State() ogX = 0
  @State() touchId: number | null = null
  @State() percent = 0
  @State() ogPercent: number
  @State() isWillLoadCalled = false

  @Watch('value')
  function (value) {
    if (!this.isWillLoadCalled) return
    const { max, min } = this
    if (value !== null) {
      const val = this.handleValueUpdate(value, min, max)
      this.updateByStep(val)
    }
  }

  componentDidLoad () {
    // 在自动化测试时，如果通过 JSX 绑定 touch 事件，
    // 模拟的 touch 事件只会在浏览器的 device mode 下触发，Karma 跑的测试就会跪。
    // 因此改为 didLoad 后 addEventListener 的形式。
    this.handler.addEventListener('touchstart', this.handleTouchStart)
    this.handler.addEventListener('touchmove', this.handleTouchMove)
    this.handler.addEventListener('touchend', this.handleTouchEnd)
  }

  @Event({
    eventName: 'change'
  })
  onChange: EventEmitter

  @Event({
    eventName: 'changing'
  })
  onChanging: EventEmitter

  componentWillLoad () {
    this.isWillLoadCalled = true
    const { value, max, min } = this

    const val = this.handleValueUpdate(value, min, max)
    this.updateByStep(val)
  }

  handleTouchStart = (e: TouchEvent) => {
    if (this.touching || this.disabled) return

    this.touching = true
    this.touchId = e.targetTouches[0].identifier
    this.totalWidth = this.sliderInsRef.clientWidth || 1
    this.ogX = e.targetTouches[0].pageX
    this.ogPercent = this.percent
  }

  handleTouchMove = (e: TouchEvent) => {
    const {
      disabled,
      touching,
      touchId,
      totalWidth,
      max,
      min,
      ogX,
      ogPercent
    } = this
    if (!touching || disabled) return
    if (e.targetTouches[0].identifier !== touchId) return

    // 阻止默认事件
    e.preventDefault()

    const pageX = e.targetTouches[0].pageX
    const diffX = pageX - ogX

    let percent = diffX / totalWidth * 100 + ogPercent
    percent = this.handleValueUpdate(percent, 0, 100)
    const val = min + percent * (max - min) / 100

    this.updateByStep(val)

    this.onChanging.emit({
      detail: e.detail,
      value: this.value
    })
  }

  handleTouchEnd = (e: TouchEvent) => {
    const { disabled, touching } = this
    if (!touching || disabled) return

    if (this.percent !== this.ogPercent) {
      this.onChange.emit({
        detail: e.detail,
        value: this.value
      })
    }

    this.touching = false
    this.touchId = null
    this.ogX = 0
    this.ogPercent = 0
  }

  handleValueUpdate = (e: number, min = this.min, max = this.max) => {
    e = isNaN(e) ? 0 : e
    return Math.max(min, Math.min(e, max))
  }

  // 根据步长 step 修改 value
  updateByStep (value: number) {
    const { max, min, step } = this
    if (step > 0) {
      value = snapToStep(value, min, max, step)
    }

    const percent = (value - min) / (max - min) * 100

    this.value = value
    this.percent = percent
  }

  render () {
    const {
      showValue,
      backgroundColor,
      activeColor,
      blockColor,
      name,
      percent,
      value
    } = this
    let blockSize = this.blockSize

    const innerStyles = { backgroundColor }
    const percentage = percent > 100 ? 100 : percent
    const trackStyles = {
      width: `${percentage}%`,
      backgroundColor: activeColor
    }

    if (blockSize < 12) {
      blockSize = 12
    }
    if (blockSize > 28) {
      blockSize = 28
    }

    const handlerStyles = {
      left: `${percentage}%`,
      width: `${blockSize}px`,
      height: `${blockSize}px`,
      backgroundColor: blockColor,
      marginTop: `-${Math.floor(blockSize / 2)}px`,
      marginLeft: `-${Math.floor(blockSize / 2)}px`
    }
    return (
      <Host class='weui-slider-box'>
        <div class='weui-slider'>
          <div class='weui-slider__inner' style={innerStyles} ref={c => (this.sliderInsRef = c!)}>
            <div style={trackStyles} class='weui-slider__track' />
            <div
              class='weui-slider__handler'
              ref={dom => {
                if (dom) this.handler = dom
              }}
              style={handlerStyles}
            />
            <input type='hidden' name={name} value={value} />
          </div>
        </div>
        {showValue && <div class='weui-slider-box__value'>{value}</div>}
      </Host>
    )
  }
}

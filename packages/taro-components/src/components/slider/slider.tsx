import { Component, h, ComponentInterface, Prop, Event, EventEmitter, State, Watch, Host, Element } from '@stencil/core'

type Position = { value: number, min: number, max: number }
type Drag = { start: number, origin: number, x: number, width: number, previous?: Position }

// Finite numbers as integers at one common decimal scale, from their shortest string forms:
// [1.5, -2e-3] -> { units: ['1500', '-2'], scale: 3 }
function alignDecimals (values: number[]) {
  const parts = values.map(value => {
    const [mantissa, exponent = '0'] = String(value).split('e')
    const [whole, fraction = ''] = mantissa.split('.')
    return { digits: whole + fraction, scale: fraction.length - Number(exponent) }
  })
  const scale = Math.max(0, ...parts.map(part => part.scale))
  const units = parts.map(part => part.digits + '0'.repeat(scale - part.scale))
  return { units, scale }
}

// Only the integer part of the pixel product matters once all step midpoints are
// integers. Carry from right to left instead of scaling pageX by a huge power of ten.
function pixelDelta (drag: Drag, range: number) {
  const whole = (Math.trunc(drag.x) - Math.trunc(drag.origin)) * range
  if (!Number.isSafeInteger(whole)) return NaN
  if (Number.isInteger(drag.x) && Number.isInteger(drag.origin)) return whole
  const { units, scale } = alignDecimals([drag.x, drag.origin])
  const [end, start] = units.map(unit => unit.replace('-', ''))
  let carry = 0
  for (let i = 1; i <= scale; i++) {
    const to = Number(end[end.length - i] || 0) * Math.sign(drag.x)
    const from = Number(start[start.length - i] || 0) * Math.sign(drag.origin)
    const product = (to - from) * range
    const sum = product + carry
    if (!Number.isSafeInteger(product) || !Number.isSafeInteger(sum)) return NaN
    carry = Math.floor(sum / 10)
  }
  return whole + carry
}

function gcd (a: number, b: number): number {
  while (b) { const t = b; b = a % b; a = t }
  return a || 1
}

// Allowed values are min, min + step, min + 2 * step, ... up to max, counted in the decimals the
// numbers are written in, so 3 * 0.1 is 0.3 and not 0.30000000000000004. Returns the nearest step,
// ties up. During a drag the position is start + (x - origin) / width * (max - min), and it is
// compared with the step in integers, so no float product or quotient can move it across a midpoint.
function snapToStep (value: number, min: number, max: number, step: number, drag?: Drag) {
  const clamp = () => Math.min(Math.max(value, min), max)
  if (![value, min, max].every(Number.isFinite) || min > max) return clamp()
  // Only min is reachable
  if (step === Infinity) return min
  const { units, scale } = alignDecimals([drag ? drag.start : value, min, max, step])

  // A changed range maps the thumb fraction from the old range onto the new one. Keep that
  // fraction as numerator and denominator until the midpoint comparison, so 24 / 100 of 99
  // is compared exactly and not as 23.759999999999998.
  const previous = drag?.previous
  const ratio = previous && alignDecimals([previous.value, previous.min, previous.max]).units

  if (typeof BigInt === 'undefined') {
    const [start, lo, hi, size] = units.map(Number)
    const range = hi - lo
    const width = drag ? drag.width : 1
    const [original, lower, upper] = ratio ? ratio.map(Number) : [0, 0, 1]
    // Compare in step units when possible. Keep the original size for the final value.
    const unit = ratio ? gcd(range, size) : 1
    const span = range / unit
    const stepSize = size / unit
    let numerator = start - lo
    let denominator = 1
    if (ratio) {
      const position = original - lower
      const previousRange = upper - lower
      const divisor = gcd(Math.abs(position), previousRange)
      denominator = previousRange / divisor
      // Cancel before multiplying the old position by the new span.
      const common = gcd(span, denominator)
      numerator = (position / divisor) * (span / common)
      denominator /= common
    }
    // pixelDelta floors fractional pixels, so midpoints must be integral after reduction.
    const fractional = drag && (!Number.isInteger(drag.x) || !Number.isInteger(drag.origin))
    const strideUnits = stepSize * width * denominator
    const factor = fractional && strideUnits % 2 ? 2 : 1
    const offset = numerator * width * factor
    const delta = drag ? pixelDelta(drag, span * denominator * factor) : 0
    const distance = Math.max(0, offset + delta)
    const stride = strideUnits * factor
    const exact = [start, lo, hi, size, width, range, offset, delta, distance, stride,
      original, lower, upper, denominator, numerator].every(Number.isSafeInteger)
    // A large pixel product can overflow even if the step grid itself is exact.
    const safeGrid = ratio && [lo, hi, size, range].every(Number.isSafeInteger)
    if (!exact && !safeGrid) {
      const index = Math.min(Math.round((value - min) / step), Math.floor((max - min) / step))
      return Number.isSafeInteger(index) ? Math.min(min + step * Math.max(0, index), max) : clamp()
    }
    const rest = distance % stride
    const nearest = exact
      ? (distance - rest) / stride + Number(rest >= stride - rest)
      : Math.max(0, Math.round((value - min) / step))
    const last = (range - range % size) / size
    return Number(`${lo + Math.min(nearest, last) * size}e-${scale}`)
  }

  const pixels = drag ? alignDecimals([drag.x, drag.origin, drag.width]).units : ['0', '0', '1']
  const [start, lo, hi, size] = units.map(unit => BigInt(unit))
  const [x, origin, width] = pixels.map(unit => BigInt(unit))
  let numerator = start - lo
  let denominator = BigInt(1)
  if (ratio) {
    const [original, lower, upper] = ratio.map(unit => BigInt(unit))
    numerator = (original - lower) * (hi - lo)
    denominator = upper - lower
  }
  const distance = numerator * width + (x - origin) * (hi - lo) * denominator
  if (distance <= BigInt(0)) return min
  const stride = size * width * denominator
  const last = (hi - lo) / size
  let index = distance / stride
  if ((distance % stride) * BigInt(2) >= stride) index += BigInt(1)
  if (index > last) index = last
  return Number(`${lo + index * size}e-${scale}`)
}

@Component({
  tag: 'taro-slider-core',
  styleUrl: './style/index.scss'
})
export class Slider implements ComponentInterface {
  private sliderInsRef: HTMLDivElement
  private handler: HTMLDivElement
  // The value and range the thumb was last positioned with
  private position: Position = { value: 0, min: 0, max: 100 }
  private dragStart: Position = this.position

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
    this.dragStart = this.position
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
    const val = min + (percent / 100) * (max - min)

    // A changed range leaves the thumb where the old range put it, so drag from that fraction.
    const initial = this.dragStart
    const changed = initial.min !== min || initial.max !== max
    const valid = [initial.value, initial.min, initial.max].every(Number.isFinite) && initial.max > initial.min
    const drag = valid ? {
      start: changed ? min : initial.value,
      previous: changed ? initial : undefined,
      origin: ogX,
      x: pageX,
      width: totalWidth
    } : undefined
    this.updateByStep(val, drag)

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
  updateByStep (value: number, drag?: Drag) {
    const { max, min, step } = this
    if (step > 0) {
      value = snapToStep(value, min, max, step, drag)
    }

    const percent = (value - min) / (max - min) * 100

    this.value = value
    // Removing the reflected value attribute leaves the last rendered position intact.
    // A fresh object, so later moves cannot change a saved drag origin.
    this.position = { value, min, max }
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

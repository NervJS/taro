import { Component, h, ComponentInterface, Prop, Event, EventEmitter, State, Watch, Host, Element } from '@stencil/core'

function getDecimals (num: number) {
  const [mantissa, exponent = '0'] = String(num).split('e')
  const fraction = mantissa.split('.')[1] || ''
  return Math.max(0, fraction.length - Number(exponent))
}

// Multiplies by 10 ** digits exactly in decimal by rewriting the exponent: 1.5e-120 -> 1.5e-20
function shiftDecimal (num: number, digits: number) {
  const [mantissa, exponent = '0'] = String(num).split('e')
  return Number(`${mantissa}e${Number(exponent) + digits}`)
}

// Allowed values are min, min + step, min + 2 * step, ... up to max, each rounded to the decimals
// of step and min, since 3 * 0.1 is 0.30000000000000004. Returns the nearest one, ties up.
function snapToStep (value: number, min: number, max: number, step: number) {
  const decimals = Math.max(getDecimals(step), getDecimals(min))
  const stepValue = (index: number) => {
    const stepped = min + step * index
    // toFixed only takes up to 100 digits
    return decimals <= 100 ? Number(stepped.toFixed(decimals)) : stepped
  }
  const fits = (index: number) => {
    const stepped = stepValue(index)
    return Number.isFinite(stepped) && stepped <= max
  }
  // Quotients carry rounding error ((0.3 - 0) / 0.1 is 2.9999999999999996), so each estimate
  // below is corrected once against the step values themselves instead of looping.
  let last = Math.max(Math.round((max - min) / step), 0)
  if (last > 0 && !fits(last)) last -= 1
  let index = Math.floor((value - min) / step)
  if (Number.isFinite(index)) {
    if (stepValue(index) > value) {
      index -= 1
    } else if (stepValue(index + 1) <= value) {
      index += 1
    }
    // Ties go up. (1.25 - 0.3) / 0.1 is 9.499999999999998, so a value within a few ulps of the
    // midpoint (measured on the largest operand, since min = -7.8 leaves noise on -0.75) counts
    // as on it.
    const midpoint = min + step * (index + 0.5)
    const noise = Math.min(Math.max(Math.abs(min), Math.abs(value), Math.abs(midpoint)) * Number.EPSILON * 8, step / 4)
    if (value - midpoint >= -noise) index += 1
    index = Math.min(Math.max(index, 0), last)
  }
  // Ranges too fine to count in safe integers (or overflowing ones) can leave no valid step to
  // snap to. Clamp to the range then.
  return Number.isFinite(index) && fits(index) ? stepValue(index) : Math.min(Math.max(value, min), max)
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
    const val = min + percent * 0.01 * (max - min)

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
      // Past 100 decimals toFixed can't round the steps, so shift every input's decimal point
      // until it can (exact, unlike multiplying), snap, and shift the result back.
      const shift = Math.max(Math.max(getDecimals(step), getDecimals(min)) - 100, 0)
      const shifted = [value, min, max, step].map(num => shiftDecimal(num, shift))
      value = shifted.every(Number.isFinite)
        ? shiftDecimal(snapToStep(shifted[0], shifted[1], shifted[2], shifted[3]), -shift)
        : snapToStep(value, min, max, step)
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

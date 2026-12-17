import { Component, h, ComponentInterface, Prop, Event, EventEmitter, State, Watch, Host, Element } from '@stencil/core'

function getDecimals (num: number) {
  const [mantissa, exponent = '0'] = String(num).split('e')
  const fraction = mantissa.split('.')[1] || ''
  return Math.max(0, fraction.length - Number(exponent))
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
      // Allowed values are min, min + step, min + 2 * step, ... up to max, each rounded to the
      // decimals of step and min, since 3 * 0.1 is 0.30000000000000004. (0.3 - 0) / 0.1 is
      // 2.9999999999999996, so the step count starts from the rounded quotient and drops while that
      // step, rounded the same way as the value, lands past max.
      const decimals = Math.max(getDecimals(step), getDecimals(min))
      // toFixed only takes up to 100 digits
      const stepValue = (index: number) => {
        const stepped = min + step * index
        return decimals <= 100 ? Number(stepped.toFixed(decimals)) : stepped
      }
      const rawSteps = (max - min) / step
      // Guard: when rawSteps exceeds MAX_SAFE_INTEGER (e.g. step=1e-17, range=100 gives 1e19),
      // decrement-by-1 is a no-op in IEEE 754 and the while loop never terminates. For ranges
      // too fine to enumerate safely, clamp directly instead.
      if (!Number.isFinite(rawSteps) || rawSteps > Number.MAX_SAFE_INTEGER) {
        value = Math.min(Math.max(value, min), max)
      } else {
        let steps = Math.max(Math.round(rawSteps), 0)
        // For decimals > 100, toFixed is unavailable; float multiplication noise can nudge
        // stepValue(steps) just above max. Use a relative tolerance to avoid excluding the
        // last valid step.
        const maxBound = decimals <= 100 ? max : max + Math.abs(max) * Number.EPSILON * 32
        while (steps > 0 && stepValue(steps) > maxBound) {
          steps--
        }
        const index = Math.min(Math.max(Math.round((value - min) / step), 0), steps)
        value = stepValue(index)
      }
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

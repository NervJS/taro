import { ComponentType } from 'react'
import { StandardProps } from './common'

interface CustomWrapperProps extends StandardProps {
}

/** custom-wrapper 自定义组件包裹器
 * 当数据更新层级较深时，可用此组件将需要更新的区域包裹起来，这样更新层级将大大减少。
 *
 * 在微信小程序（WebView）中，`CustomWrapper` 是原生自定义组件。受组件隔离限制，外层 [`ScrollView`](/docs/components/viewContainer/scroll-view) 的 `scrollIntoView` 无法通过 `id` 定位到 `CustomWrapper` 内部的节点，即使是第一个子节点。
 *
 * - 要滚动到区块开头，可在 `CustomWrapper` 本身或包裹它的 `View` 上设置 `id="details"`，再将外层 `ScrollView` 的 `scrollIntoView` 设为 `"details"`。
 * - 要滚动到区块内的指定节点，可将 `ScrollView` 移到 `CustomWrapper` 内，让它与目标节点处于同一组件作用域。
 *
 * @classification viewContainer
 * @supported weapp, swan, alipay, tt, jd, qq, h5, harmony_hybrid, ascf
 * @example
 * ```tsx
 * import { Component } from 'react'
 * import { CustomWrapper, View, Text } from '@tarojs/components'
 *
 * export default class C extends Component {
 *   render () {
 *     return (
 *       <View>
 *         <CustomWrapper>
 *            <Text>Hello, world!</Text>
 *         </CustomWrapper>
 *       </View>
 *     )
 *   }
 * }
 * ```
 */
declare const CustomWrapper: ComponentType<CustomWrapperProps>

export { CustomWrapper, CustomWrapperProps }

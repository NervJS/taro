import './style/flow-section.css'

import { View } from '@tarojs/components'
import classNames from 'classnames'
import {
  type CSSProperties,
  type PropsWithChildren,
  Children,
  createElement,
  useMemo,
} from 'react'

import { FlowItemContainer } from './flow-item'
import { Section } from './section'
import { useObservedAttr } from './use-observed-attr'
import { isH5 } from './utils'

import type { FlowSectionProps } from './interface'

export interface _FlowSectionProps extends FlowSectionProps {
  section: Section
}

export function FlowSection({
  children,
  ...props
}: PropsWithChildren<FlowSectionProps>) {
  const {
    id,
    className,
    style,
    section,
    rowGap = 0,
    columnGap = 0,
  } = props as _FlowSectionProps
  const layouted$ = useObservedAttr(section, 'layouted')
  const height$ = useObservedAttr(section, 'height')
  const renderRange$ = useObservedAttr(section, 'renderRange')
  const scrollTop$ = useObservedAttr(section, 'scrollTop')
  const useColumnGapClass = isH5 && !(style && ('gap' in style || 'columnGap' in style))

  const sectionStyle: CSSProperties = useMemo(() => {
    const baseStyle: CSSProperties = {
      ...(useColumnGapClass
        ? { '--taro-water-flow-column-gap': `${columnGap}px` }
        : { display: 'flex', flexDirection: 'row', gap: columnGap }),
      width: '100%',
      height: height$,
      visibility: layouted$ ? 'visible' : 'hidden',
      ...style,
    }

    if (!layouted$) {
      return baseStyle
    }

    return {
      ...baseStyle,
      position: 'absolute',
      top: 0,
      transform: `translate3d(0px, ${scrollTop$}px, 0px)`,
      left: 0,
    }
  }, [height$, style, layouted$, scrollTop$, columnGap, useColumnGapClass])

  const columns = useMemo(() => {
    const childNodes = Children.toArray(children)
    const columnStyle: CSSProperties = {
      position: 'relative',
      display: 'flex',
      flexDirection: 'column',
      gap: rowGap,
      flex: 1,
    }
    /** 已经完成布局计算，使用虚拟滚动 */
    if (layouted$) {
      return renderRange$.map(([startIndex, endIndex], colIndex) => {
        const columnId = `col-${colIndex}`
        return createElement(
          View,
          {
            style: columnStyle,
            id: columnId,
            key: columnId,
          },
          section.columnMap[colIndex]
            .slice(startIndex, endIndex + 1)
            .map((node) => {
              const childNode = childNodes[node.childIndex]
              const columnProps: any = {
                node,
                key: node.id,
              }
              return createElement(FlowItemContainer, columnProps, childNode)
            })
        )
      })
    }

    return section.columnMap.map((column, colIndex) => {
      const columnId = `col-${colIndex}`
      return createElement(
        View,
        { style: columnStyle, id: columnId, key: columnId },
        column.map((node) => {
          const childNode = childNodes[node.childIndex]
          const columnProps: any = {
            node,
            key: node.id,
          }
          return createElement(FlowItemContainer, columnProps, childNode)
        })
      )
    })
  }, [children, layouted$, section.columnMap, renderRange$])

  return createElement(
    View,
    {
      style: sectionStyle,
      className: useColumnGapClass ? classNames('taro-water-flow-section', className) : className,
      id: id ?? section.id,
    },
    columns
  )
}

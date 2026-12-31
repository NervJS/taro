import type { CommonEvent, MapProps } from '../../packages/taro-components/types'

function expectType<T>(_value: T): void {}

export const onRegionChange: NonNullable<MapProps['onRegionChange']> = event => {
  expectType<number>(event.detail.centerLocation.longitude)
  expectType<number>(event.detail.centerLocation.latitude)
  expectType<number>(event.detail.scale)
  expectType<number>(event.detail.rotate)
  expectType<number>(event.detail.skew)
  expectType<number>(event.timeStamp)
  expectType<string>(event.target.id)
  expectType<string>(event.currentTarget.id)
  event.preventDefault()
  event.stopPropagation()

  // @ts-expect-error Region details are not wrapped in a second event.
  event.detail.detail.centerLocation
  // @ts-expect-error Map coordinates are numeric.
  expectType<string>(event.detail.centerLocation.longitude)

  if (event.type === 'begin') {
    expectType<'gesture' | 'update'>(event.causedBy)
    // @ts-expect-error A begin event cannot be caused by dragging.
    expectType<'drag'>(event.causedBy)
  } else {
    expectType<'end'>(event.type)
    expectType<'drag' | 'scale' | 'update'>(event.causedBy)
    // @ts-expect-error An end event cannot be caused by a gesture beginning.
    expectType<'gesture'>(event.causedBy)
  }
}

// Existing handlers that only use the common event remain assignable.
export const commonHandler: NonNullable<MapProps['onRegionChange']> = (event: CommonEvent) => {
  event.stopPropagation()
}

// The named event and detail helpers remain available to consumers.
export function readBegin(event: MapProps.onRegionEventDetail<'begin'>): number {
  const copy: MapProps.onRegionEventDetail<'begin'> = {
    type: event.type,
    causedBy: event.causedBy,
    detail: event.detail
  }
  return copy.detail.centerLocation.longitude
}

// Nearby Map event callbacks keep their existing detail shapes.
export const mapEvents: Pick<MapProps, 'onMarkerTap' | 'onPoiTap' | 'onUpdated' | 'onRegionChange'> = {
  onMarkerTap: event => {
    expectType<number | string>(event.detail.markerId)
    // @ts-expect-error Marker tap details do not contain map region coordinates.
    event.detail.centerLocation
  },
  onPoiTap: event => {
    expectType<string>(event.detail.name)
    expectType<number>(event.detail.longitude)
    expectType<number>(event.detail.latitude)
  },
  onUpdated: event => event.stopPropagation()
}

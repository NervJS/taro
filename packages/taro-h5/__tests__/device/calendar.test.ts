import * as ics from 'ics'

import { addPhoneCalendar, addPhoneRepeatCalendar } from '../../src/api/device/calendar'

jest.mock('ics', () => ({
  createEvent: jest.fn(() => ({ value: 'calendar content' }))
}))

const createEvent = jest.mocked(ics.createEvent)
const createURLDescriptor = Object.getOwnPropertyDescriptor(URL, 'createObjectURL')
const startTime = 1800003600
const endTime = startTime + 60 * 60

function parseUnixTime2Array (time: number, allDay = false) {
  const t = new Date(time * 1000)
  const timeArr = [
    t.getFullYear(),
    t.getMonth() + 1,
    t.getDate(),
  ]
  if (!allDay) {
    timeArr.push(t.getHours(), t.getMinutes())
  }
  return timeArr
}

describe('calendar', () => {
  const createObjectURL = jest.fn(() => 'blob:calendar')

  beforeEach(() => {
    createEvent.mockClear()
    createObjectURL.mockClear()
    jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL })
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  afterAll(() => {
    if (createURLDescriptor) Object.defineProperty(URL, 'createObjectURL', createURLDescriptor)
    else delete (URL as Partial<typeof URL>).createObjectURL
  })

  test('addPhoneCalendar treats startTime and endTime as unix timestamps in seconds', async () => {
    const result = await addPhoneCalendar({
      title: 'seconds',
      startTime,
      endTime: String(endTime),
      alarm: false
    })

    expect(result.errMsg).toBe('addPhoneCalendar:ok')
    expect(createEvent).toHaveBeenCalledWith(expect.objectContaining({
      start: parseUnixTime2Array(startTime),
      end: parseUnixTime2Array(endTime)
    }))
    expect(createObjectURL).toHaveBeenCalledTimes(1)
  })

  test('addPhoneCalendar uses startTime as the default endTime', async () => {
    await addPhoneCalendar({
      title: 'seconds',
      startTime,
      alarm: false
    })

    expect(createEvent).toHaveBeenCalledWith(expect.objectContaining({
      start: parseUnixTime2Array(startTime),
      end: parseUnixTime2Array(startTime)
    }))
  })

  test('addPhoneCalendar keeps allDay events date-only and extends the default end date', async () => {
    await addPhoneCalendar({
      title: 'seconds',
      startTime,
      allDay: true,
      alarm: false
    })

    expect(createEvent).toHaveBeenCalledWith(expect.objectContaining({
      start: parseUnixTime2Array(startTime, true),
      end: parseUnixTime2Array(startTime + 24 * 60 * 60, true)
    }))
  })

  test('addPhoneRepeatCalendar converts timestamps before calculating the repeat count', async () => {
    const result = await addPhoneRepeatCalendar({
      title: 'repeat',
      startTime,
      repeatEndTime: startTime + 31 * 24 * 60 * 60,
      repeatInterval: 'month',
      alarmOffset: 0
    })

    expect(result.errMsg).toBe('addPhoneRepeatCalendar:ok')
    expect(createEvent).toHaveBeenCalledWith(expect.objectContaining({
      start: parseUnixTime2Array(startTime),
      end: parseUnixTime2Array(startTime),
      alarms: [expect.objectContaining({ repeat: 2 })]
    }))
  })

  test('addPhoneRepeatCalendar rejects repeatEndTime before startTime', async () => {
    await expect(addPhoneRepeatCalendar({
      title: 'repeat',
      startTime,
      repeatEndTime: startTime - 1,
      alarm: false
    })).rejects.toEqual({
      errMsg: 'addPhoneRepeatCalendar:fail repeatEndTime must be greater than startTime'
    })
    expect(createEvent).not.toHaveBeenCalled()
  })
})

import * as ics from 'ics'

import { addPhoneCalendar, addPhoneRepeatCalendar } from '../../src/api/device/calendar'

jest.mock('ics', () => ({
  createEvent: jest.fn(() => ({ value: 'calendar content' }))
}))

const createEvent = jest.mocked(ics.createEvent)
const createURLDescriptor = Object.getOwnPropertyDescriptor(URL, 'createObjectURL')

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
      startTime: 1800003600,
      endTime: 1800007200,
      alarm: false
    })

    expect(result.errMsg).toBe('addPhoneCalendar:ok')
    expect(createEvent).toHaveBeenCalledWith(expect.objectContaining({
      start: [2027, 1, 15, 9, 0],
      end: [2027, 1, 15, 10, 0]
    }))
    expect(createObjectURL).toHaveBeenCalledTimes(1)
  })

  test('addPhoneCalendar uses startTime as the default endTime', async () => {
    await addPhoneCalendar({
      title: 'seconds',
      startTime: 1800003600,
      alarm: false
    })

    expect(createEvent).toHaveBeenCalledWith(expect.objectContaining({
      start: [2027, 1, 15, 9, 0],
      end: [2027, 1, 15, 9, 0]
    }))
  })

  test('addPhoneCalendar keeps allDay events date-only and extends the default end date', async () => {
    await addPhoneCalendar({
      title: 'seconds',
      startTime: 1800003600,
      allDay: true,
      alarm: false
    })

    expect(createEvent).toHaveBeenCalledWith(expect.objectContaining({
      start: [2027, 1, 15],
      end: [2027, 1, 16]
    }))
  })

  test('addPhoneRepeatCalendar converts timestamps before calculating the repeat count', async () => {
    const result = await addPhoneRepeatCalendar({
      title: 'repeat',
      startTime: 1800003600,
      repeatEndTime: 1800003600 + 31 * 24 * 60 * 60,
      repeatInterval: 'month',
      alarmOffset: 0
    })

    expect(result.errMsg).toBe('addPhoneRepeatCalendar:ok')
    expect(createEvent).toHaveBeenCalledWith(expect.objectContaining({
      start: [2027, 1, 15, 9, 0],
      end: [2027, 1, 15, 9, 0],
      alarms: [expect.objectContaining({ repeat: 2 })]
    }))
  })

  test('addPhoneRepeatCalendar rejects repeatEndTime before startTime', async () => {
    await expect(addPhoneRepeatCalendar({
      title: 'repeat',
      startTime: 1800003600,
      repeatEndTime: 1800003600 - 1,
      alarm: false
    })).rejects.toEqual({
      errMsg: 'addPhoneRepeatCalendar:fail repeatEndTime must be greater than startTime'
    })
    expect(createEvent).not.toHaveBeenCalled()
  })
})

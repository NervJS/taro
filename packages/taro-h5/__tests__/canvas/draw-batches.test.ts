import { CanvasContext } from '../../src/api/canvas/CanvasContext'

describe('CanvasContext draw batches', () => {
  test('leaves actions added after draw for the next call', async () => {
    const fillRect = jest.fn()
    const canvas = new CanvasContext({}, { fillRect })
    canvas.fillRect(1, 0, 1, 1)
    const first = canvas.draw(true)
    canvas.fillRect(2, 0, 1, 1)
    await first
    expect(fillRect.mock.calls).toEqual([[1, 0, 1, 1]])
    await canvas.draw(true)
    expect(fillRect.mock.calls).toEqual([[1, 0, 1, 1], [2, 0, 1, 1]])
  })

  test('waits for a pending action before clearing and drawing the next batch', async () => {
    const log: string[] = []
    let finish: () => void
    const pending = new Promise<void>(resolve => { finish = resolve })
    const canvas = new CanvasContext({ width: 5, height: 5 }, {
      fillRect: () => {
        log.push('fill')
        return pending
      },
      clearRect: () => log.push('clear'),
      stroke: () => log.push('stroke')
    })
    canvas.fillRect(0, 0, 1, 1)
    const first = canvas.draw(true, () => log.push('first'))
    canvas.stroke()
    const second = canvas.draw(false, () => log.push('second'))
    await Promise.resolve()
    expect(log).toEqual(['fill'])
    finish!()
    await Promise.all([first, second])
    expect(log).toEqual(['fill', 'first', 'clear', 'stroke', 'second'])
  })

  test('continues after a failed batch without replaying it', async () => {
    const fill = jest.fn().mockRejectedValue(new Error('failed'))
    const stroke = jest.fn()
    const canvas = new CanvasContext({}, { fill, stroke })
    canvas.fill()
    const first = canvas.draw(true)
    canvas.stroke()
    const second = canvas.draw(true)
    await expect(first).rejects.toEqual({ errMsg: 'failed' })
    await second
    expect(fill).toHaveBeenCalledTimes(1)
    expect(stroke).toHaveBeenCalledTimes(1)
  })
})

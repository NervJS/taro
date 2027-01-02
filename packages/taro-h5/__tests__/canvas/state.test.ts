import { CanvasContext } from '../../src/api/canvas/CanvasContext'

describe('CanvasContext state', () => {
  test('applies nested save and restore in drawing order', async () => {
    const colors: string[] = []
    const stack: string[] = []
    const ctx = {
      fillStyle: 'black',
      save: jest.fn(() => stack.push(ctx.fillStyle)),
      restore: jest.fn(() => { ctx.fillStyle = stack.pop()! }),
      fillRect: () => colors.push(ctx.fillStyle)
    }
    const canvas = new CanvasContext({}, ctx)

    canvas.save()
    canvas.fillStyle = 'red'
    canvas.save()
    canvas.fillStyle = 'blue'
    canvas.fillRect(0, 0, 1, 1)
    canvas.restore()
    canvas.fillRect(1, 0, 1, 1)
    canvas.restore()
    canvas.fillRect(2, 0, 1, 1)

    expect(ctx.save).not.toHaveBeenCalled()
    expect(ctx.restore).not.toHaveBeenCalled()
    await canvas.draw(true)
    expect(colors).toEqual(['blue', 'red', 'black'])
  })
})

import { describe, expect, it, vi } from 'vitest'
import { createDrivePreview } from '../client/drive-preview.js'
import type { DrivePose, DriveRequest } from '../client/drive-preview.js'

const request = (target: number): DriveRequest => ({ id: 'arm', drive: 0, target, expectedVersion: 42 })
const frame = (applied: number): DrivePose => ({ applied, reached: true, opCount: 42, poses: [], basePoses: [] })

function fixture() {
  const draw = vi.fn()
  const fail = vi.fn()
  const solves: Array<{
    target: number; signal: AbortSignal; resolve: (value: DrivePose) => void; reject: (error: Error) => void
  }> = []
  const preview = createDrivePreview(draw, fail, (input, signal) => new Promise<DrivePose>((resolve, reject) => {
    solves.push({ target: input.target, signal, resolve, reject })
  }))
  return { preview, solves, draw, fail }
}

describe('live slider preview', () => {
  it('keeps one solve in flight and skips obsolete pointer positions without starving the renderer', async () => {
    const { preview, solves, draw } = fixture()
    for (let target = 1; target <= 100; target++) preview.move(request(target))
    expect(solves.map(s => s.target)).toEqual([1])
    solves[0]!.resolve(frame(1))
    await Promise.resolve()
    expect(draw).toHaveBeenCalledWith(frame(1))
    expect(solves.map(s => s.target)).toEqual([1, 100])
    solves[1]!.resolve(frame(100))
    await Promise.resolve()
    expect(draw).toHaveBeenLastCalledWith(frame(100))
  })

  it('never paints a late response after release, cancellation or a new gesture', async () => {
    const { preview, solves, draw, fail } = fixture()
    preview.move(request(1))
    preview.move(request(2))
    preview.cancel()
    expect(solves[0]!.signal.aborted).toBe(true)
    preview.move(request(-1))
    solves[0]!.resolve(frame(1))
    solves[1]!.resolve(frame(-1))
    await Promise.resolve()
    expect(solves.map(s => s.target)).toEqual([1, -1])
    expect(draw).toHaveBeenCalledExactlyOnceWith(frame(-1))
    expect(fail).not.toHaveBeenCalled()
  })

  it('reports a failed final frame and resumes on the next move', async () => {
    const { preview, solves, draw, fail } = fixture()
    preview.move(request(1))
    solves[0]!.reject(new Error('unreachable'))
    await Promise.resolve()
    expect(fail).toHaveBeenCalledTimes(1)
    preview.move(request(0))
    solves[1]!.resolve(frame(0))
    await Promise.resolve()
    expect(draw).toHaveBeenCalledExactlyOnceWith(frame(0))
  })
})

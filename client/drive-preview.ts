import type { AssemblyMotion } from './viewport.js'

export interface DrivePose extends AssemblyMotion {
  opCount: number
  applied: number
  reached: boolean
}

export interface DriveRequest {
  id: string
  drive: number
  target: number
  expectedVersion: number
}

async function fetchPose(request: DriveRequest, signal: AbortSignal): Promise<DrivePose> {
  const response = await fetch('/dsh-cad/space/ansatz/pose', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(request),
    signal,
  })
  const data = await response.json() as DrivePose & { error?: string }
  if (!response.ok || !data.reached) throw new Error(data.error ?? '未到达目标')
  if (data.opCount !== request.expectedVersion) throw new Error('文档已更新，请重新拖动')
  return data
}

/** Never queue the full pointer path. Draw each solved frame while the next
 * solve catches up, dropping intermediate input events even on slow linkages. */
export function createDrivePreview(
  draw: (pose: DrivePose) => void,
  fail: (error: unknown) => void,
  solve = fetchPose,
) {
  let current: AbortController | undefined
  let next: DriveRequest | undefined
  async function pump(): Promise<void> {
    if (current || !next) return
    const request = next
    next = undefined
    const controller = new AbortController()
    current = controller
    try {
      const pose = await solve(request, controller.signal)
      if (current === controller) draw(pose)
    } catch (error) {
      if (current === controller && !next) fail(error)
    } finally {
      if (current === controller) {
        current = undefined
        if (next) void pump()
      }
    }
  }
  return {
    move(request: DriveRequest) {
      next = request
      void pump()
    },
    cancel() {
      next = undefined
      current?.abort()
      current = undefined
    },
  }
}

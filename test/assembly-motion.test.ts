import { describe, expect, it } from 'vitest'
import { BufferAttribute, BufferGeometry, LineSegments, Matrix4, Mesh, MeshStandardMaterial, Vector3 } from 'three'
import { applyAssemblyMotion } from '../client/assembly-motion.js'
import type { AssemblyPose } from '../client/assembly-motion.js'
import { composeAssemblyMeshes } from '../src/modeling/assembly.js'

const base: AssemblyPose = { instanceId: 'a1', translate: [8, -4, 11], rotate: [12, 90, -47] }
const target: AssemblyPose = { instanceId: 'a1', translate: [-7, 9, 5], rotate: [78, -23, 36] }

function compose(pose: AssemblyPose) {
  const body = {
    name: 'arm', indices: new Uint32Array([0, 1, 2]),
    positions: new Float32Array([0, 0, 3, 2, 0, 3, 2, 1, 3]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
  }
  return composeAssemblyMeshes(new Map([['b1', body]]), [{ ...pose, bodyId: 'b1', name: 'arm' }])[0]!
}

describe('live assembly motion', () => {
  it('matches the committed XYZ placement on a previously rotated mesh and its overlays', () => {
    const baked = compose(base)
    const expected = compose(target)
    const vertices = baked.positions.slice()
    const geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(baked.positions, 3))
    const mesh = new Mesh(geometry, new MeshStandardMaterial({ emissive: 0x4d6bfe }))
    const edges = new LineSegments()
    mesh.add(edges)
    for (let i = 0; i < 50; i++) {
      applyAssemblyMotion([mesh], { basePoses: [base], poses: [{ ...target, translate: [i, 0, 0] }] })
    }
    applyAssemblyMotion([mesh], { basePoses: [base], poses: [target] })
    mesh.updateMatrixWorld()
    for (let i = 0; i < vertices.length; i += 3) {
      const point = new Vector3().fromArray(vertices, i).applyMatrix4(mesh.matrixWorld)
      const normal = new Vector3().fromArray(baked.normals!, i).transformDirection(mesh.matrixWorld)
      expect(point.distanceTo(new Vector3().fromArray(expected.positions, i))).toBeLessThan(2e-6)
      expect(normal.distanceTo(new Vector3().fromArray(expected.normals!, i))).toBeLessThan(1e-6)
    }
    expect(edges.matrixWorld.equals(mesh.matrixWorld)).toBe(true)
    expect(mesh.material.emissive.getHex()).toBe(0x4d6bfe)
    expect(mesh.geometry).toBe(geometry)
    expect(baked.positions).toEqual(vertices)
    applyAssemblyMotion([mesh], null)
    expect(mesh.matrix.equals(new Matrix4())).toBe(true)
  })

  it('matches targets by instance ID and keeps hidden bodies hidden', () => {
    const second = { ...base, instanceId: 'a2' }
    const arm = new Mesh()
    const hidden = new Mesh()
    hidden.visible = false
    applyAssemblyMotion([arm, hidden], { basePoses: [base, second], poses: [second, target] })
    expect(arm.position.length()).toBeGreaterThan(1)
    expect(hidden.position.length()).toBeLessThan(1e-10)
    expect(hidden.visible).toBe(false)
  })

  it('clears a stale preview on a mismatched or nonfinite frame', () => {
    const mesh = new Mesh()
    for (const poses of [[], [{ ...target, instanceId: 'missing' }], [{ ...target, rotate: [0, NaN, 0] }]] as AssemblyPose[][]) {
      applyAssemblyMotion([mesh], { basePoses: [base], poses: [target] })
      applyAssemblyMotion([mesh], { basePoses: [base], poses })
      expect(mesh.matrix.equals(new Matrix4())).toBe(true)
    }
  })
})

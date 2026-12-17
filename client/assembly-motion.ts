import { Euler, Matrix4 } from 'three'
import type { Object3D } from 'three'

export interface AssemblyPose {
  instanceId: string
  translate: [number, number, number]
  rotate: [number, number, number]
}

export interface AssemblyMotion {
  /** Placements baked into the binary scene, in composed mesh order. */
  basePoses: AssemblyPose[]
  /** Absolute target placements, matched by instance id. */
  poses: AssemblyPose[]
}

function validPose(pose: AssemblyPose): boolean {
  return pose.translate.length === 3 && pose.translate.every(Number.isFinite)
    && pose.rotate.length === 3 && pose.rotate.every(Number.isFinite)
}

/**
 * The server bakes each original placement into vertex positions and normals.
 * Apply target · inverse(original) on the mesh so edges, selection overlays
 * and picking all move together. Every frame starts from the baked placement.
 */
export function applyAssemblyMotion(meshes: readonly Object3D[], motion: AssemblyMotion | null): void {
  const targets = new Map(motion?.poses.map(pose => [pose.instanceId, pose]))
  const base = motion?.basePoses
  if (!base || base.length !== meshes.length || motion.poses.length !== meshes.length ||
      targets.size !== meshes.length || new Set(base.map(p => p.instanceId)).size !== meshes.length ||
      base.some(p => !targets.has(p.instanceId) || !validPose(p)) || !motion.poses.every(validPose)) {
    for (const mesh of meshes) {
      mesh.position.set(0, 0, 0)
      mesh.quaternion.identity()
      mesh.updateMatrix()
    }
    return
  }
  const euler = new Euler()
  const radians = Math.PI / 180
  const placement = (matrix: Matrix4, { rotate: [x, y, z], translate }: AssemblyPose): Matrix4 =>
    matrix.makeRotationFromEuler(euler.set(x * radians, y * radians, z * radians, 'XYZ')).setPosition(...translate)
  const inverse = new Matrix4()
  const delta = new Matrix4()
  for (const [index, original] of base.entries()) {
    const mesh = meshes[index]!
    const target = targets.get(original.instanceId)!
    placement(delta, target).multiply(placement(inverse, original).invert())
    mesh.position.setFromMatrixPosition(delta)
    mesh.quaternion.setFromRotationMatrix(delta)
    mesh.updateMatrix()
  }
}

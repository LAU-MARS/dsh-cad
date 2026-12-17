/** End-to-end checks for committed placements, using the real worker and Ansatz WASM. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createModelTools } from '../src/tools/cad-model.js'
import { DocumentRegistry } from '../src/modeling/registry.js'
import { BinarySceneStore } from '../src/modeling/bin-store.js'
import { SceneStore } from '../src/store.js'
import type { AssemblyInstance } from '../src/modeling/client.js'

const origin = { x: 0, y: 0, z: 0 }
const axis = { origin, direction: { x: 0, y: 0, z: 1 } }
const axial = { a: 1, b: 2, a_axis: axis, b_axis: axis }
const fixed = { id: 9001, kind: { type: 'fixed', a: 1 } }
type RunTool = (name: string, args?: Record<string, unknown>) => Promise<Record<string, unknown>>

describe('Ansatz document tools', () => {
  let workspace: string
  let run: RunTool
  let entities: Array<{ id: number; instance: string }>

  beforeEach(async () => {
    workspace = await mkdtemp(path.join(tmpdir(), 'dsh-cad-ansatz-'))
    const tools = createModelTools({
      workspaceRoot: workspace,
      registry: new DocumentRegistry(workspace),
      store: new BinarySceneStore(workspace),
      sceneStore: new SceneStore(workspace),
      ensureSceneRoute: () => null,
    })
    run = async (name, args = {}) => {
      const tool = tools.find((entry) => entry.name === name)!
      return tool.execute(args as never, { agent: { id: 'ansatz' } } as never) as Promise<Record<string, unknown>>
    }
    const { bodyId } = await run('cad_create_prim', { kind: 'box', dx: 10, dy: 10, dz: 10 })
    entities = []
    for (const id of [1, 2, 3]) {
      const { instanceId } = await run('cad_assembly_insert', { bodyId })
      entities.push({ id, instance: String(instanceId) })
    }
  })

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true })
  })

  it('solves native constraints and sweeps a geared pair with the requested ratio', async () => {
    await run('cad_constraint', { entities, constraints: [
      fixed,
      { id: 101, kind: { type: 'revolute', ...axial } },
      { id: 102, kind: { type: 'revolute', ...axial, b: 3 } },
      { id: 201, kind: { type: 'transmission', joint_a: 101, joint_b: 102, ratio: -0.5 } },
    ] })
    const solved = await run('cad_solve')
    expect(solved).toMatchObject({
      outcome: 'converged', dofRemaining: 1, conflicts: 0,
      diagnostics: { joints: [{ constraint_id: 101 }, { constraint_id: 102 }] },
    })
    const motion = await run('cad_motion', { constraintId: 101, from: 0, to: Math.PI / 2, frames: 3 })
    expect(motion).toMatchObject({ converged: 3, applied: 3 })
    const { instances } = await run('cad_assembly_info')
    const angles = (instances as AssemblyInstance[]).map((entry) => entry.rotate[2])
    expect(angles[1]).toBeCloseTo(90, 5)
    expect(angles[2]).toBeCloseTo(-45, 5)
  })

  it('does not record inconsistent or nonconverged poses from either tool', async () => {
    const distance = { id: 3, type: 'distance', a: 1, b: 2, value: 1 }
    const declared = await run('cad_constraint', { entities: entities.slice(0, 2), constraints: [
      fixed,
      { id: 1, type: 'coaxial', ...axial },
      { id: 2, type: 'spherical', a: 1, b: 2, a_point: { x: 1, y: 0, z: 0 }, b_point: origin },
      distance,
    ] })
    const before = await run('cad_assembly_info')
    expect(await run('cad_solve')).toMatchObject({ outcome: 'not_converged', applied: 0, version: declared.version })
    const sweep = await run('cad_motion', { constraintId: 3, from: 1, to: -1, frames: 2 })
    expect(sweep).toMatchObject({ applied: 0, converged: 0, version: declared.version })
    expect(sweep.table).toContain('not_converged')
    expect(sweep.table).toContain('inconsistent')
    const conflict = await run('cad_constraint', { entities: entities.slice(0, 2), constraints: [fixed, { ...distance, value: -1 }] })
    expect(await run('cad_solve')).toMatchObject({ outcome: 'inconsistent', conflicts: 1, applied: 0, version: conflict.version })
    expect((await run('cad_assembly_info')).instances).toEqual(before.instances)
  })

  it('keeps the last successful dimension target when a later target fails', async () => {
    await run('cad_assembly_move', { instanceId: entities[1]!.instance, at: [1, 0, 0] })
    await run('cad_constraint', { entities: entities.slice(0, 2), constraints: [
      fixed, { id: 3, type: 'distance', a: 1, b: 2, value: 1 },
    ] })
    const motion = await run('cad_motion', { constraintId: 3, from: 4, to: -1, frames: 2 })
    expect(motion).toMatchObject({ converged: 1, applied: 2 })
    const { instances } = await run('cad_assembly_info')
    expect((instances as AssemblyInstance[])[1]!.translate[0]).toBeCloseTo(4, 6)
  })

  it('leaves a locked cylindrical slide untouched even if the stop report itself converged', async () => {
    const declared = await run('cad_constraint', { entities: entities.slice(0, 2), constraints: [
      fixed, { id: 1, type: 'revolute', ...axial }, { id: 2, type: 'cylindrical', ...axial },
    ] })
    const sweep = await run('cad_motion', { constraintId: 2, coordinate: 'slide', from: 1, to: 2, frames: 2 })
    expect(sweep).toMatchObject({ applied: 0, converged: 0, version: declared.version })
    expect(sweep.table).toContain('locked_coordinate')
  })
})

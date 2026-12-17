/**
 * Ansatz constraint-solver integration: the wasm bridge (package resolution,
 * solve + error envelope), the Euler-degrees ↔ axis-angle-radians pose
 * conversions, solver-model building from assembly instances, and the worker
 * ops (constraints persistence + assembly_list).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import path from 'node:path'
import { runModelOp } from '../src/modeling/client.js'
import { ansatzAvailable, createMotionSession, resolveAnsatzWasmDir, solveModel } from '../src/modeling/ansatz-bridge.js'
import { buildSolverModel, createIdAssigner, instanceToRigid3, normalizeConstraintModel, rigid3ToInstance } from '../src/modeling/constraints.js'
import type { AssemblyInstance } from '../src/modeling/client.js'

const ansatzReady = ansatzAvailable()

const instance = (id: string, translate: [number, number, number], rotate: [number, number, number]): AssemblyInstance =>
  ({ instanceId: id, bodyId: 'b1', name: id, translate, rotate })

describe('ansatz bridge', () => {
  it('resolves the wasm solver from the npm dependency (no Rust toolchain, no native binary)', () => {
    // `ansatz-wasm` is a declared dependency, so installing dsh-cad is enough;
    // its absence would silently disable the constraint tools.
    const dir = resolveAnsatzWasmDir()
    expect(dir).not.toBeNull()
    expect(dir!.split(path.sep).join('/')).toContain('node_modules/ansatz-wasm')
    expect(ansatzAvailable()).toBe(true)
  })

  it('solves the supported point-distance case with full diagnostics', async () => {
    if (!ansatzReady) throw new Error('Ansatz wasm solver not found — npm install ansatz-wasm first')
    const report = await solveModel({
      entities: [{ id: 0, geometry: { type: 'point2', x: 0, y: 0 } }],
      constraints: [{ id: 0, kind: { type: 'distance', a: 0, b: null, value: 10 } }],
    })
    expect(report.outcome).toBe('converged')
    const solved = report.entities[0]!.geometry as { x: number; y: number }
    expect(solved.x).toBeCloseTo(10, 6)
    expect(solved.y).toBeCloseTo(0, 6)
    const diagnostics = report.diagnostics
    expect(diagnostics.dof_remaining).toBe(1)
    expect(diagnostics.dof_total).toBe(2)
    expect(diagnostics.suggestions.length).toBeGreaterThan(0)
  })

  it('surfaces the solver tool-error envelope as a thrown Error', async () => {
    if (!ansatzReady) throw new Error('Ansatz wasm solver not found')
    await expect(solveModel({
      entities: [
        { id: 0, geometry: { type: 'point2', x: 0, y: 0 } },
        { id: 1, geometry: { type: 'point2', x: 1, y: 1 } },
      ],
      constraints: [{ id: 0, kind: { type: 'distance', a: 0, b: 1, value: 10 } }],
    })).rejects.toThrow(/unsupported_constraint/)
  })

  it('tracks helical turns and distinguishes a stopped target from a converged pose', () => {
    const axis = { origin: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: 1 } }
    const model = buildSolverModel({
      entities: [{ id: 1, instance: 'a1' }, { id: 2, instance: 'a2' }],
      constraints: [
        { id: 9001, kind: { type: 'fixed', a: 1 } },
        { id: 1, kind: { type: 'helical', a: 1, b: 2, a_axis: axis, b_axis: axis, lead: 3 } },
      ],
    }, [instance('a1', [0, 0, 0], [0, 0, 0]), instance('a2', [0, 0, 0], [0, 0, 0])])
    const session = createMotionSession({ model, limits: [{ joint_id: 1, coordinate: 'slide', min: 0, max: 7 }] })
    try {
      const turn = session.driveCoordinate(1, 'rotation', 4 * Math.PI)
      expect(turn).toMatchObject({ ok: true, result: { reached: true, report: { outcome: 'converged' } } })
      expect(session.coordinateValue(1, 'slide').result).toBeCloseTo(6, 8)
      const stopped = session.driveCoordinate(1, 'slide', 10)
      expect(stopped).toMatchObject({ ok: true, result: { reached: false, stopped: 'joint_limit', report: { outcome: 'converged' } } })
    } finally {
      session.free()
    }
  })
})

describe('pose conversions (Euler degrees ↔ axis-angle radians)', () => {
  const DEG = Math.PI / 180
  /** Local euler(XYZ, deg)→quaternion for equivalence checks (|q1·q2| ≈ 1). */
  const quat = (rx: number, ry: number, rz: number): number[] => {
    const cx = Math.cos((rx * DEG) / 2), sx = Math.sin((rx * DEG) / 2)
    const cy = Math.cos((ry * DEG) / 2), sy = Math.sin((ry * DEG) / 2)
    const cz = Math.cos((rz * DEG) / 2), sz = Math.sin((rz * DEG) / 2)
    return [sx * cy * cz + cx * sy * sz, cx * sy * cz - sx * cy * sz, cx * cy * sz + sx * sy * cz, cx * cy * cz - sx * sy * sz]
  }

  const roundTrip = (rotate: [number, number, number]): void => {
    const pose = instanceToRigid3(instance('i', [10, 20, 30], rotate))
    expect([pose.translation.x, pose.translation.y, pose.translation.z]).toEqual([10, 20, 30])
    const back = rigid3ToInstance(pose)
    expect(back.translate).toEqual([10, 20, 30])
    // Euler values may wrap (±180° / gimbal); the ROTATION must survive —
    // compare quaternions of the input Euler and the recovered one.
    const a = quat(rotate[0], rotate[1], rotate[2])
    const [ax, ay, az] = pose.rotation.vector
    const b = quat(...rigid3ToInstance({ translation: { x: 0, y: 0, z: 0 }, rotation: { vector: [ax, ay, az] } }).rotate)
    const dot = Math.abs(a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]! + a[3]! * b[3]!)
    expect(dot).toBeCloseTo(1, 9)
  }

  it('round-trips identity, principal axes, and composite rotations', () => {
    roundTrip([0, 0, 0])
    roundTrip([0, 0, 90])
    roundTrip([90, 0, 0])
    roundTrip([0, 90, 0])
    roundTrip([25, 90, 45])
    roundTrip([-30, -90, 70])
    roundTrip([30, 45, 60])
    roundTrip([-120, 0, 200])
  })

  it('represents a 90° Z rotation as a π-length axis-vector on +Z', () => {
    const pose = instanceToRigid3(instance('i', [0, 0, 0], [0, 0, 90]))
    const [ax, ay, az] = pose.rotation.vector
    expect(Math.hypot(ax, ay, az)).toBeCloseTo(Math.PI / 2, 9)
    expect(az).toBeGreaterThan(0.99)
    expect(ax).toBeCloseTo(0, 9)
    expect(ay).toBeCloseTo(0, 9)
  })
})

describe('solver-model building', () => {
  it('maps instance-bound entities to live rigid3 poses', () => {
    const model = buildSolverModel(
      {
        entities: [{ id: 0, instance: 'a1' }, { id: 1, geometry: { type: 'point2', x: 1, y: 2 } }],
        constraints: [],
      },
      [instance('a1', [5, 0, 0], [0, 0, 0])],
    )
    expect(model.entities[0]!.geometry).toEqual({ type: 'rigid3', pose: { translation: { x: 5, y: 0, z: 0 }, rotation: { vector: [0, 0, 0] } } })
    expect(model.entities[1]!.geometry).toEqual({ type: 'point2', x: 1, y: 2 })
  })

  it('rejects entities bound to unknown instances', () => {
    expect(() => buildSolverModel({ entities: [{ id: 0, instance: 'nope' }], constraints: [] }, [])).toThrow(/unknown assembly instance/)
  })
})

describe('constraint-model id normalization (issue #8)', () => {
  it('aliases string-label ids to free integers — the exact #8 call now solves', async () => {
    if (!ansatzReady) throw new Error('Ansatz wasm solver not found')
    // #8 repro shape: entities=[{"id":"iA","instance":"a3"}] used to store
    // Number("iA") = NaN → JSON null → "invalid type: null, expected u32".
    const model = normalizeConstraintModel([{ id: 'iA', instance: 'a3' }], [])
    expect(model.entities[0]!.id).toBe(0)
    const solverInput = buildSolverModel(model, [instance('a3', [0, 0, 0], [0, 0, 0])])
    const report = await solveModel(solverInput)
    expect(report.outcome).toBe('converged')
    expect(report.diagnostics.dof_remaining).toBe(6)
  })

  it('resolves constraint refs through the alias table and accepts numeric strings', () => {
    const model = normalizeConstraintModel(
      [
        { id: 'iA', geometry: { type: 'point2', x: 0, y: 0 } },
        { id: '3', geometry: { type: 'point2', x: 1, y: 1 } },
        { id: 'iB', geometry: { type: 'point2', x: 2, y: 2 } },
      ],
      [{ id: 'coincident-label', type: 'coincident', a: 'iA', b: 'iB', value: 10 }],
    )
    expect(model.entities.map((entity) => entity.id)).toEqual([0, 3, 1])
    expect(model.constraints[0]!.kind).toEqual({ type: 'coincident', a: 0, b: 1, value: 10 })
  })

  it('rejects malformed ids and refs with precise messages', () => {
    expect(() => normalizeConstraintModel([{ id: 1.5 }], [])).toThrow(/entity id must be a non-negative integer/)
    expect(() => normalizeConstraintModel([{ id: -1 }], [])).toThrow(/entity id must be a non-negative integer/)
    expect(() => normalizeConstraintModel([{ id: 'iA' }, { id: 'iA' }], [])).toThrow(/duplicate entity id "iA"/)
    expect(() => normalizeConstraintModel([{ id: 0 }], [{ type: 'distance', a: 'zz', b: null, value: 5 }])).toThrow(/declared label, got "zz"/)
    expect(() => normalizeConstraintModel([{ id: 0 }], [{ type: 'distance', a: 7, b: null, value: 5 }])).toThrow(/unknown entity id 7/)
    expect(() => normalizeConstraintModel([{ id: 2 ** 32 }], [])).toThrow(/entity id/)
    expect(() => normalizeConstraintModel([], [{ type: 'transmission', joint_a: 45 }])).toThrow(/unknown constraint id 45/)
  })

  it('resolves forward transmission links in the constraint namespace, including native nested entries', () => {
    const model = normalizeConstraintModel(
      [{ id: 'base' }, { id: 'body' }],
      [
        { id: 'mesh', type: 'transmission', joint_a: 'pinion', joint_b: '0', ratio: -0.5 },
        { id: 'pinion', kind: { type: 'revolute', a: 'base', b: 'body' } },
        { id: 0, type: 'revolute', a: 'base', b: 'body' },
      ],
    )
    expect(model.constraints[0]).toEqual({ id: 1, kind: { type: 'transmission', joint_a: 2, joint_b: 0, ratio: -0.5 } })
    expect(model.constraints[1]).toEqual({ id: 2, kind: { type: 'revolute', a: 0, b: 1 } })
  })

  it('createIdAssigner auto-fills missing ids around taken integers', () => {
    const ids = createIdAssigner('entity')
    expect(ids.claim(5, 'entities[0]')).toBe(5)
    expect(ids.claim(undefined, 'entities[1]')).toBe(0)
    expect(ids.claim('iA', 'entities[2]')).toBe(1)
    expect(ids.ref('iA', 'constraints[0].a')).toBe(1)
    expect(() => ids.claim(5, 'entities[3]')).toThrow(/duplicate entity id 5/)
  })

  it('guards pre-v0.15.2 persisted models (NaN→null ids, string refs) at build time', () => {
    expect(() => buildSolverModel({ entities: [{ id: null as never, instance: 'a3' }], constraints: [] }, [])).toThrow(/re-declare/)
    expect(() => buildSolverModel(
      { entities: [{ id: 0, geometry: { type: 'point2', x: 0, y: 0 } }], constraints: [{ id: 0, kind: { type: 'coincident', a: 'iA' as never, b: 0 } }] },
      [],
    )).toThrow(/non-numeric a ref/)
  })
})

describe('worker ops: constraints + assembly_list', () => {
  beforeEach(async () => {
    await runModelOp({ kind: 'reset' })
  })

  afterEach(async () => {
    await runModelOp({ kind: 'reset' })
  })

  it('stores the constraint model and lists it back via replay-safe ops', async () => {
    const stored = await runModelOp({
      kind: 'constraints',
      model: {
        entities: [{ id: 0, geometry: { type: 'point2', x: 0, y: 0 } }],
        constraints: [{ id: 0, kind: { type: 'distance', a: 0, b: null, value: 10 } }],
      },
    })
    expect(stored).toMatchObject({ stored: true, entities: 1, constraints: 1 })
  })

  it('assembly_list returns every placed instance', async () => {
    await runModelOp({ kind: 'create_prim', bodyId: 'b1', prim: 'box', params: { dx: 10, dy: 10, dz: 10 } })
    await runModelOp({ kind: 'assembly_insert', instanceId: 'a1', bodyId: 'b1' })
    await runModelOp({ kind: 'assembly_insert', instanceId: 'a2', bodyId: 'b1', translate: [50, 0, 0], rotate: [0, 0, 90] })
    const list = await runModelOp({ kind: 'assembly_list' })
    expect(list.instances).toHaveLength(2)
    const a2 = list.instances!.find((entry) => entry.instanceId === 'a2')!
    expect(a2.translate).toEqual([50, 0, 0])
    expect(a2.rotate).toEqual([0, 0, 90])
  })
})

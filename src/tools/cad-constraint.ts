/**
 * The constraint tool family over the Ansatz solver:
 * - `cad_constraint`  — declare the constraint model (entities + constraints,
 *   persisted in the document op log); instance-bound entities track assembly
 *   placements live at solve time;
 * - `cad_solve`       — solve, report the solver's diagnostics (DOF,
 *   residuals, suggestions — verbatim for the LLM), and write solved rigid3
 *   poses back onto assembly instances (scene refreshes);
 * - `cad_motion`      — kinematic sweep: drive one constraint's value from
 *   `from` to `to` over N frames, solve every frame, apply the last
 *   successful placement, and return the motion table.
 *
 * Numeric dimensions use separate solves. Joint sweeps share a MotionSession
 * so revolute phase, transmission coupling and branch selection are continuous.
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { runModelOp } from '../modeling/client.js'
import type { ModelOp, OpResult } from '../modeling/client.js'
import { createMotionSession, solveModel } from '../modeling/ansatz-bridge.js'
import type { Diagnostics, Entity, TrackedEnvelope } from 'ansatz-wasm/types/ansatz.js'
import {
  buildSolverModel,
  normalizeConstraintModel,
  rigid3ToInstance,
  solvedRigid3s,
} from '../modeling/constraints.js'
import type { ConstraintModel } from '../modeling/constraints.js'
import type { ModelDocument } from '../modeling/document.js'
import type { BinMeshData } from '../modeling/bin-format.js'
import type { ModelToolDeps } from './cad-model.js'

/**
 * State shared with createModelTools. The active document is read through
 * `getDocument()` (multi-document sessions swap it per call), and
 * `resolveDoc(exec)` binds the calling session's document + replays it —
 * the multi-document successor of the old restoreOnce.
 */
export interface ConstraintToolCtx {
  deps: ModelToolDeps
  getDocument(): ModelDocument
  meshCache: Map<string, BinMeshData>
  constraintState: { model: ConstraintModel | null; lastSuggestions: string[] }
  resolveDoc(exec: unknown): Promise<void>
  syncAssembly(op: ModelOp, result: OpResult, filePath?: string): Promise<Record<string, unknown>>
  assemblyMetaOf(value: Record<string, unknown>): Record<string, unknown>
}

/** Body/triangle counts shared by every tool's output. */
function docCounts(ctx: ConstraintToolCtx): { bodies: number; triangles: number } {
  const meshes = [...ctx.meshCache.values()]
  return {
    bodies: meshes.length,
    triangles: meshes.reduce((sum, mesh) => sum + mesh.indices.length / 3, 0),
  }
}

function sceneUrl(ctx: ConstraintToolCtx): Record<string, unknown> {
  const base = ctx.deps.ensureSceneRoute()
  if (base === null) return {}
  return { sceneUrl: `${base.replace('/scene', '/bin')}/asm-${ctx.getDocument().doc.docId}?v=${ctx.getDocument().doc.version}` }
}

/** Only call this for a converged solve or a reached tracking target. */
function instancePoses(model: ConstraintModel, entities: Entity[]) {
  const solved = solvedRigid3s(entities)
  return model.entities.flatMap(({ id, instance }) => {
    if (instance === undefined) return []
    const pose = solved.get(id)
    if (pose === undefined) throw new Error(`missing solved pose for instance ${instance}`)
    return [{ instance, ...rigid3ToInstance(pose) }]
  })
}

/** Write accepted placements through the op log for replay and scene refresh. */
async function applyPoses(ctx: ConstraintToolCtx, poses: ReturnType<typeof instancePoses>): Promise<number> {
  for (const pose of poses) {
    const op: ModelOp = { kind: 'assembly_transform', instanceId: pose.instance, translate: pose.translate, rotate: pose.rotate }
    const result = await runModelOp(op)
    await ctx.syncAssembly(op, result)
  }
  return poses.length
}

async function solveAndApply(ctx: ConstraintToolCtx) {
  const model = ctx.constraintState.model
  if (model === null) throw new Error('no constraint model yet — declare one with cad_constraint first')
  const { instances = [] } = await runModelOp({ kind: 'assembly_list' })
  const report = await solveModel(buildSolverModel(model, instances))
  // ok=true also covers inconsistent/not_converged. Their poses are diagnostic.
  const applied = report.outcome === 'converged' ? await applyPoses(ctx, instancePoses(model, report.entities)) : 0
  return { report, applied, instances: instances.length }
}

interface SweepFrame {
  outcome: string
  entities?: Entity[]
}

/**
 * Revolute/prismatic use the scalar drive API. Multi-coordinate joints need
 * explicit channels, even when the channel names overlap the scalar drives.
 */
function sweepDriver(input: ReturnType<typeof buildSolverModel>, id: number, coordinate?: string) {
  const driver = input.constraints.find((entry) => entry.id === id)
  if (!driver) throw new Error(`unknown constraint id: ${id}`)
  const type = String(driver.kind.type)
  if ((type === 'distance' || type === 'angle') && typeof driver.kind.value === 'number') {
    if (coordinate !== undefined) throw new Error(`constraint ${id} is a dimension without a joint coordinate`)
    // Copy the varied dimension once. The live constraint model must stay intact.
    const varied = { ...driver.kind }
    const constraints = input.constraints.map((entry) => entry === driver ? { ...entry, kind: varied } : entry)
    return {
      async step(value: number): Promise<SweepFrame> {
        varied.value = value
        const report = await solveModel({ ...input, constraints })
        return { outcome: report.outcome, entities: report.outcome === 'converged' ? report.entities : undefined }
      },
      free: () => {},
    }
  }

  const scalar = type === 'revolute' || type === 'prismatic'
  const channels: Record<string, string[]> = {
    revolute: ['rotation'], prismatic: ['slide'], helical: ['rotation', 'slide'],
    cylindrical: ['rotation', 'slide'], spherical: ['rx', 'ry', 'rz'], mate: ['u', 'v', 'rotation'],
  }
  const allowed = channels[type]
  if (!Array.isArray(allowed)) throw new Error(`constraint ${id} (${type}) has no numeric value or joint coordinate to drive`)
  const channel = coordinate ?? allowed[0]!
  if (!allowed.includes(channel)) throw new Error(`constraint ${id} (${type}) needs coordinate ${allowed.join('/')}`)
  const session = createMotionSession({ model: input })
  return {
    async step(value: number): Promise<SweepFrame> {
      const envelope: TrackedEnvelope = scalar ? session.drive(id, value) : session.driveCoordinate(id, channel, value)
      if (!envelope.ok) throw new Error(envelope.error.message)
      const { reached, stopped, report } = envelope.result
      // Stopped motion can return a converged intermediate pose, not the requested frame.
      if (!reached) return { outcome: stopped ?? 'stopped' }
      return { outcome: report.outcome, entities: report.outcome === 'converged' ? report.entities : undefined }
    },
    free: () => session.free(),
  }
}

export function createConstraintTools(ctx: ConstraintToolCtx): ToolDefinition[] {
  const cadConstraint = defineTool({
    name: 'cad_constraint',
    description:
      'Declare an Ansatz assembly constraint model (mm, radians), persisted with the document. Use cad_solve for poses and diagnostics, cad_motion for a sweep. ' +
      '3D: fixed, mate, coaxial, distance, angle, revolute, prismatic, cylindrical, helical, spherical, transmission. 2D: point2 distance to the origin.',
    parameters: {
      entities: {
        type: 'array',
        description: 'Entities: {id, instance} for a live assembly instance or {id, geometry} for a literal point2 or rigid3. An id may be a u32 or a string alias.',
        items: { type: 'json', description: 'One entity object.' },
      },
      constraints: {
        type: 'array',
        description: 'Flat {id?, type, ...} or native {id, kind: {type, ...}, label?}. a/b reference entities. Axial joints take a_axis/b_axis ({origin, direction} in local {x,y,z}); helical requires signed lead per turn. Revolute/prismatic accept drive. Transmission takes joint_a/joint_b (two revolute constraint ids or labels) and ratio.',
        items: { type: 'json', description: 'One constraint object.' },
      },
      clear: { type: 'boolean', description: 'Clear the stored constraint model.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          entities: { type: 'number', required: true, description: 'Stored entity count.' },
          constraints: { type: 'number', required: true, description: 'Stored constraint count.' },
          viewId: { type: 'string', description: 'Assembly scene viewId.' },
          instances: { type: 'number', description: 'Assembly instance count.' },
          cleared: { type: 'boolean', description: 'True when the model was cleared.' },
          bodies: { type: 'number', required: true, description: 'Bodies in the document.' },
          triangles: { type: 'number', required: true, description: 'Document triangle count.' },
          version: { type: 'number', required: true, description: 'Document version.' },
          sceneUrl: { type: 'string', description: 'Versioned assembly scene URL (web compositions).' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: `约束模型: ${String(value.entities)} 实体 · ${String(value.constraints)} 约束 (version ${String(value.version)})` }],
      presentationMeta: (_args, value) => ctx.assemblyMetaOf(value as unknown as Record<string, unknown>) as never,
    },
    isConcurrencySafe: () => false,
    async execute(args, exec: unknown) {
      await ctx.resolveDoc(exec)
      let model: ConstraintModel | null = null
      let cleared = false
      if (args.clear === true) {
        model = { entities: [], constraints: [] }
        cleared = true
      } else {
        const entities = (args.entities ?? []) as Array<Record<string, unknown>>
        const constraints = (args.constraints ?? []) as Array<Record<string, unknown>>
        if (entities.length === 0) throw new Error('entities must list at least one entity (or pass clear: true)')
        model = normalizeConstraintModel(entities, constraints)
      }
      const op: ModelOp = { kind: 'constraints', model }
      const result = await runModelOp(op)
      ctx.constraintState.model = model
      const syncValue = await ctx.syncAssembly(op, result)
      const value: Record<string, unknown> = {
        entities: model.entities.length,
        constraints: model.constraints.length,
        viewId: `asm-${ctx.getDocument().doc.docId}`,
        instances: Number(syncValue.instances ?? 0),
        ...docCounts(ctx),
        version: ctx.getDocument().doc.version,
        ...(cleared ? { cleared } : {}),
        ...sceneUrl(ctx),
      }
      return value as never
    },
    presentCall: () => ({ card: 'generic', title: '约束模型', kind: 'other' }),
    presentResult: () => ({ card: 'generic', title: '约束模型' }),
  }) as unknown as ToolDefinition

  const cadSolve = defineTool({
    name: 'cad_solve',
    description:
      'Solve with Ansatz. Only converged results update assembly instance poses. A converged assembly can retain free motion. ' +
      'Returns diagnostics including DOF, joint variables, residuals, conflicts, redundant constraints and suggestions.',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          outcome: { type: 'string', required: true, description: 'converged | inconsistent | not_converged.' },
          diagnostics: { type: 'json', description: 'Full Ansatz diagnostics, including joints, conflicts and per-constraint residuals.' },
          conflicts: { type: 'number', description: 'Proven conflict group count.' },
          viewId: { type: 'string', description: 'Assembly scene viewId.' },
          instances: { type: 'number', description: 'Assembly instance count.' },
          dofRemaining: { type: 'number', description: 'Degrees of freedom left unsolved.' },
          dofTotal: { type: 'number', description: 'Total degrees of freedom.' },
          maxResidual: { type: 'number', description: 'Largest constraint residual.' },
          redundant: { type: 'number', description: 'Redundant constraint count.' },
          suggestions: { type: 'number', description: 'Suggestion count (full text in the render).' },
          applied: { type: 'number', required: true, description: 'Instance placements applied.' },
          bodies: { type: 'number', required: true, description: 'Bodies in the document.' },
          triangles: { type: 'number', required: true, description: 'Document triangle count.' },
          version: { type: 'number', required: true, description: 'Document version.' },
          sceneUrl: { type: 'string', description: 'Versioned assembly scene URL (web compositions).' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: renderSolve(value as unknown as Record<string, unknown>, ctx.constraintState.model, ctx.constraintState.lastSuggestions) }],
      presentationMeta: (_args, value) => ctx.assemblyMetaOf(value as unknown as Record<string, unknown>) as never,
    },
    isConcurrencySafe: () => false,
    async execute(_args, exec: unknown) {
      await ctx.resolveDoc(exec)
      const { report, applied, instances } = await solveAndApply(ctx)
      const diagnostics = report.diagnostics
      // The solver's own suggestion texts — the load-bearing LLM diagnostics.
      const suggestionText = (diagnostics.suggestions ?? [])
        .map((suggestion) => suggestion.human_message ?? suggestion.action ?? '')
        .filter((text) => text !== '')
      const value: Record<string, unknown> = {
        outcome: report.outcome,
        diagnostics,
        conflicts: diagnostics.conflicts?.length ?? 0,
        applied,
        viewId: `asm-${ctx.getDocument().doc.docId}`,
        instances,
        ...docCounts(ctx),
        version: ctx.getDocument().doc.version,
        ...(diagnostics.dof_remaining !== undefined ? { dofRemaining: diagnostics.dof_remaining } : {}),
        ...(diagnostics.dof_total !== undefined ? { dofTotal: diagnostics.dof_total } : {}),
        ...(diagnostics.max_residual?.residual !== undefined ? { maxResidual: diagnostics.max_residual.residual } : {}),
        ...(Array.isArray(diagnostics.redundant_constraints) ? { redundant: diagnostics.redundant_constraints.length } : {}),
        ...(suggestionText.length > 0 ? { suggestions: suggestionText.length } : {}),
        ...sceneUrl(ctx),
      }
      ctx.constraintState.lastSuggestions = suggestionText
      return value as never
    },
    presentCall: () => ({ card: 'generic', title: '约束求解', kind: 'other' }),
    presentResult: () => ({ card: 'generic', title: '约束求解' }),
  }) as unknown as ToolDefinition

  const cadMotion = defineTool({
    name: 'cad_motion',
    description:
      'Sweep a dimension or joint across N targets in mm or radians. Joint targets share a continuous Ansatz session. ' +
      'Returns per-frame outcomes and applies only the last converged frame that reached its target.',
    parameters: {
      constraintId: { type: 'number', required: true, description: 'Id of a distance/angle dimension, joint or mate. To move a transmission, drive a referenced revolute joint.' },
      coordinate: { type: 'string', description: 'Omit for dimensions, revolute and prismatic. Helical/cylindrical: rotation or slide. Spherical: rx, ry, rz. Mate: u, v, rotation. First listed channel is the default.' },
      from: { type: 'number', required: true, description: 'Driver start value (mm or radians).' },
      to: { type: 'number', required: true, description: 'Driver end value.' },
      frames: { type: 'number', description: 'Frame count (default 8, min 2).' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          frames: { type: 'number', required: true, description: 'Frames solved.' },
          viewId: { type: 'string', description: 'Assembly scene viewId.' },
          instances: { type: 'number', description: 'Assembly instance count.' },
          converged: { type: 'number', required: true, description: 'Frames that converged.' },
          applied: { type: 'number', required: true, description: 'Placements applied from the last successful frame.' },
          bodies: { type: 'number', required: true, description: 'Bodies in the document.' },
          triangles: { type: 'number', required: true, description: 'Document triangle count.' },
          version: { type: 'number', required: true, description: 'Document version.' },
          table: { type: 'string', description: 'Per-frame motion table (value, outcome, poses).' },
          sceneUrl: { type: 'string', description: 'Versioned assembly scene URL (web compositions).' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: String(value.table ?? '') }],
      presentationMeta: (_args, value) => ctx.assemblyMetaOf(value as unknown as Record<string, unknown>) as never,
    },
    isConcurrencySafe: () => false,
    async execute(args, exec: unknown) {
      await ctx.resolveDoc(exec)
      const model = ctx.constraintState.model
      if (model === null) throw new Error('no constraint model yet — declare one with cad_constraint first')
      const frameCount = Math.max(2, Math.trunc(args.frames ?? 8))
      if (![args.from, args.to, frameCount].every(Number.isFinite)) throw new Error('motion range and frames must be finite')
      const list = await runModelOp({ kind: 'assembly_list' })
      const solverInput = buildSolverModel(model, list.instances ?? [])
      const driver = sweepDriver(solverInput, args.constraintId, args.coordinate)
      const table: string[] = []
      let converged = 0
      let lastGood: ReturnType<typeof instancePoses> = []
      try {
        for (let frame = 0; frame < frameCount; frame++) {
          const value = args.from + ((args.to - args.from) * frame) / (frameCount - 1)
          const prefix = `frame ${frame}: value=${value.toFixed(3)}`
          try {
            const result = await driver.step(value)
            if (result.entities) {
              lastGood = instancePoses(model, result.entities)
              converged++
            }
            table.push(`${prefix} ${result.outcome} · ${result.entities ? lastGood.length : 0} poses`)
          } catch (error) {
            table.push(`${prefix} ✗ ${error instanceof Error ? error.message.slice(0, 120) : String(error)}`)
          }
        }
      } finally {
        driver.free()
      }
      const applied = await applyPoses(ctx, lastGood)
      const value: Record<string, unknown> = {
        frames: frameCount,
        converged,
        applied,
        viewId: `asm-${ctx.getDocument().doc.docId}`,
        instances: list.instances?.length ?? 0,
        ...docCounts(ctx),
        version: ctx.getDocument().doc.version,
        table: [`运动扫描: driver=约束${args.constraintId} ${args.from} → ${args.to} (${frameCount} 帧)`, ...table].join('\n'),
        ...sceneUrl(ctx),
      }
      return value as never
    },
    presentCall: (args) => ({ card: 'generic', title: `运动扫描 ${String(args.constraintId ?? '')}`.trim(), kind: 'other' }),
    presentResult: () => ({ card: 'generic', title: '运动扫描' }),
  }) as unknown as ToolDefinition

  return [cadConstraint, cadSolve, cadMotion]
}

function renderSolve(value: Record<string, unknown>, model: ConstraintModel | null, suggestions: string[]): string {
  const lines = [
    `求解: ${String(value.outcome)} · DOF 剩余 ${String(value.dofRemaining ?? '?')}/${String(value.dofTotal ?? '?')} · 最大残差 ${String(value.maxResidual ?? '?')} · 应用 ${String(value.applied)} 个位姿`,
  ]
  if (model !== null && model.constraints.length > 0) {
    lines.push(`模型: ${model.entities.length} 实体 · ${model.constraints.length} 约束 (${model.constraints.map((c) => `#${c.id} ${String(c.kind.type)}`).join(', ')})`)
  }
  const diagnostics = value.diagnostics as Diagnostics | undefined
  for (const group of diagnostics?.conflicts ?? []) lines.push(group.human_message)
  for (const joint of diagnostics?.joints ?? []) lines.push(joint.human_message)
  for (const suggestion of suggestions.slice(0, 4)) lines.push(`建议: ${suggestion}`)
  return lines.join('\n')
}

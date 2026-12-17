/** Import the native history, then use the dataset's independent, zero-based
 * motion trials to position its instances without replaying the solids per edit. */
import { isDcPrtDocument } from '../feature_script/dc_prt.js'
import { getAnsatzDemo, getAnsatzFile } from './ansatz-catalog.js'
import type { AnsatzDemo } from './ansatz-catalog.js'
import { createMotionSession, solveModel } from './ansatz-bridge.js'
import { composeAssemblyMeshes, foldAssemblyState } from './assembly.js'
import type { BinHeader, BinMeshData } from './bin-format.js'
import type { BinarySceneStore } from './bin-store.js'
import { replayModelOp, runModelOp, withWorkerLock } from './client.js'
import type { AssemblyInstance, ModelOp } from './client.js'
import { buildSolverModel, rigid3ToInstance, solvedRigid3s } from './constraints.js'
import { explodeOffsets } from './joints.js'
import type { DocumentRegistry } from './registry.js'

interface Dependencies {
  registry: DocumentRegistry
  workspaceRoot: string
  store: BinarySceneStore
}

// Never allow a downloaded history to execute file-based operations.
const operations = new Set(['create_prim', 'extrude_profile', 'boolean', 'transform', 'assembly_insert', 'constraints'])

async function loadHistory(root: string, demo: AnsatzDemo) {
  const cad: unknown = JSON.parse((await getAnsatzFile(root, demo, 'cad')).toString('utf8'))
  if (!isDcPrtDocument(cad) || cad.docId !== demo.id || cad.header.version !== 1 ||
      cad.header.units !== 'mm' || cad.header.upAxis !== 'Z' ||
      cad.bodies.length !== demo.parts || cad.features.length > 4096 ||
      cad.features.some(op => !operations.has(op.kind))) {
    throw new Error('Invalid or unsupported Ansatz assembly history: ' + demo.id)
  }
  const bodyNames = Object.fromEntries(cad.bodies.map(b => [b.bodyId, b.name ?? b.bodyId]))
  const state = foldAssemblyState(cad.features, bodyNames)
  const { entities, instances, constraints } = state
  if (instances.length !== demo.parts || entities.length !== demo.parts ||
      constraints.length !== demo.constraints || state.liveBodyIds.size !== demo.parts ||
      new Set(entities.map(e => e.instance)).size !== demo.parts ||
      new Set(entities.map(e => e.id)).size !== demo.parts ||
      instances.some(i => !state.liveBodyIds.has(i.bodyId) || !Object.hasOwn(bodyNames, i.bodyId)
        || !entities.some(e => e.instance === i.instanceId))) {
    throw new Error('Invalid Ansatz part or constraint bindings: ' + demo.id)
  }
  return { ops: cad.features, bodyNames, state }
}

// One immutable part mesh set per workspace. A new model displaces the old one.
// Only used under the worker lock, never populated from user-edited documents.
const recent = new WeakMap<BinarySceneStore, { hash: string; meshes: Map<string, BinMeshData> }>()

/** After a restart, the document's part scene is already in body space.
 * Only use it for an unmodified reference history and an exact DCB1 layout.
 * Missing or inconsistent mirrors fall back to native geometry replay. */
async function retainedMeshes(store: BinarySceneStore, docId: string, ref: Reference) {
  const hit = recent.get(store)
  if (hit?.hash === ref.demo.files.cad.sha256) return hit.meshes
  const buffer = (await store.get(docId))?.buffer
  if (!buffer || buffer.length < 8 || buffer.toString('ascii', 0, 4) !== 'DCB1') return
  try {
    let offset = 8 + buffer.readUInt32LE(4)
    if (offset > buffer.length || offset % 8 !== 0) return
    const header: BinHeader = JSON.parse(buffer.toString('utf8', 8, offset).replace(/\0+$/, ''))
    const ids = [...ref.state.liveBodyIds] // insertion order, as in tessellate_all
    if (header.units !== 'mm' || header.meshes.length !== ids.length) return
    const meshes = new Map<string, BinMeshData>()
    let triangles = 0
    const start = offset
    for (const [i, bodyId] of ids.entries()) {
      const m = header.meshes[i]!
      if (m.name !== ref.bodyNames[bodyId] || m.mode || m.posOffset !== offset - start ||
          !Number.isSafeInteger(m.vertexCount) || m.vertexCount <= 0 || m.posBytes !== 12 * m.vertexCount ||
          !Number.isSafeInteger(m.triangleCount) || m.triangleCount <= 0 || m.idxBytes !== 12 * m.triangleCount) return
      if (offset + m.posBytes + (m.nrmBytes ?? 0) + m.idxBytes > buffer.length) return
      const positions = new Float32Array(buffer.buffer, buffer.byteOffset + offset, m.posBytes / 4)
      offset += m.posBytes
      let normals: Float32Array | undefined
      if (m.nrmOffset !== undefined || m.nrmBytes !== undefined) {
        if (m.nrmOffset !== offset - start || m.nrmBytes !== m.posBytes) return
        normals = new Float32Array(buffer.buffer, buffer.byteOffset + offset, m.nrmBytes / 4)
        offset += m.nrmBytes
      }
      if (m.idxOffset !== offset - start) return
      const indices = new Uint32Array(buffer.buffer, buffer.byteOffset + offset, m.idxBytes / 4)
      if (indices.some(idx => idx >= m.vertexCount)) return
      offset += m.idxBytes
      triangles += m.triangleCount
      meshes.set(bodyId, { name: m.name, positions, normals, indices })
    }
    if (offset === buffer.length && triangles === ref.demo.triangles) return meshes
  } catch { /* invalid header or misaligned payload */ }
}

async function geometry(store: BinarySceneStore, demo: AnsatzDemo, ops: ModelOp[]) {
  const hash = demo.files.cad.sha256
  const hit = recent.get(store)
  if (hit?.hash === hash) return hit.meshes
  await runModelOp({ kind: 'reset' })
  for (const op of ops) await replayModelOp(op)
  const result = await runModelOp({ kind: 'tessellate_all' })
  const meshes = new Map((result.meshes ?? []).map(m => [m.bodyId, m]))
  if (meshes.size !== demo.parts || [...meshes.values()].some(m => !m.indices.length)) {
    throw new Error('Incomplete geometry for ' + demo.id)
  }
  recent.set(store, { hash, meshes })
  return meshes
}

function compose(meshes: Map<string, BinMeshData>, state: ReturnType<typeof foldAssemblyState>) {
  const offsets = explodeOffsets(meshes, state.instances, state.explode)
  const assembly = composeAssemblyMeshes(meshes, state.instances, offsets)
  if (assembly.length !== state.instances.length) throw new Error('Missing assembly bodies')
  return { assembly, triangles: assembly.reduce((n, mesh) => n + mesh.indices.length / 3, 0) }
}

export async function importAnsatzAssembly(deps: Dependencies, id: string, folderId?: string | null) {
  const demo = await getAnsatzDemo(deps.workspaceRoot, id, true)
  const { ops, bodyNames, state } = await loadHistory(deps.workspaceRoot, demo)
  const report = await solveModel(buildSolverModel(state, state.instances))
  if (report.outcome !== 'converged') throw new Error('Initial assembly solve failed: ' + report.outcome)
  return withWorkerLock(async () => {
    const meshes = await geometry(deps.store, demo, ops)
    const { assembly, triangles } = compose(meshes, state)
    // Only publish a document once its complete history has replayed successfully.
    const { meta } = await deps.registry.importDoc(demo.title, { version: ops.length, ops, bodyNames },
      { sourceKind: 'dcprt', ansatzId: demo.id, folderId })
    await deps.store.publish(meta.id, [...meshes.values()])
    await deps.store.publish('asm-' + meta.id, assembly)
    return { meta, demo, triangles }
  })
}

/** The v1 catalog provides the travel limits. The verified native document
 * already contains the solver model and the entity → instance mapping.
 * The integration check compares both with the published reference files. */
export function buildAnsatzMotion(demo: AnsatzDemo, state: ReturnType<typeof foldAssemblyState>) {
  const model = buildSolverModel(state, state.instances)
  const limits = demo.drives.map(({ joint_id, coordinate, named, min, max }) => {
    if (!model.constraints.some(c => c.id === joint_id)) throw new Error('示例驱动所引用的关节不存在')
    return { joint_id, ...(named ? { coordinate } : {}), min, max }
  })
  const parts = state.entities.map(({ id, instance }) => {
    const bound = state.instances.find(i => i.instanceId === instance)
    if (!bound) throw new Error('找不到驱动刚体对应的装配实例')
    return { id, instance: bound.instanceId, bodyId: bound.bodyId }
  })
  return { tracking: { model, limits }, parts }
}

type Reference = Awaited<ReturnType<typeof loadReference>>
type Motion = ReturnType<typeof createMotionSession>
type Pose = Pick<AssemblyInstance, 'instanceId' | 'translate' | 'rotate'>

async function loadReference(root: string, id: string) {
  const demo = await getAnsatzDemo(root, id, true)
  const history = await loadHistory(root, demo)
  const { tracking, parts } = buildAnsatzMotion(demo, history.state)
  const entityIds = new Map(parts.map(p => [p.instance, p.id]))
  return { ...history, demo, tracking, entityIds }
}

function checkVersion(version: number, expected?: number) {
  if (expected !== undefined && expected !== version) {
    throw new Error('装配文档已更新，请刷新后重新拖动')
  }
}

async function checkedDocument(registry: DocumentRegistry, docId: string, ref: Reference, expected?: number) {
  const document = await registry.open(docId)
  if (!document) throw new Error('装配文档已不存在')
  await document.restore()
  const doc = document.doc
  checkVersion(doc.version, expected)
  // Compare the persisted representation (JSON normalizes -0 to 0).
  if (doc.docId !== docId || JSON.stringify(doc.ops.slice(0, ref.ops.length)) !== JSON.stringify(ref.ops) ||
      doc.ops.slice(ref.ops.length).some(op => !['assembly_transform', 'assembly_explode', 'volume', 'drawing', 'export', 'export_assembly'].includes(op.kind))) {
    throw new Error('装配结构或约束已修改，请用 cad_motion 驱动当前模型，或重新导入示例')
  }
  return document
}

function solvePose(ref: Reference, index: number, target: number, session: Motion) {
  const d = ref.demo.drives[index]!
  const env = d.named ? session.driveCoordinate(d.joint_id, d.coordinate, target) : session.drive(d.joint_id, target)
  if (!env.ok) throw new Error(env.error.message)
  const { report, applied, reached, stopped } = env.result
  if (!reached || report.outcome !== 'converged' || !Number.isFinite(applied)) {
    throw new Error('未到达目标，文档未修改（' + (stopped ?? report.outcome) + '）')
  }
  const poses = solvedRigid3s(report.entities)
  const instances = ref.state.instances.map(instance => {
    const pose = poses.get(ref.entityIds.get(instance.instanceId)!)
    if (!pose) throw new Error('Missing pose for ' + instance.instanceId)
    const placement = rigid3ToInstance(pose)
    if (![...placement.translate, ...placement.rotate].every(Number.isFinite)) throw new Error('Invalid assembly pose')
    return { ...instance, ...placement }
  })
  return { instances, applied: Number(applied) }
}

// At most one short-lived preview tracker per workspace. No document, worker,
// or scene mutations during a drag. A commit always solves independently.
interface Preview {
  docId: string
  version: number
  drive: number
  ref: Reference
  session: Motion
  target: number
  timer: NodeJS.Timeout
}
const previews = new WeakMap<BinarySceneStore, Preview>()

function discardPreview(store: BinarySceneStore) {
  const old = previews.get(store)
  if (!old) return
  previews.delete(store)
  clearTimeout(old.timer)
  old.session.free()
}

async function prepareDrive(deps: Dependencies, docId: string, drive: number, target: number, expected?: number) {
  const meta = await deps.registry.resolve(docId)
  if (!meta?.ansatzId || meta.id !== docId) throw new Error('请选择已导入的 Ansatz 示例装配')
  checkVersion(meta.opCount, expected)
  const previous = previews.get(deps.store)
  const ref = previous?.docId === docId && previous.version === meta.opCount && previous.ref.demo.id === meta.ansatzId
    ? previous.ref : await loadReference(deps.workspaceRoot, meta.ansatzId)
  const d = ref.demo.drives[drive]
  if (!Number.isInteger(drive) || !d || !Number.isFinite(target) || target < d.min || target > d.max) {
    throw new Error('驱动编号或目标值超出示例范围')
  }
  return { meta, ref }
}

function previewStep(store: BinarySceneStore, docId: string, version: number, ref: Reference, drive: number, target: number) {
  const previous = previews.get(store)
  if (previous?.ref === ref && previous.version === version && previous.drive === drive &&
      Math.abs(previous.target - target) < Math.abs(target)) {
    try {
      const result = solvePose(ref, drive, target, previous.session)
      previous.target = result.applied
      previous.timer.refresh()
      return result
    } catch { /* Retry a difficult step from the verified initial pose. */ }
  }
  discardPreview(store)
  const session = createMotionSession(ref.tracking)
  try {
    const result = solvePose(ref, drive, target, session)
    const timer = setTimeout(() => discardPreview(store), 3_000).unref()
    previews.set(store, { docId, version, ref, drive, target: result.applied, session, timer })
    return result
  } catch (error) {
    session.free()
    throw error
  }
}

export async function previewAnsatzPose(deps: Dependencies, docId: string, drive: number, target: number, expectedVersion?: number) {
  const { meta, ref } = await prepareDrive(deps, docId, drive, target, expectedVersion)
  const { doc } = await checkedDocument(deps.registry, docId, ref, expectedVersion)
  const base = foldAssemblyState(doc.ops, doc.bodyNames)
  const meshes = base.explode ? await retainedMeshes(deps.store, docId, ref) : undefined
  if (base.explode && !meshes) throw new Error('爆炸视图缺少零件网格，请先收拢装配再拖动')
  // Meshes are already baked at the saved pose. Both lists use exactly the
  // same order and display offsets as composeAssemblyMeshes.
  function display(instances: AssemblyInstance[]): Pose[] {
    const offsets = meshes && explodeOffsets(meshes, instances, base.explode)
    return instances.map(({ instanceId, translate, rotate }) => {
      const offset = offsets?.get(instanceId)
      if (offset) translate = [translate[0] + offset[0], translate[1] + offset[1], translate[2] + offset[2]]
      return { instanceId, translate, rotate }
    })
  }
  checkVersion(meta.opCount, doc.version)
  const { instances, applied } = previewStep(deps.store, docId, doc.version, ref, drive, target)
  return { applied, reached: true, opCount: doc.version, basePoses: display(base.instances), poses: display(instances) }
}

export async function driveAnsatzAssembly(deps: Dependencies, docId: string, drive: number, target: number, expectedVersion?: number) {
  const { meta, ref } = await prepareDrive(deps, docId, drive, target, expectedVersion)
  if (previews.get(deps.store)?.docId === docId) discardPreview(deps.store)
  const session = createMotionSession(ref.tracking)
  let solved: ReturnType<typeof solvePose>
  try {
    solved = solvePose(ref, drive, target, session)
  } finally {
    session.free()
  }
  return withWorkerLock(async () => {
    const document = await checkedDocument(deps.registry, docId, ref, expectedVersion)
    const meshes = await retainedMeshes(deps.store, docId, ref) ?? await geometry(deps.store, ref.demo, ref.ops)
    const doc = document.doc
    for (const { instanceId, rotate, translate } of solved.instances) {
      doc.ops.push({ kind: 'assembly_transform', instanceId, rotate, translate })
    }
    doc.version += solved.instances.length
    const { assembly, triangles } = compose(meshes, foldAssemblyState(doc.ops, doc.bodyNames))
    await document.save()
    await deps.registry.touch(docId, { opCount: doc.version, ansatzDrive: { index: drive, target: solved.applied } })
    await deps.store.publish('asm-' + docId, assembly)
    return { meta, demo: ref.demo, triangles, applied: solved.applied, reached: true }
  })
}

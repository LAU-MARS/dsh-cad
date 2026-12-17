/** Offline route integration. Only the dataset HTTP origin is mocked. */
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerSpaceRoutes } from '../src/space-routes.js'
import { registerAssemblyRoute, registerBinRoute } from '../src/routes.js'
import type { SceneRoute } from '../src/routes.js'
import { BinarySceneStore } from '../src/modeling/bin-store.js'
import type { BinHeader } from '../src/modeling/bin-format.js'
import { DocumentRegistry } from '../src/modeling/registry.js'
import { SceneStore } from '../src/store.js'
import { foldAssemblyState } from '../src/modeling/assembly.js'
import { runModelOp, workerResetEpoch } from '../src/modeling/client.js'
import { createModelTools } from '../src/tools/cad-model.js'

const base = 'https://www.modelscope.cn/datasets/hikane6/ansatz-assembly/resolve/master/'
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64')
const prefix = '/dsh-cad/space/'

function header(data: Buffer): BinHeader {
  expect(data.toString('ascii', 0, 4)).toBe('DCB1')
  return JSON.parse(data.toString('utf8', 8, 8 + data.readUInt32LE(4)).replace(/\0+$/, ''))
}

// A fixed block and an asymmetric handle. One quarter turn advances 1 mm.
function dataset(mismatch = false) {
  const files = new Map<string, Buffer>()
  const origin = { x: 0, y: 0, z: 0 }
  const axis = { origin, direction: { x: 0, y: 0, z: 1 } }
  const bodies = [{ bodyId: 'b1', name: '座' }, { bodyId: 'b2', name: '柄' }]
  const parts = [{ id: 1, instance: 'a1', bodyId: 'b1' }, { id: 2, instance: 'a2', bodyId: 'b2' }]
  const joint = mismatch ? 999 : 7
  const drives = [{ joint_id: joint, coordinate: 'rotation', named: true, cli: joint + '.rotation', min: -Math.PI, max: Math.PI, unit: 'rad' }]
  const constraints = [
    { id: 6, kind: { type: 'fixed', a: 1 } },
    { id: 7, kind: { type: 'helical', a: 1, b: 2, a_axis: axis, b_axis: axis, lead: 4 } },
  ]
  const features = [
    { kind: 'create_prim', prim: 'box', ...bodies[0], params: { dx: 2, dy: 2, dz: 1, at: [0, 0, -1] } },
    { kind: 'create_prim', prim: 'box', ...bodies[1], params: { dx: 3, dy: 1, dz: 2, at: [2, 0, 0] } },
    ...parts.map((p, i) => ({ kind: 'assembly_insert', ...bodies[i], instanceId: p.instance })),
    { kind: 'constraints', model: { entities: parts.map(({ id, instance }) => ({ id, instance })), constraints } },
  ]
  const tracking = { model: {
    entities: parts.map(({ id }) => ({ id, geometry: { type: 'rigid3', pose: { translation: origin, rotation: { vector: [0, 0, 0] } } } })),
    constraints,
  } }
  function item(id: string, unsafe = false) {
    const file = (name: string, value: unknown) => {
      const bytes = Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value))
      const remote = `demos/${id}/${name}`
      files.set(base + remote, bytes)
      return { path: remote, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
    }
    const cad = {
      header: { format: 'dcprt', version: 1, units: 'mm', upAxis: 'Z' }, docId: id,
      bodies,
      features: unsafe ? [...features, { kind: 'import_step', path: 'external.step' }] : features,
    }
    return {
      id, title: '旋柄', description: '螺旋副', group: 'screw', parts: 2, constraints: 2, kinds: ['fixed', 'helical'],
      frames: 12, triangles: 24, dof: 1, drives,
      files: {
        cad: file(id + '.dcprt', cad), preview: file('preview.png', png), tracking: file('tracking.json', tracking),
        metadata: file('demo.json', { id, parts, drives }), step: file(id + '.step', {}), validation: file('validation.json', {}),
      },
    }
  }
  files.set(base + 'index.json', Buffer.from(JSON.stringify({
    schemaVersion: 1, solver: 'ansatz-wasm@0.5.0', baseUrl: base, units: 'mm', upAxis: 'Z', angle: 'rad',
    groups: { screw: '进给' }, items: [item('handle'), item('unsafe', true)],
  })))
  const request = vi.fn(async (url: string) => {
    const bytes = files.get(url)
    if (!bytes) throw new Error('Unexpected URL: ' + url)
    return new Response(new Uint8Array(bytes))
  })
  vi.stubGlobal('fetch', request)
  return request
}

let workspace: string
const stores: BinarySceneStore[] = []

function routes() {
  const registry = new DocumentRegistry(workspace)
  const binStore = new BinarySceneStore(workspace)
  const sceneStore = new SceneStore(workspace)
  stores.push(binStore)
  const entries: SceneRoute[] = []
  const server = { register(route: SceneRoute) { entries.push(route); return () => {} } }
  registerSpaceRoutes({
    server, registry, binStore, sceneStore, workspaceRoot: workspace, ensureSceneRoute: () => '/dsh-cad/scene',
    binStoreHas: id => binStore.has(id), sceneStoreHas: id => sceneStore.has(id),
  })
  registerAssemblyRoute(server, registry)
  registerBinRoute(server, binStore)

  async function call(route: string, data?: object, expected = 200) {
    const url = route.startsWith('/') ? route : prefix + route
    const entry = entries.find(e => url.startsWith(e.path))!
    const req = {
      method: data ? 'POST' : 'GET', url, headers: {},
      async *[Symbol.asyncIterator]() { if (data) yield Buffer.from(JSON.stringify(data)) },
    }
    let status = 0
    let headers: Record<string, string> = {}
    let body: Buffer = Buffer.alloc(0)
    const res = {
      writeHead(code: number, h: Record<string, string>) { status = code; headers = h },
      end(chunk: string | Buffer) { body = Buffer.from(chunk) },
    }
    await entry.handler(req as never, res as never)
    expect(status, status === expected ? url : body.toString()).toBe(expected)
    return { headers, body, json: () => JSON.parse(body.toString()) }
  }
  return { call, registry, binStore, sceneStore }
}

beforeEach(async () => {
  workspace = await mkdtemp(path.join(tmpdir(), 'ansatz-space-'))
})

afterEach(async () => {
  vi.unstubAllGlobals()
  // Cancel the debounced binary mirrors before deleting the temporary workspace.
  const docs = await new DocumentRegistry(workspace).list()
  for (const store of stores.splice(0)) {
    for (const { id } of docs) await Promise.all([store.drop(id), store.drop('asm-' + id)])
  }
  await rm(workspace, { recursive: true, force: true })
})

describe('Ansatz assembly HTTP routes', () => {
  it('shares pose changes with chat and keeps other sessions on their own documents', async () => {
    dataset()
    const { call, registry, binStore, sceneStore } = routes()
    const tools = createModelTools({
      workspaceRoot: workspace, registry, store: binStore, sceneStore, ensureSceneRoute: () => '/dsh-cad/scene',
    })
    const run = (name: string, args = {}, session = 'demo') =>
      tools.find(t => t.name === name)!.execute(args, { agent: { id: session } } as never) as Promise<Record<string, any>>
    const other = await run('cad_doc_new', { name: 'Existing' }, 'other')
    const list = await run('cad_ansatz_list')
    expect(list.items[0].id).toBe('handle')
    expect(await registry.bindingOf('demo')).toBeNull()
    const { docId, sceneUrl } = await run('cad_ansatz_import', { id: 'handle' })
    expect(sceneUrl).toContain('/asm-' + docId)
    expect(await registry.bindingOf('demo')).toBe(docId)
    expect(await registry.bindingOf('other')).toBe(other.docId)
    expect((await run('cad_solve')).outcome).toBe('converged')
    await call('ansatz/drive', { id: docId, drive: 0, target: Math.PI / 2 })
    const moved = await run('cad_assembly_info')
    expect(moved.instances[1].translate[2]).toBeCloseTo(1, 6)
    expect((await run('cad_ansatz_drive', { drive: 0, target: 0 })).applied).toBe(0)
    expect((await run('cad_assembly_info')).instances[1].translate[2]).toBeCloseTo(0, 6)
    await run('cad_assembly_remove', { instanceId: 'a2' })
    const rejected = await call('ansatz/pose', { id: docId, drive: 0, target: 1 }, 400)
    expect(rejected.json().error).toContain('已修改')
    await expect(run('cad_ansatz_drive', { drive: 0, target: 1 })).rejects.toThrow(/已修改/)
    expect((await run('cad_assembly_info')).instances).toHaveLength(1)
  }, 60_000)

  it('previews from the saved pose without writes, commits once and rejects obsolete versions', async () => {
    const request = dataset()
    const { call, binStore } = routes()
    const { doc } = (await call('ansatz/import', { id: 'handle' })).json()
    const id = doc.id
    const saved = (await call('ansatz/drive', { id, drive: 0, target: Math.PI / 2 })).json().doc
    const args = { id, drive: 0, expectedVersion: saved.opCount }
    const filename = path.join(workspace, '.dsh-cad', 'docs', id + '.json')
    const before = await readFile(filename)
    const scene = await binStore.get('asm-' + id)
    const epoch = workerResetEpoch()
    const publish = vi.spyOn(binStore, 'publish')
    request.mockRejectedValue(new TypeError('fetch failed'))
    for (const target of [1, 1.2, 1.3, 1.3, 0, -1, -1.4]) {
      const frame = (await call('ansatz/pose', { ...args, target })).json()
      expect(frame).toMatchObject({ reached: true, opCount: saved.opCount })
      expect(frame).not.toHaveProperty('doc')
      expect(frame.applied).toBeCloseTo(target, 8)
      expect(frame.basePoses.map((p: { instanceId: string }) => p.instanceId)).toEqual(['a1', 'a2'])
      expect(frame.basePoses[1].rotate[2]).toBeCloseTo(90, 6)
      expect(frame.basePoses[1].translate[2]).toBeCloseTo(1, 6)
      expect(frame.poses[1].instanceId).toBe('a2')
      expect(frame.poses[1].rotate[2]).toBeCloseTo(target * 180 / Math.PI, 5)
      expect(frame.poses[1].translate[2]).toBeCloseTo(target * 2 / Math.PI, 6)
    }
    await call('ansatz/pose', { ...args, target: 7 }, 400)
    await call('ansatz/pose', { ...args, target: 1, expectedVersion: '0' }, 400)
    expect(publish).not.toHaveBeenCalled()
    expect(await binStore.get('asm-' + id)).toBe(scene)
    expect(await readFile(filename)).toEqual(before)
    expect(workerResetEpoch()).toBe(epoch)
    const final = (await call('ansatz/drive', { ...args, target: -1.4 })).json()
    expect(final.doc.opCount).toBe(saved.opCount + 2)
    expect(final.doc.ansatzDrive).toEqual({ index: 0, target: final.applied })
    for (const route of ['ansatz/pose', 'ansatz/drive']) {
      const outdated = await call(route, { ...args, target: 0 }, 400)
      expect(outdated.json().error).toContain('已更新')
    }
    expect(publish).toHaveBeenCalledTimes(1)
    expect((await call('snapshot')).json().docs[0].ansatzDrive).toEqual(final.doc.ansatzDrive)
    expect(request).toHaveBeenCalledTimes(2)
  }, 60_000)

  it('includes exploded display offsets and reuses the stored part scene on a cold first drive', async () => {
    dataset()
    const live = routes()
    const { doc } = (await live.call('ansatz/import', { id: 'handle' })).json()
    const document = await live.registry.open(doc.id)
    await document!.restore()
    await document!.record({ kind: 'assembly_explode', factor: 1 }, null)
    await live.registry.touch(doc.id, { opCount: document!.doc.version })
    const cold = routes()
    vi.spyOn(cold.binStore, 'get').mockImplementation(id => live.binStore.get(id))
    const epoch = workerResetEpoch()
    const args = { id: doc.id, drive: 0, target: Math.PI / 2 }
    const frame = (await cold.call('ansatz/pose', args)).json()
    expect(frame.basePoses[1].translate).toEqual([1, -0.5, 0.5])
    expect(frame.poses[1].translate[0]).toBeCloseTo(-1, 5)
    expect(frame.poses[1].translate[1]).toBeCloseTo(1, 5)
    expect(frame.poses[1].translate[2]).toBeCloseTo(2, 5)
    await cold.call('ansatz/drive', args)
    expect(workerResetEpoch()).toBe(epoch)
    const persisted = await cold.registry.open(doc.id)
    await persisted!.restore()
    const actual = foldAssemblyState(persisted!.doc.ops, persisted!.doc.bodyNames)
    expect(actual.instances[1]!.translate[2]).toBeCloseTo(1, 5)
  }, 60_000)

  it('browses lazily, imports, drives and replays the solved pose from a fresh registry', async () => {
    const request = dataset()
    const { call } = routes()
    expect((await call('snapshot')).json()).toMatchObject({ docs: [], workspaceRoot: workspace })
    expect(request).not.toHaveBeenCalled()
    const index = (await call('ansatz')).json()
    expect(index.groups).toEqual({ screw: '进给' })
    expect(index.items[0]).toMatchObject({ id: 'handle', parts: 2, drives: [{ coordinate: 'rotation' }] })
    expect(index.items[0]).not.toHaveProperty('files')
    const image = await call('ansatz/preview?id=handle')
    expect(image.headers['content-type']).toBe('image/png')
    expect(image.body).toEqual(png)

    const { doc } = (await call('ansatz/import', { id: 'handle' })).json()
    const id = doc.id
    expect(doc.assemblyUrl).toBe(doc.assemblySceneUrl)
    expect(doc).toMatchObject({
      ansatzId: 'handle', bodyCount: 2, instanceCount: 2, sourceKind: 'dcprt',
      partSceneUrl: `/dsh-cad/bin/${id}?v=${doc.opCount}`, assemblySceneUrl: `/dsh-cad/bin/asm-${id}?v=${doc.opCount}`,
    })
    expect(request.mock.calls.map(([url]) => url.slice(base.length))).toEqual([
      'index.json', 'demos/handle/preview.png', 'demos/handle/handle.dcprt',
    ])
    const tree = (await call('/dsh-cad/asm/' + id)).json()
    expect(tree.parts).toMatchObject([{ instanceId: 'a1', missing: false }, { instanceId: 'a2', missing: false }])
    expect(tree.constraints).toMatchObject([{ type: 'fixed' }, { type: 'helical', a: '座', b: '柄' }])
    const before = (await call(doc.assemblySceneUrl)).body
    expect(header(before).bounds.max).toEqual([5, 2, 2])
    // Simulate first drive after a restart without network, an expired index,
    // and no tracking.json or demo.json in the workspace.
    request.mockRejectedValue(new TypeError('fetch failed'))
    await utimes(path.join(workspace, '.dsh-cad', 'ansatz-assembly', 'index.json'), 1, 1)
    expect((await call('ansatz?cached=1')).json().items[0].id).toBe('handle')
    const driven = (await call('ansatz/drive', { id, drive: 0, target: Math.PI / 2 })).json()
    expect(driven.reached).toBe(true)
    expect(driven.applied).toBeCloseTo(Math.PI / 2, 8)
    expect(driven.doc.opCount).toBeGreaterThan(doc.opCount)
    expect(driven.doc.assemblySceneUrl).toBe(`/dsh-cad/bin/asm-${id}?v=${driven.doc.opCount}`)
    const after = (await call(driven.doc.assemblySceneUrl)).body
    expect(header(after).bounds.max).toEqual([2, 5, 3])
    expect(request).toHaveBeenCalledTimes(3)

    await runModelOp({ kind: 'reset' })
    const fresh = routes()
    const reopened = (await fresh.call('preview', { id })).json()
    expect(reopened.assemblyUrl).toBe(driven.doc.assemblySceneUrl)
    expect(header((await fresh.call(reopened.assemblyUrl)).body)).toEqual(header(after))
    const restored = await fresh.registry.open(id)
    await restored!.restore()
    const { ops, bodyNames } = restored!.doc
    const poses = foldAssemblyState(ops, bodyNames).instances
    expect(poses[0]!.translate).toEqual([0, 0, 0])
    expect(poses[1]!.translate[2]).toBeCloseTo(1, 6)
    expect(poses[1]!.rotate[2]).toBeCloseTo(90, 6)
    expect((await fresh.call('snapshot')).json().docs[0].ansatzId).toBe('handle')
    await fresh.call('ansatz/drive', { id, drive: 0, target: 0 })
    expect(request).toHaveBeenCalledTimes(3)
  }, 60_000)

  it('keeps the existing document and scene intact on bad targets, unsafe history or a mismatched joint', async () => {
    dataset(true)
    const { call, registry } = routes()
    const { doc } = (await call('ansatz/import', { id: 'handle' })).json()
    const id = doc.id
    const filename = path.join(workspace, '.dsh-cad', 'docs', id + '.json')
    const original = await readFile(filename, 'utf8')
    const scene = (await call(doc.assemblySceneUrl)).body
    await call('ansatz/drive', { id, drive: 0, target: 5 }, 400)
    await call('ansatz/drive', { id, drive: -1, target: 0 }, 400)
    await call('ansatz/drive', { id, drive: 0, target: 1 }, 400)
    await call('ansatz/import', { id: 'unsafe' }, 400)
    expect(await registry.list()).toHaveLength(1)
    expect(await readFile(filename, 'utf8')).toBe(original)
    expect((await call(doc.assemblySceneUrl)).body.equals(scene)).toBe(true)
  }, 60_000)
})

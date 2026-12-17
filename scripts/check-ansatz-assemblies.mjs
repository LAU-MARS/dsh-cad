/** Opt-in network + geometry integration check. Build lib/ first. */
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ansatzVersion } from '../lib/modeling/ansatz-bridge.js'
import { getAnsatzCatalog, getAnsatzFile } from '../lib/modeling/ansatz-catalog.js'
import { buildAnsatzMotion, importAnsatzAssembly, driveAnsatzAssembly } from '../lib/modeling/ansatz-assembly.js'
import { assemblyTreePayload, foldAssemblyState } from '../lib/modeling/assembly.js'
import { DocumentRegistry } from '../lib/modeling/registry.js'
import { BinarySceneStore } from '../lib/modeling/bin-store.js'

async function verify() {
  assert.equal(ansatzVersion(), '0.5.0')
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'dsh-cad-ansatz-live-'))
  const registry = new DocumentRegistry(workspaceRoot)
  const store = new BinarySceneStore(workspaceRoot)
  const deps = { workspaceRoot, registry, store }
  const { items } = await getAnsatzCatalog(workspaceRoot)
  console.log('Checking', items.length, 'models in', workspaceRoot)
  let bodies = 0, constraints = 0, drives = 0
  for (const demo of items) {
    const start = performance.now()
    const { meta, triangles } = await importAnsatzAssembly(deps, demo.id)
    const doc = await registry.open(meta.id)
    await doc.restore()
    const tree = assemblyTreePayload(doc.doc)
    const state = foldAssemblyState(doc.doc.ops, doc.doc.bodyNames)
    const local = buildAnsatzMotion(demo, state)
    const reference = async kind => JSON.parse((await getAnsatzFile(workspaceRoot, demo, kind)).toString('utf8'))
    const [tracking, metadata] = await Promise.all([reference('tracking'), reference('metadata')])
    // Stored documents normalize signed zero. Compare the same representation.
    assert.deepEqual(JSON.parse(JSON.stringify(local.tracking)), JSON.parse(JSON.stringify(tracking)), demo.id)
    assert.deepEqual(local.parts, metadata.parts.map(({ id, instance, bodyId }) => ({ id, instance, bodyId })), demo.id)
    assert.deepEqual(metadata.drives, demo.drives, demo.id)
    assert.equal(tree.parts.length, demo.parts, demo.id)
    assert(tree.parts.every(p => !p.missing))
    assert.equal(tree.constraints.length, demo.constraints)
    assert.equal(triangles, demo.triangles, demo.id)
    assert(await store.has('asm-' + meta.id))
    bodies += tree.parts.length
    constraints += tree.constraints.length
    for (const [index, drive] of demo.drives.entries()) {
      for (const target of [drive.max, drive.min, 0]) {
        const result = await driveAnsatzAssembly(deps, meta.id, index, target)
        assert(result.reached && Math.abs(result.applied - target) < 1e-7)
        assert.equal(result.triangles, triangles)
      }
      drives++
    }
    const reopened = await new DocumentRegistry(workspaceRoot).open(meta.id)
    await reopened.restore()
    assert.equal(reopened.doc.version, meta.opCount)
    assert.equal(assemblyTreePayload(reopened.doc).parts.length, demo.parts)
    console.log(demo.id, triangles, 'triangles,', demo.drives.length, 'drives,', Math.round(performance.now() - start), 'ms')
  }
  console.log({ models: items.length, bodies, constraints, drives })
}

// The live modeling worker is process-scoped.
verify().then(() => process.exit(0), error => { console.error(error); process.exit(1) })

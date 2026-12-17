import { createHash } from 'node:crypto'
import { mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getAnsatzCatalog, getAnsatzDemo, getAnsatzFile } from '../src/modeling/ansatz-catalog.js'
import type { AnsatzCatalog, AnsatzDemo } from '../src/modeling/ansatz-catalog.js'

const base = 'https://www.modelscope.cn/datasets/hikane6/ansatz-assembly/resolve/master/'
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64')
const cad = Buffer.from('{"dcprt":1}')
const file = (name: string, data: Buffer) => ({
  path: `demos/cardan/${name}`,
  bytes: data.length,
  sha256: createHash('sha256').update(data).digest('hex'),
})

function fixture(): AnsatzDemo {
  return {
    id: 'cardan', title: '十字轴万向节', description: '驱动输入叉', group: 'spatial',
    parts: 4, constraints: 5, dof: 1, kinds: ['fixed', 'revolute'], triangles: 11494, frames: 288,
    drives: [{ joint_id: 1, coordinate: 'rotation', min: -6.28, max: 6.28, cli: '1', named: false, unit: 'rad' }],
    files: {
      cad: file('cardan.dcprt', cad), preview: file('preview.png', png),
      tracking: file('tracking.json', Buffer.from('{"tracking":1}')),
      metadata: file('demo.json', Buffer.from('{"parts":[]}')),
      step: file('cardan.step', Buffer.from('ISO-10303')), validation: file('validation.json', Buffer.from('{}')),
    },
  }
}

let workspace: string
let cache: string
let demo: AnsatzDemo
let catalog: AnsatzCatalog
const request = vi.fn<typeof fetch>()
beforeEach(async () => {
  workspace = await mkdtemp(path.join(tmpdir(), 'dsh-ansatz-catalog-'))
  cache = path.join(workspace, '.dsh-cad', 'ansatz-assembly')
  demo = fixture()
  catalog = {
    schemaVersion: 1, solver: 'ansatz-wasm@0.5.0', baseUrl: base, units: 'mm', angle: 'rad', upAxis: 'Z',
    groups: { spatial: '空间闭环' }, items: [demo],
  }
  vi.stubGlobal('fetch', request.mockReset().mockRejectedValue(new Error('offline')))
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await rm(workspace, { recursive: true, force: true })
})

describe('Ansatz catalog', () => {
  it('coalesces gallery requests, downloads only selected assets and survives offline with an expired index', async () => {
    request.mockResolvedValueOnce(Response.json(catalog))
    const [index, selected] = await Promise.all([getAnsatzCatalog(workspace), getAnsatzDemo(workspace, 'cardan')])
    expect(index).toEqual(catalog)
    expect(selected).toEqual(demo)
    expect(request).toHaveBeenCalledExactlyOnceWith(base + 'index.json', expect.objectContaining({ redirect: 'manual', signal: expect.any(AbortSignal) }))

    request.mockResolvedValueOnce(new Response(cad))
    expect(await getAnsatzFile(workspace, selected, 'cad')).toEqual(cad)
    expect(request.mock.calls[1]?.[0]).toBe(base + demo.files.cad.path)
    expect((await readdir(cache)).sort()).toEqual(['index.json', demo.files.cad.sha256].sort())
    await getAnsatzCatalog(workspace)
    expect(request).toHaveBeenCalledTimes(2)

    await utimes(path.join(cache, 'index.json'), 0, 0)
    const offline = await getAnsatzDemo(workspace, 'cardan')
    expect(await getAnsatzFile(workspace, offline, 'cad')).toEqual(cad)
    expect(request).toHaveBeenCalledTimes(3)
  })

  it('serves a valid expired index to the motion panel without waiting for an in-flight gallery refresh', async () => {
    request.mockResolvedValueOnce(Response.json(catalog))
    await getAnsatzCatalog(workspace)
    await utimes(path.join(cache, 'index.json'), 0, 0)
    let finish!: (response: Response) => void
    const pending = new Promise<Response>(resolve => { finish = resolve })
    request.mockReturnValueOnce(pending)
    const refresh = getAnsatzCatalog(workspace)
    try {
      await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2))
      expect(await getAnsatzDemo(workspace, 'cardan', true)).toEqual(demo)
      expect(await getAnsatzCatalog(workspace, true)).toEqual(catalog)
      expect(request).toHaveBeenCalledTimes(2)
    } finally {
      finish(Response.json(catalog))
      await refresh
    }
  })

  it('refetches an invalid index even in cache-first mode', async () => {
    request.mockResolvedValueOnce(Response.json(catalog))
    expect(await getAnsatzCatalog(workspace, true)).toEqual(catalog)
    await writeFile(path.join(cache, 'index.json'), '{"items":[]}')
    request.mockResolvedValueOnce(Response.json(catalog))
    expect(await getAnsatzDemo(workspace, 'cardan', true)).toEqual(demo)
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('rejects traversal before making requests and unknown ids without trying arbitrary files', async () => {
    await expect(getAnsatzDemo(workspace, '../cardan')).rejects.toThrow(/id/)
    await expect(getAnsatzDemo(workspace, '%2e%2e')).rejects.toThrow(/id/)
    demo.files.cad.path = 'https://example.org/override'
    await expect(getAnsatzFile(workspace, demo, 'cad')).rejects.toThrow(/path/)
    expect(request).not.toHaveBeenCalled()
    request.mockResolvedValueOnce(Response.json({ ...catalog, items: [fixture()] }))
    await expect(getAnsatzDemo(workspace, 'missing')).rejects.toThrow(/missing/)
    expect(request).toHaveBeenCalledTimes(1)
  })

  it.each([
    () => { catalog.baseUrl = 'https://example.org/' },
    () => { catalog.items.push(demo) },
    () => { demo.files.preview.path = 'demos/cardan/../../preview.png' },
    () => { demo.files.cad.bytes = 2 ** 32 },
    () => { demo.files.tracking.sha256 = '../other' },
    () => { demo.drives[0]!.unit = 'mm' },
    () => { demo.drives[0]!.min = 80 },
    () => { demo.drives[0]!.joint_id = 1.5 },
  ])('rejects a malformed index before caching it, case %#', async (mutate) => {
    mutate()
    request.mockResolvedValueOnce(Response.json(catalog))
    await expect(getAnsatzCatalog(workspace)).rejects.toThrow(/校验失败/)
    expect(await readdir(cache)).toEqual([])
  })
})

describe('Ansatz assets', () => {
  it('retries timeouts and interrupted streams with a fresh signal and no partial file', async () => {
    const broken = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(cad.subarray(0, 4)) },
      pull(controller) { controller.error(new TypeError('terminated')) },
    })
    request.mockRejectedValueOnce(new DOMException('Request timed out', 'TimeoutError'))
      .mockResolvedValueOnce(new Response(broken))
      .mockResolvedValueOnce(new Response(cad))
    expect(await getAnsatzFile(workspace, demo, 'cad')).toEqual(cad)
    expect(request).toHaveBeenCalledTimes(3)
    expect(new Set(request.mock.calls.map(([, options]) => options?.signal)).size).toBe(3)
    expect(await readdir(cache)).toEqual([demo.files.cad.sha256])
  })

  it('reports network codes without private error details after bounded retries', async () => {
    const cause = Object.assign(new Error('https://private:secret@proxy.local'), { code: 'ECONNRESET' })
    request.mockRejectedValue(new TypeError('fetch failed', { cause }))
    const error = await getAnsatzFile(workspace, demo, 'tracking').catch(error => error)
    expect(error.message).toMatch(/ECONNRESET/)
    expect(error.message).not.toMatch(/private|secret/)
    expect(request).toHaveBeenCalledTimes(3)
    expect(await readdir(cache)).toEqual([])
  })

  it('retries transient HTTP failures only', async () => {
    request.mockImplementation(async () => new Response(null, { status: 503 }))
    await expect(getAnsatzFile(workspace, demo, 'tracking')).rejects.toThrow(/HTTP 503/)
    expect(request).toHaveBeenCalledTimes(3)
    request.mockResolvedValueOnce(new Response(null, { status: 404 }))
    await expect(getAnsatzFile(workspace, demo, 'tracking')).rejects.toThrow(/HTTP 404/)
    expect(request).toHaveBeenCalledTimes(4)
  })

  it('verifies the cache on every read and recovers from corrupt bytes', async () => {
    request.mockResolvedValueOnce(new Response(cad))
    await getAnsatzFile(workspace, demo, 'cad')
    await writeFile(path.join(cache, demo.files.cad.sha256), '{"dcprt":2}')
    await expect(getAnsatzFile(workspace, demo, 'cad')).rejects.toThrow(/offline/)
    request.mockResolvedValueOnce(new Response(cad))
    expect(await getAnsatzFile(workspace, demo, 'cad')).toEqual(cad)
    expect(await getAnsatzFile(workspace, demo, 'cad')).toEqual(cad)
    expect(request).toHaveBeenCalledTimes(3)
  })

  it('rejects short, oversized and same-size tampered responses without writing to disk', async () => {
    for (const [data, expected] of [['{}', 'bytes'], ['{"dcprt":10}', 'bytes'], ['{"dcprt":0}', 'sha256']]) {
      request.mockResolvedValueOnce(new Response(data))
      await expect(getAnsatzFile(workspace, demo, 'cad')).rejects.toThrow(expected)
    }
    expect(await readdir(cache)).toEqual([])
  })

  it('rejects HTML with a matching hash for either JSON or PNG', async () => {
    const bad = Buffer.from('<html>not a file</html>')
    demo.files.tracking = file('tracking.json', bad)
    demo.files.preview = file('preview.png', bad)
    request.mockResolvedValueOnce(new Response(bad)).mockResolvedValueOnce(new Response(bad))
    await expect(getAnsatzFile(workspace, demo, 'tracking')).rejects.toThrow(/JSON/)
    await expect(getAnsatzFile(workspace, demo, 'preview')).rejects.toThrow(/PNG/)
    expect(await readdir(cache)).toEqual([])
  })

  it('follows only the expected ModelScope HTTPS LFS object for this digest', async () => {
    const hash = demo.files.preview.sha256
    const cdn = `https://cdn-lfs-cn-1.modelscope.cn/prod/lfs-objects/${hash.slice(0, 2)}/${hash.slice(2, 4)}/${hash.slice(4)}?signed=1`
    for (const url of [cdn.replace('https:', 'http:'), cdn.replace('.cn/', '.cn.example.org/'), cdn.replace(hash.slice(4), 'other')]) {
      request.mockResolvedValueOnce(Response.redirect(url))
      await expect(getAnsatzFile(workspace, demo, 'preview')).rejects.toThrow(/redirect/)
    }
    expect(request).toHaveBeenCalledTimes(3)
    request.mockResolvedValueOnce(Response.redirect(cdn)).mockResolvedValueOnce(new Response(png))
    expect(await getAnsatzFile(workspace, demo, 'preview')).toEqual(png)
    expect(request).toHaveBeenLastCalledWith(cdn, expect.objectContaining({ redirect: 'manual' }))
  })
})

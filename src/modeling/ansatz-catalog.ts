/** ModelScope's Ansatz examples. Only the fixed catalog and its named assets
 * are fetched. The catalog is refreshed periodically, assets are immutable. */
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const BASE = 'https://www.modelscope.cn/datasets/hikane6/ansatz-assembly/resolve/master/'
const INDEX_TTL = 60 * 60 * 1000
const MIB = 1024 * 1024
const LIMITS = { cad: 4 * MIB, metadata: MIB, tracking: MIB, preview: 4 * MIB, step: 64 * MIB, validation: MIB }
type FileKind = keyof typeof LIMITS
type DownloadKind = 'cad' | 'tracking' | 'metadata' | 'preview'

interface CatalogFile {
  path: string
  bytes: number
  sha256: string
}

export interface AnsatzDrive {
  joint_id: number
  coordinate: 'rotation' | 'slide'
  min: number
  max: number
  cli: string
  named: boolean
  unit: 'mm' | 'rad'
}

export interface AnsatzDemo {
  id: string
  title: string
  description: string
  group: string
  parts: number
  constraints: number
  kinds: string[]
  dof: number
  drives: AnsatzDrive[]
  frames: number
  triangles: number
  files: Record<FileKind, CatalogFile>
}

export interface AnsatzCatalog {
  schemaVersion: 1
  solver: 'ansatz-wasm@0.5.0'
  baseUrl: string
  units: 'mm'
  upAxis: 'Z'
  angle: 'rad'
  groups: Record<string, string>
  items: AnsatzDemo[]
}

function check(valid: unknown, field: string): asserts valid {
  if (!valid) throw new Error(`Ansatz 装配示例校验失败（${field}）`)
}

const isObject = (value: unknown): value is object => value !== null && typeof value === 'object' && !Array.isArray(value)
const validId = (value: unknown) => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,79}$/.test(value)
const validText = (value: unknown) => typeof value === 'string' && value.length <= 1024 && value.trim().length > 0

function jsonObject(bytes: Buffer, name: string): object {
  let value: unknown
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new Error(`Ansatz ${name} 不是有效的 UTF-8 JSON`)
  }
  check(isObject(value), `${name} JSON`)
  return value
}

/** Recheck at the fetch boundary too, as callers can pass a modified demo. */
function checkedFile(demo: AnsatzDemo, kind: FileKind): CatalogFile {
  const id = demo.id
  check(validId(id), 'id')
  const names = {
    cad: `${id}.dcprt`, step: `${id}.step`, tracking: 'tracking.json',
    metadata: 'demo.json', preview: 'preview.png', validation: 'validation.json',
  }
  const info = demo.files?.[kind]
  check(isObject(info), `files.${kind}`)
  const { path, bytes, sha256 } = info
  check(path === `demos/${id}/${names[kind]}`, `${kind}.path`)
  check(Number.isSafeInteger(bytes) && bytes > 0 && bytes <= LIMITS[kind], `${kind}.bytes`)
  check(typeof sha256 === 'string' && /^[a-f0-9]{64}$/.test(sha256), `${kind}.sha256`)
  return { path, bytes, sha256 }
}

function parseCatalog(bytes: Buffer): AnsatzCatalog {
  const catalog = jsonObject(bytes, 'index.json') as AnsatzCatalog
  check(catalog.schemaVersion === 1 && catalog.baseUrl === BASE && catalog.solver === 'ansatz-wasm@0.5.0', 'index.json 版本或来源')
  check(catalog.units === 'mm' && catalog.upAxis === 'Z' && catalog.angle === 'rad', '坐标系或单位')
  check(isObject(catalog.groups) && Object.entries(catalog.groups).every(([id, label]) => validId(id) && validText(label)), 'groups')
  check(Array.isArray(catalog.items) && catalog.items.length > 0 && catalog.items.length <= 500, 'items')
  const ids = new Set<string>()
  for (const demo of catalog.items) {
    check(isObject(demo) && validId(demo.id) && !ids.has(demo.id), 'id')
    ids.add(demo.id)
    check(validText(demo.title) && validText(demo.description), 'title / description')
    check(validId(demo.group) && Object.hasOwn(catalog.groups, demo.group), 'group')
    for (const key of ['parts', 'constraints', 'dof', 'frames', 'triangles'] as const) {
      check(Number.isSafeInteger(demo[key]) && demo[key] >= 0 && demo[key] <= 0xffff_ffff, key)
    }
    check(Array.isArray(demo.kinds) && demo.kinds.every(validText), 'kinds')
    check(Array.isArray(demo.drives) && demo.drives.length > 0 && demo.drives.length <= 128, 'drives')
    const drivers = new Set<string>()
    for (const drive of demo.drives) {
      check(isObject(drive) && Number.isInteger(drive.joint_id) && drive.joint_id >= 0 && drive.joint_id <= 0xffff_ffff, 'joint_id')
      check((drive.coordinate === 'rotation' && drive.unit === 'rad') || (drive.coordinate === 'slide' && drive.unit === 'mm'), 'coordinate / unit')
      check(Number.isFinite(drive.min) && Number.isFinite(drive.max) && drive.min < drive.max, 'min / max')
      const key = drive.named ? `${drive.joint_id}.${drive.coordinate}` : String(drive.joint_id)
      check(typeof drive.named === 'boolean' && drive.cli === key && !drivers.has(key), 'cli')
      drivers.add(key)
    }
    for (const kind of Object.keys(LIMITS) as FileKind[]) checkedFile(demo, kind)
  }
  return catalog
}

class TransientDownloadError extends Error {}

async function downloadOnce(relative: string, limit: number, hash: string | undefined, signal: AbortSignal): Promise<Buffer> {
  // Use the host's fetch implementation so its configured proxy and CA policy
  // apply equally to the original URL and to the checked CDN redirect.
  const options = { signal, redirect: 'manual' } as const
  let response = await fetch(BASE + relative, options)
  // ModelScope redirects LFS assets to a signed, sharded SHA-256 URL.
  if (hash && response.status >= 300 && response.status < 400) {
    await response.body?.cancel()
    const url = new URL(response.headers.get('location') ?? '', BASE)
    check(url.protocol === 'https:' && !url.username && !url.password && /^cdn-lfs-cn-\d+\.modelscope\.cn$/.test(url.host)
      && url.pathname === `/prod/lfs-objects/${hash.slice(0, 2)}/${hash.slice(2, 4)}/${hash.slice(4)}`, 'ModelScope CDN redirect')
    response = await fetch(url.href, options)
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    const message = `HTTP ${response.status}`
    if ([408, 500, 502, 503, 504].includes(response.status)) throw new TransientDownloadError(message)
    throw new Error(message)
  }
  // Check the actual (decoded) stream even if the server omits Content-Length.
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      check(size <= limit, `${relative} bytes`)
      chunks.push(value)
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  return Buffer.concat(chunks, size)
}

/** Retry the entire transfer, including interrupted response streams. A stalled
 * first connection must not consume the full time budget. Never retry invalid
 * redirects, byte limits or content validation errors. */
async function download(relative: string, limit: number, hash?: string): Promise<Buffer> {
  const budget = hash ? 30_000 : 12_000
  const deadline = Date.now() + budget
  for (let attempt = 0; ; attempt++) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw new Error('网络请求超时')
    const signal = AbortSignal.timeout(attempt < 2 ? Math.min(remaining, budget / 3) : remaining)
    try {
      return await downloadOnce(relative, limit, hash, signal)
    } catch (error) {
      let message: string
      if (error instanceof TransientDownloadError) message = error.message
      else if (signal.aborted || (error instanceof Error && error.name === 'TimeoutError')) message = '网络请求超时'
      else if (error instanceof TypeError && (error.message === 'fetch failed' || error.message === 'terminated' || error.cause)) {
        // Undici hides the useful network code in cause. Avoid exposing the
        // raw error, which can include a signed URL or proxy credentials.
        const code = (error.cause as NodeJS.ErrnoException | undefined)?.code
        message = code && /^[A-Z][A-Z0-9_]{1,63}$/.test(code) ? `网络连接失败 ${code}` : '网络连接中断'
      } else throw error
      const wait = attempt === 0 ? 150 : 500
      if (attempt >= 2 || Date.now() + wait >= deadline) {
        throw new Error(message + '，请检查网络或代理后重试', { cause: error })
      }
      await delay(wait)
    }
  }
}

async function cacheDirectory(workspaceRoot: string): Promise<string> {
  let dir = workspaceRoot
  for (const component of ['.dsh-cad', 'ansatz-assembly']) {
    dir = path.join(dir, component)
    await mkdir(dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error
    })
    check((await lstat(dir)).isDirectory(), '缓存目录')
  }
  return dir
}

/** Never publish partial bytes, even when separate processes share a workspace. */
async function save(file: string, data: Buffer): Promise<void> {
  const temp = `${file}.${randomUUID()}.tmp`
  try {
    await writeFile(temp, data, { flag: 'wx' })
    await rename(temp, file)
  } finally {
    await rm(temp, { force: true })
  }
}

async function loadCached<T>(
  workspaceRoot: string,
  source: { path: string; bytes: number; sha256?: string },
  decode: (bytes: Buffer) => T,
  preferCache = false,
): Promise<T> {
  const file = path.join(await cacheDirectory(workspaceRoot), source.sha256 ?? 'index.json')
  const stat = await lstat(file).catch(() => null)
  let stale: T | undefined
  if (stat?.isFile() && stat.size <= source.bytes) {
    try {
      const cached = decode(await readFile(file))
      if (source.sha256 || preferCache || Date.now() - stat.mtimeMs < INDEX_TTL) return cached
      stale = cached
    } catch {
      // A corrupt cache entry is never served, including offline.
    }
  }
  let data: Buffer
  try {
    data = await download(source.path, source.bytes, source.sha256)
  } catch (error) {
    if (stale !== undefined) return stale
    throw new Error(`ModelScope ${source.path} 下载失败（${error instanceof Error ? error.message : String(error)}）`)
  }
  const result = decode(data)
  await save(file, data)
  return result
}

// A gallery may request a full page of thumbnails in parallel.
const catalogs = new Map<string, Promise<AnsatzCatalog>>()

export async function getAnsatzCatalog(workspaceRoot: string, preferCache = false): Promise<AnsatzCatalog> {
  // A gallery refresh must never block driving a previously imported model.
  const key = (preferCache ? 'cached:' : 'refresh:') + workspaceRoot
  const existing = catalogs.get(key)
  if (existing) return existing
  const pending = loadCached(workspaceRoot, { path: 'index.json', bytes: MIB }, parseCatalog, preferCache)
  catalogs.set(key, pending)
  try {
    return await pending
  } finally {
    catalogs.delete(key)
  }
}

export async function getAnsatzDemo(workspaceRoot: string, id: string, preferCache = false): Promise<AnsatzDemo> {
  check(validId(id), 'id')
  const catalog = await getAnsatzCatalog(workspaceRoot, preferCache)
  const demo = catalog.items.find((item) => item.id === id)
  if (!demo) throw new Error(`未找到 Ansatz 装配示例 ${id}`)
  return demo
}

export async function getAnsatzFile(workspaceRoot: string, demo: AnsatzDemo, kind: DownloadKind): Promise<Buffer> {
  check(['cad', 'tracking', 'metadata', 'preview'].includes(kind), '文件类型')
  const info = checkedFile(demo, kind)
  return loadCached(workspaceRoot, info, (data) => {
    check(data.length === info.bytes, `${info.path} bytes`)
    check(createHash('sha256').update(data).digest('hex') === info.sha256, `${info.path} sha256`)
    if (kind === 'preview') {
      check(data.length >= 45 && data.subarray(0, 16).equals(Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'))
        && data.subarray(-12).equals(Buffer.from('0000000049454e44ae426082', 'hex')), 'PNG')
      const width = data.readUInt32BE(16)
      const height = data.readUInt32BE(20)
      check(width > 0 && height > 0 && width * height <= 16_777_216, 'PNG 尺寸')
    } else {
      jsonObject(data, info.path)
    }
    return data
  })
}

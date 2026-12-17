/**
 * Native dsh rightbar navigation. The global CAD space has no rightbar of
 * its own. First choose the foreground conversation. Its store mounts after
 * layout.selectPanel(null), then openTab delivers the scene to that tab only.
 */
import type { SpaceDoc } from './cad-space.js'
import type { CadViewMeta } from './scene-types.js'

export const CAD_TAB_KIND = 'cad'

interface Host {
  get?: (name: string) => unknown
}

interface SessionService {
  adapter?: { current?: { getSnapshot(): { key?: string } } }
}

interface WorkspaceService {
  list: { getSnapshot(): { items: Array<{ workspaceId: string; path: string }> } }
  create(input: { path: string }): Promise<{ workspaceId: string }>
}

interface WorkspaceNavigation {
  connectWorkspace(id: string): Promise<string>
  openSession(id: string): void
}

export interface Rightbar {
  openTab(kind: string, options?: { params: { cad: CadPaneSelection } }): void
  mounted?: { getSnapshot(): string | undefined }
  isExpanded?(): boolean
  toggleExpanded?(): void
  active?(): { kind?: string } | undefined
}

export type CadPaneDocument = Pick<SpaceDoc, 'id' | 'name' | 'ansatzId' | 'ansatzDrive' | 'bodyCount' | 'instanceCount'
  | 'partSceneUrl' | 'assemblySceneUrl' | 'drawingSceneUrl' | 'latestDrawingId'>

export interface CadPaneSelection {
  doc: CadPaneDocument
  activate: boolean
}

interface SceneUrls {
  partUrl?: string
  assemblyUrl?: string
  drawingUrl?: string
}

interface Layout { selectPanel(id: string | null): void }

let host: Host | undefined
let rootPath: () => string | undefined
let starting: Promise<string> | null = null
let generation = 0

export function configureCadPane(ctx: Host, workspaceRoot: () => string | undefined): void {
  host = ctx
  rootPath = workspaceRoot
}

export function showCadSpace(): void {
  const layout = host?.get?.('layout') as Layout | undefined
  layout?.selectPanel('cad-space')
}

function currentId(): string | undefined {
  const service = host?.get?.('uiSession') as SessionService | undefined
  return service?.adapter?.current?.getSnapshot().key || undefined
}

/** Reuse an existing session. On a cold launch dsh may have no workspace yet. */
async function startSession(navigation: WorkspaceNavigation): Promise<string> {
  const workspaces = host?.get?.('workspaces') as WorkspaceService | undefined
  if (!workspaces) throw new Error('请先在 dsh 打开工作区和会话')
  const root = rootPath()
  const items = workspaces.list.getSnapshot().items
  const workspace = root
    ? items.find(item => item.path === root) ?? await workspaces.create({ path: root })
    : items[0]
  if (!workspace) throw new Error('请先在 dsh 选择工作区')
  const id = await navigation.connectWorkspace(workspace.workspaceId)
  if (!id) throw new Error('未能打开 dsh 会话，请先选择工作区')
  return id
}

async function getScenes(route: 'activate' | 'preview', id: string, sessionId?: string): Promise<SceneUrls> {
  const response = await fetch('/dsh-cad/space/' + route, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id, sessionId }),
  })
  const payload = await response.json() as SceneUrls & { error?: string }
  if (!response.ok) throw new Error(payload.error ?? `HTTP ${response.status}`)
  return payload
}

export function paneMetas(doc: CadPaneDocument): Record<'part' | 'assembly' | 'drawing', CadViewMeta | null> {
  const base = { docId: doc.id, title: doc.name, file: doc.name }
  return {
    part: doc.partSceneUrl ? {
      ...base, viewId: doc.id, doc: 'part', kind: '3d', format: 'part',
      sceneUrl: doc.partSceneUrl, stats: { meshes: doc.bodyCount },
    } : null,
    assembly: doc.assemblySceneUrl ? {
      ...base, viewId: 'asm-' + doc.id, doc: 'assembly', kind: '3d', format: 'assembly',
      sceneUrl: doc.assemblySceneUrl, stats: { meshes: doc.instanceCount },
    } : null,
    drawing: doc.drawingSceneUrl ? {
      ...base, viewId: doc.latestDrawingId ?? doc.id, doc: 'drawing', kind: '2d', format: 'drawing',
      sceneUrl: doc.drawingSceneUrl, stats: {},
    } : null,
  }
}

/** Explicit navigation supersedes any pending boot-time collapse or auto-open. */
export function paneGeneration(): number { return generation }

export async function openCadPane(source: CadPaneDocument, { activate = false } = {}): Promise<void> {
  const layout = host?.get?.('layout') as Layout | undefined
  const right = host?.get?.('sidebarRight') as Rightbar | undefined
  if (!right?.openTab || !layout?.selectPanel) throw new Error('当前 dsh 未提供右侧 CAD 面板')
  const request = ++generation
  const previous = currentId()
  const navigation = host?.get?.('uiWorkspace') as WorkspaceNavigation | undefined
  if (!previous && !navigation) throw new Error('请先在 dsh 打开工作区和会话')
  const id = previous ?? await (starting ??= startSession(navigation!).finally(() => { starting = null }))
  if (request !== generation || currentId() !== previous) return
  const doc = { ...source }
  const apply = (urls: SceneUrls): void => {
    doc.partSceneUrl = urls.partUrl ?? doc.partSceneUrl
    doc.assemblySceneUrl = urls.assemblyUrl ?? doc.assemblySceneUrl
    doc.drawingSceneUrl = urls.drawingUrl ?? doc.drawingSceneUrl
  }
  if (activate) apply(await getScenes('activate', doc.id, id))
  if ((doc.instanceCount > 0 && !doc.assemblySceneUrl) || (doc.bodyCount > 0 && !doc.partSceneUrl) ||
      (doc.latestDrawingId && !doc.drawingSceneUrl)) {
    apply(await getScenes('preview', doc.id))
  }
  if (request !== generation || currentId() !== previous) return
  if (doc.instanceCount > 0 && !doc.assemblySceneUrl) throw new Error('装配场景尚未生成，请重新打开文档')
  if (previous) layout.selectPanel(null)
  else navigation!.openSession(id)
  // Session adoption can lag the foreground change by a React commit.
  for (const delay of [0, 30, 80, 180, 350, 600, 1000]) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay))
    if (request !== generation || (currentId() && currentId() !== id)) return
    if (right.mounted && right.mounted.getSnapshot() !== id) continue
    try {
      right.openTab(CAD_TAB_KIND, { params: { cad: { doc, activate } } })
      if (right.isExpanded?.() === false) right.toggleExpanded?.()
      generation++
      return
    } catch {
      // Surface not yet adopted, or pane registration is still settling.
    }
  }
  layout.selectPanel('cad-space')
  throw new Error('无法打开右侧 CAD 面板，请确认会话已就绪后重试')
}

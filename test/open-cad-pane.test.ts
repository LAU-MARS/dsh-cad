import { afterEach, describe, expect, it, vi } from 'vitest'
import { configureCadPane, openCadPane, paneMetas, showCadSpace } from '../client/open-cad-pane.js'
import type { CadPaneDocument, Rightbar } from '../client/open-cad-pane.js'

const doc: CadPaneDocument = {
  id: 'doc-a', name: '双闭环球头联动', ansatzId: 'dual-rssr', bodyCount: 5, instanceCount: 5,
  partSceneUrl: '/dsh-cad/bin/doc-a?v=14', assemblySceneUrl: '/dsh-cad/bin/asm-doc-a?v=14',
}

function mockHost(current?: string) {
  let active: string | null = 'cad-space'
  let sessionId = current
  let expanded = false
  const selectPanel = vi.fn((panel: string | null) => { active = panel })
  const openTab = vi.fn<Rightbar['openTab']>(() => {
    if (active !== null || !sessionId) throw new Error('no session surface')
  })
  const create = vi.fn(async ({ path }: { path: string }) => ({ path, workspaceId: 'ws' }))
  const connectWorkspace = vi.fn(async (_workspaceId: string) => 'real-session')
  const openSession = vi.fn((id: string) => { sessionId = id; selectPanel(null) })
  const services: Record<string, unknown> = {
    uiSession: { adapter: { current: { getSnapshot: () => ({ key: sessionId }) } } },
    layout: { selectPanel },
    sidebarRight: {
      openTab,
      mounted: { getSnapshot: () => active === null ? sessionId : undefined },
      isExpanded: () => expanded,
      toggleExpanded: () => { expanded = !expanded },
    },
    uiWorkspace: { connectWorkspace, openSession },
    workspaces: { list: { getSnapshot: () => ({ items: [] }) }, create },
  }
  configureCadPane({ get(name) { return services[name] } }, () => '/cad/project')
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json({}))
  vi.stubGlobal('fetch', fetch)
  return { openTab, selectPanel, create, connectWorkspace, openSession, fetch, isExpanded: () => expanded }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('CAD space → dsh native CAD pane', () => {
  it('opens a composed scene with an independent drive, without rebinding the session', async () => {
    const h = mockHost('current')
    await openCadPane(doc)
    expect(h.fetch).not.toHaveBeenCalled()
    expect(h.create).not.toHaveBeenCalled()
    expect(h.connectWorkspace).not.toHaveBeenCalled()
    expect(h.selectPanel).toHaveBeenCalledWith(null)
    expect(h.isExpanded()).toBe(true)
    expect(h.openTab).toHaveBeenCalledWith('cad', { params: { cad: { doc, activate: false } } })
    const metas = paneMetas(h.openTab.mock.calls[0]![1]!.params.cad.doc)
    expect(metas.assembly).toMatchObject({ viewId: 'asm-doc-a', docId: 'doc-a', sceneUrl: doc.assemblySceneUrl })
    expect(metas.part).toMatchObject({ viewId: 'doc-a', sceneUrl: doc.partSceneUrl })
    showCadSpace()
    expect(h.selectPanel).toHaveBeenLastCalledWith('cad-space')
  })

  it('enters a cold workspace once, activates in the real session, and shows the returned revision', async () => {
    const h = mockHost()
    const next = '/dsh-cad/bin/asm-doc-a?v=19'
    h.fetch.mockResolvedValue(Response.json({ assemblyUrl: next }))
    await Promise.all([openCadPane(doc), openCadPane(doc, { activate: true })])
    expect(h.create).toHaveBeenCalledWith({ path: '/cad/project' })
    expect(h.connectWorkspace).toHaveBeenCalledTimes(1)
    expect(h.openSession).toHaveBeenCalledWith('real-session')
    expect(h.fetch).toHaveBeenCalledTimes(1)
    const [url, init] = h.fetch.mock.calls[0]!
    expect(url).toBe('/dsh-cad/space/activate')
    expect(JSON.parse(String(init.body))).toEqual({ id: 'doc-a', sessionId: 'real-session' })
    expect(h.openTab).toHaveBeenCalledTimes(1)
    expect(h.openTab.mock.calls[0]![1]!.params.cad).toMatchObject({ doc: { assemblySceneUrl: next }, activate: true })
    expect(doc.assemblySceneUrl).toContain('?v=14')
  })

  it('materializes a missing assembly and retries until the conversation pane mounts', async () => {
    const h = mockHost('current')
    h.fetch.mockResolvedValue(Response.json({ assemblyUrl: doc.assemblySceneUrl }))
    h.openTab.mockImplementationOnce(() => { throw new Error('no session surface') })
    await openCadPane({ ...doc, assemblySceneUrl: undefined })
    expect(h.fetch.mock.calls[0]![0]).toBe('/dsh-cad/space/preview')
    expect(h.openTab).toHaveBeenCalledTimes(2)
    expect(h.openTab.mock.calls[1]![1]!.params.cad.doc.assemblySceneUrl).toBe(doc.assemblySceneUrl)
  })

  it('keeps the workspace visible on a failed activation or missing composition', async () => {
    const h = mockHost('current')
    h.fetch.mockResolvedValueOnce(Response.json({ error: 'replay failed' }, { status: 400 }))
    await expect(openCadPane(doc, { activate: true })).rejects.toThrow('replay failed')
    await expect(openCadPane({ ...doc, assemblySceneUrl: undefined })).rejects.toThrow('装配场景')
    expect(h.selectPanel).not.toHaveBeenCalled()
    expect(h.openTab).not.toHaveBeenCalled()
  })

  it('does not finish an old request in another foreground session', async () => {
    const h = mockHost('current')
    h.fetch.mockImplementationOnce(async () => {
      h.openSession('second')
      return Response.json({})
    })
    await openCadPane(doc, { activate: true })
    expect(h.openTab).not.toHaveBeenCalled()
  })
})

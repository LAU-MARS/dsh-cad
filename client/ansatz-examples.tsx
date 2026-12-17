import React, { useEffect, useRef, useState } from 'react'
import type { JSX } from 'react'
import { useCadTheme } from './theme.js'
import { createDrivePreview } from './drive-preview.js'
import type { DrivePose } from './drive-preview.js'

// The gallery is a native dialog so keyboard focus and Escape stay inside it.
// Scope its hover, focus and disabled states to this plugin on the host page.
export const ansatzStyles = `
[data-cad-ansatz] {
  --accent: var(--dsw-alias-button-primary-fill, #4d6bfe);
  --line: var(--dsw-alias-border-l3, color-mix(in srgb, CanvasText 15%, Canvas));
  --muted: var(--dsw-alias-label-secondary, color-mix(in srgb, CanvasText 66%, Canvas));
  --surface: var(--dsw-alias-bg-base, Canvas);
  --hover: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, CanvasText 6%, Canvas));
  color: var(--dsw-alias-label-primary, CanvasText); font: inherit; font-size: 13px;
  line-height: 1.55; overflow-wrap: anywhere;
}
[data-cad-ansatz] :is(button, select, input) {
  font: inherit; color: inherit; box-sizing: border-box; height: 30px;
  border: 1px solid var(--line); border-radius: var(--dsw-radius-md, 8px);
  background: var(--surface); padding: 0 10px;
}
[data-cad-ansatz] :is(select, button) { cursor: pointer; white-space: nowrap }
[data-cad-ansatz] :is(button, select):enabled:hover { background: var(--hover) }
[data-cad-ansatz] :is(button, input, select):focus-visible { outline: 2px solid var(--accent); outline-offset: 1px }
[data-cad-ansatz] :disabled { cursor: default; opacity: .55 }
[data-cad-ansatz] button.example-primary { background: var(--accent); color: var(--dsw-alias-label-primary-foreground, white); border: 0; padding: 0 14px }
[data-cad-ansatz] button.example-primary:enabled:hover { background: color-mix(in srgb, var(--accent) 90%, black) }
[data-cad-ansatz] .example-row { display: flex; gap: 8px; align-items: center; justify-content: space-between }
[data-cad-ansatz] .example-caption { color: var(--muted); font-size: 12px }
[data-cad-ansatz] .example-row .example-caption { flex: 1; min-width: 0 }
[data-cad-ansatz] [role=alert] { color: var(--dsw-alias-state-error-primary, #d92d20) }
[data-cad-ansatz] [role=alert] button { margin-left: 8px }
[data-cad-ansatz] progress { width: 100%; height: 5px; accent-color: var(--accent) }
dialog[data-cad-ansatz] {
  width: min(940px, 94vw); max-height: min(86vh, 860px); overflow: hidden;
  padding: 0; margin: auto; border: 1px solid var(--line); border-radius: var(--dsw-radius-lg, 12px);
  box-shadow: 0 16px 56px -16px #10182866; background: var(--surface);
}
dialog[data-cad-ansatz][open] { display: flex; flex-direction: column }
dialog[data-cad-ansatz]::backdrop { background: rgb(16 24 40 / 38%) }
dialog[data-cad-ansatz] header { flex: none; padding: 16px 20px 12px; border-bottom: 1px solid var(--line) }
dialog[data-cad-ansatz] header strong { font-size: 18px }
dialog[data-cad-ansatz] header button { border: 0; color: var(--muted) }
dialog[data-cad-ansatz] header > .example-caption { overflow: hidden; white-space: nowrap; text-overflow: ellipsis }
dialog[data-cad-ansatz] header :is([role=alert],[role=status]) { margin-top: 8px }
dialog[data-cad-ansatz] nav { display: flex; gap: 4px; flex-wrap: wrap; margin-top: 12px }
dialog[data-cad-ansatz] nav button[aria-pressed=true] { color: inherit; background: var(--hover); font-weight: 600 }
dialog[data-cad-ansatz] section {
  display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 246px), 1fr)); gap: 14px;
  grid-auto-rows: max-content; min-height: 0; align-content: start;
  padding: 18px 20px 20px; overflow-y: auto; overscroll-behavior: contain;
}
dialog[data-cad-ansatz] section > :is([role=status],[role=alert]) { grid-column: 1/-1; text-align: center; padding: 52px 0 }
dialog[data-cad-ansatz] article { display: flex; flex-direction: column; border: 1px solid var(--line); border-radius: 10px; overflow: hidden }
dialog[data-cad-ansatz] article:focus-within { border-color: var(--accent) }
dialog[data-cad-ansatz] .example-thumbnail { position: relative; display: grid; place-items: center; width: 100%; flex: none; aspect-ratio: 16 / 9; background: var(--hover); color: var(--muted) }
dialog[data-cad-ansatz] img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain }
dialog[data-cad-ansatz] .example-info { display: flex; flex-direction: column; flex: 1; gap: 4px; padding: 12px 14px }
dialog[data-cad-ansatz] .example-info strong { font-size: 15px }
dialog[data-cad-ansatz] .example-info p { margin: 0 0 8px; flex: 1; color: var(--muted) }
[data-cad-ansatz=drive] { flex: none; margin: 12px 14px 0; font-variant-numeric: tabular-nums }
[data-cad-ansatz=drive] form { display: grid; gap: 7px }
[data-cad-ansatz=drive] strong { font-size: 14px }
[data-cad-ansatz=drive] input[type=range] { flex: 1; min-width: 0; margin: 0; padding: 0; border: 0; accent-color: var(--accent); cursor: ew-resize; touch-action: none }
[data-cad-ansatz=drive] .drive-feedback { min-height: 1.55em; font-size: 12px; color: var(--muted) }
[data-cad-ansatz=drive] input[type=number] { width: 100px; padding: 0 6px }
[data-cad-ansatz=drive] input[aria-invalid=true] { border-color: var(--dsw-alias-state-error-primary, #d92d20) }
@container cad-example (max-width: 980px) {
  [data-cad-space-drawer] {
    position: absolute; top: 0; right: 0; bottom: 0; z-index: 20;
    max-width: 100%; box-sizing: border-box; box-shadow: -8px 0 32px -12px #10182840;
  }
}
`

interface Drive {
  joint_id: number
  coordinate: string
  min: number
  max: number
  unit: string
}

interface Example {
  id: string
  title: string
  description: string
  group: string
  parts: number
  constraints: number
  dof: number
  drives: Drive[]
}

interface Catalog {
  items: Example[]
  groups: Record<string, string>
}

export interface DriveResult {
  applied: number
  reached: boolean
  stopped?: string
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Share one lazy catalog between the picker and the selected document. */
export function useAnsatzCatalog(enabled: boolean, preferCache = false) {
  const [data, setData] = useState<Catalog | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!enabled || data !== null) return
    const controller = new AbortController()
    setError(null)
    const url = '/dsh-cad/space/ansatz' + (preferCache && attempt === 0 ? '?cached=1' : '')
    void fetch(url, { signal: controller.signal })
      .then(async (response) => {
        const payload = await response.json().catch(() => null)
        if (!response.ok) throw new Error(payload?.error ?? `HTTP ${response.status}`)
        if (!Array.isArray(payload?.items) || !payload.groups) throw new Error('示例目录格式有误')
        if (!controller.signal.aborted) setData(payload as Catalog)
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(errorMessage(cause))
      })
    return () => controller.abort()
  }, [enabled, data, attempt, preferCache])
  return {
    data, error,
    retry() {
      setData(null)
      setAttempt((previous) => previous + 1)
    },
  }
}

type CatalogState = ReturnType<typeof useAnsatzCatalog>

function CatalogFeedback({ catalog }: { catalog: CatalogState }): JSX.Element {
  if (!catalog.error && !catalog.data) return <div role="status">正在加载示例目录…</div>
  return (
    <div role="alert">
      {catalog.error ? `无法加载示例目录，${catalog.error}` : '暂无可用的示例装配。'}
      <button type="button" onClick={catalog.retry}>重试</button>
    </div>
  )
}

function Thumbnail({ item }: { item: Example }): JSX.Element {
  const [failed, setFailed] = useState(false)
  return (
    <div className="example-thumbnail">
      {failed ? '缩略图暂不可用' : (
        <img
          alt={item.title}
          src={`/dsh-cad/space/ansatz/preview?id=${encodeURIComponent(item.id)}`}
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
        />
      )}
    </div>
  )
}

interface GalleryProps {
  catalog: CatalogState
  folder: string
  onImport(id: string): Promise<void>
  onClose(): void
}

export function AnsatzGallery({ catalog, folder, onImport, onClose }: GalleryProps): JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null)
  const [group, setGroup] = useState('')
  const [pending, setPending] = useState<Example | null>(null)
  const importing = useRef(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])

  const importExample = async (item: Example): Promise<void> => {
    if (importing.current) return
    importing.current = true
    setPending(item)
    setError(null)
    try {
      await onImport(item.id)
      onClose()
    } catch (cause) {
      importing.current = false
      setError(`导入「${item.title}」失败，${errorMessage(cause)}`)
      setPending(null)
    }
  }
  const available = catalog.data
  const items = available?.items ?? []
  const groups = Object.entries(available?.groups ?? {}).filter(([id]) => items.some((item) => item.group === id))
  const filters: [string, string][] = [['', '全部'], ...groups]
  return (
    <dialog
      ref={dialog}
      data-cad-ansatz="gallery"
      style={{ colorScheme: useCadTheme() }}
      aria-label="示例装配"
      onCancel={(event) => {
        event.preventDefault()
        if (!importing.current) onClose()
      }}
      onClick={(event) => { if (event.target === event.currentTarget && pending === null) onClose() }}
    >
      <header>
        <div className="example-row">
          <strong>示例装配</strong>
          <span className="example-caption">ModelScope · Ansatz Assembly</span>
          <button type="button" aria-label="关闭示例装配" disabled={pending !== null} onClick={onClose}>✕</button>
        </div>
        <div className="example-caption" title={folder}>导入到 {folder}，在右侧 CAD 面板中打开并调整关节。</div>
        {groups.length > 0 && (
          <nav aria-label="装配分组">
            {filters.map(([id, name]) => (
              <button type="button" key={id} disabled={pending !== null} aria-pressed={group === id} onClick={() => setGroup(id)}>
                {name} {id ? items.filter((item) => item.group === id).length : items.length}
              </button>
            ))}
          </nav>
        )}
        {error !== null && <div role="alert">{error}</div>}
        {pending && (
          <div role="status">
            正在导入并重建「{pending.title}」，复杂装配可能需要数十秒。
            <progress aria-label="正在导入装配" />
          </div>
        )}
      </header>
      <section key={group} aria-busy={pending !== null}>
        {items.length === 0 ? <CatalogFeedback catalog={catalog} /> : (
          items.filter((item) => group === '' || item.group === group).map((item) => (
            <article key={item.id}>
              <Thumbnail item={item} />
              <div className="example-info">
                <div className="example-caption">{available?.groups[item.group] ?? item.group}</div>
                <strong>{item.title}</strong>
                <p>{item.description}</p>
                <div className="example-row">
                  <span className="example-caption">{item.parts} 刚体 · {item.constraints} 约束 · {item.dof} 自由度</span>
                  <button
                    type="button" className="example-primary" disabled={pending !== null}
                    aria-label={`导入${item.title}`} onClick={() => { void importExample(item) }}
                  >
                    {pending?.id === item.id ? '导入中…' : '导入并打开'}
                  </button>
                </div>
              </div>
            </article>
          ))
        )}
      </section>
    </dialog>
  )
}

function readable(value: number): string {
  return String(Number(value.toFixed(4)))
}

function driveName(drive: Drive): string {
  const label = drive.coordinate === 'rotation' ? '旋转' : drive.coordinate === 'slide' ? '滑动' : drive.coordinate
  return `关节 ${drive.joint_id} · ${label}`
}

interface DriveProps {
  catalog: CatalogState
  exampleId: string
  docId: string
  version: number
  initial?: { index: number; target: number }
  onPose(pose: DrivePose | null): void
  onDrive(index: number, target: number, expectedVersion: number): Promise<DriveResult>
}

export function AnsatzDrive({ catalog, exampleId, docId, version, initial, onPose, onDrive }: DriveProps): JSX.Element {
  const [index, setIndex] = useState(initial?.index ?? 0)
  const [target, setTarget] = useState(String(initial?.target ?? 0))
  const [pending, setPending] = useState(false)
  const driving = useRef(false)
  const saved = useRef(initial)
  const pointer = useRef<number | null>(null)
  const cancelled = useRef(false)
  const gesture = useRef<{ version: number; target: number } | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>()
  const [dragging, setDragging] = useState(false)
  const [preview] = useState(() => createDrivePreview(
    pose => { onPose(pose); setError(null) },
    cause => setError(`预览失败，${errorMessage(cause)}`),
  ))
  const [result, setResult] = useState<DriveResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const item = catalog.data?.items.find((entry) => entry.id === exampleId)
  const drive = item?.drives[index]
  const value = Number(target)
  const valid = drive !== undefined && target.trim() !== '' && Number.isFinite(value) && value >= drive.min && value <= drive.max

  useEffect(() => () => {
    clearTimeout(timer.current)
    preview.cancel()
  }, [preview])

  const restore = (): void => {
    onPose(null)
    setTarget(String(saved.current?.index === index ? saved.current.target : 0))
  }

  const apply = async (requested: number, expectedVersion = version): Promise<void> => {
    if (driving.current || !expectedVersion) return
    preview.cancel()
    driving.current = true
    setPending(true)
    setResult(null)
    setError(null)
    try {
      const outcome = await onDrive(index, requested, expectedVersion)
      saved.current = { index, target: outcome.applied }
      setResult(outcome)
      setTarget(String(outcome.applied))
    } catch (cause) {
      restore()
      setError(`驱动失败，${errorMessage(cause)}`)
    } finally {
      driving.current = false
      setPending(false)
    }
  }
  // Pointer release, blur and the keyboard debounce may all fire on the same
  // interaction. Take the final value only once, independent of React batching.
  const finish = (cancel = false): void => {
    clearTimeout(timer.current)
    if (cancel && pointer.current !== null) cancelled.current = true
    pointer.current = null
    const last = gesture.current
    gesture.current = null
    if (!last) return
    setDragging(false)
    if (cancel) {
      preview.cancel()
      restore()
      setError(null)
    } else {
      void apply(last.target, last.version)
    }
  }

  // Native range inputs keep delivering input events until the pointer is
  // released, even if Escape was pressed while the thumb was still moving.
  useEffect(() => {
    if (!dragging) return
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      finish(true)
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  }, [dragging])

  const disabled = pending || !version
  return (
    <div data-cad-ansatz="drive" style={{ colorScheme: useCadTheme() }}>
      {!catalog.data?.items.length ? <CatalogFeedback catalog={catalog} /> : !item || !drive ? (
        <div role="alert">此示例暂无可用驱动。<button type="button" onClick={catalog.retry}>刷新目录</button></div>
      ) : (
        <form onSubmit={(event) => {
          event.preventDefault()
          if (gesture.current) finish()
          else if (valid && !disabled) void apply(value)
        }} noValidate>
          <div className="example-row">
            <strong>装配驱动</strong>
            {item.drives.length === 1 ? <span>{driveName(drive)}</span> : (
              <select
                aria-label="选择驱动" disabled={disabled || dragging} value={index}
                onChange={(event) => {
                  const next = Number(event.target.value)
                  setIndex(next)
                  setTarget(String(saved.current?.index === next ? saved.current.target : 0))
                  setResult(null)
                  setError(null)
                }}
              >
                {item.drives.map((entry, i) => <option key={i} value={i}>{driveName(entry)}</option>)}
              </select>
            )}
          </div>
          {item.drives.length > 1 && <div className="example-caption">各驱动独立运行，调整时会重置其他驱动。</div>}
          <div className="example-row">
            <input
              type="range" aria-label="驱动行程" disabled={disabled} min={drive.min} max={drive.max}
              step="any" value={valid ? value : 0}
              onPointerDown={(event) => {
                if (!event.isPrimary || event.button !== 0) return
                cancelled.current = false
                pointer.current = event.pointerId
                clearTimeout(timer.current)
                event.currentTarget.setPointerCapture(event.pointerId)
              }}
              onPointerUp={event => {
                cancelled.current = false
                if (pointer.current === event.pointerId) finish()
              }}
              onLostPointerCapture={event => { if (pointer.current === event.pointerId) finish() }}
              onPointerCancel={event => { if (pointer.current === event.pointerId) finish(true) }}
              onBlur={() => finish()}
              onKeyDown={event => { if (event.key !== 'Escape') cancelled.current = false }}
              onChange={(event) => {
                if (cancelled.current || driving.current) return
                const next = event.target.valueAsNumber
                const target = next === drive.min || next === drive.max ? next
                  : Math.max(drive.min, Math.min(drive.max, Number(next.toFixed(4))))
                const expectedVersion = gesture.current?.version ?? version
                gesture.current = { target, version: expectedVersion }
                setTarget(String(target))
                setDragging(true)
                setError(null)
                setResult(null)
                preview.move({ id: docId, drive: index, target, expectedVersion })
                if (pointer.current === null) {
                  clearTimeout(timer.current)
                  timer.current = setTimeout(() => finish(), 220)
                }
              }}
            />
            <input
              type="number" aria-label={`目标值 (${drive.unit})`} disabled={disabled} aria-invalid={!valid}
              min={drive.min} max={drive.max} step="any" value={target}
              onChange={(event) => { setResult(null); setError(null); setTarget(event.target.value) }}
              onKeyDown={event => {
                if (event.key === 'Escape') { restore(); setError(null) }
                if (event.key === 'Enter') {
                  event.preventDefault()
                  if (valid) void apply(value)
                }
              }}
            />
            <span>{drive.unit}</span>
          </div>
          <div className="example-row">
            <span className="example-caption" aria-live="polite">
              {valid ? '目标范围 ' : '请输入范围内的值 '}{readable(drive.min)} 至 {readable(drive.max)} {drive.unit}
            </span>
            <button type="button" disabled={disabled || dragging} onClick={() => { void apply(0) }}>回零</button>
          </div>
          <div className="drive-feedback" role="status">
            {error ? <span role="alert">{error}</span> : pending ? '正在保存最终姿态…'
              : dragging ? '实时预览中，松开保存，Esc 取消'
              : result ? `已保存 ${readable(result.applied)} ${drive.unit}`
              : '拖动实时预览，松开保存。输入数值后按回车。'}
          </div>
        </form>
      )}
    </div>
  )
}

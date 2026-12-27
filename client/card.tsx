/**
 * The cad_view tool card: fetches the scene JSON projected by the tool's
 * presentationMeta and renders the 3D or 2D viewport inline in the chat.
 * Every settled CAD card also feeds the right-side details panel's
 * "latest model" memory.
 */
import React from 'react'
import type { CadViewMeta } from './scene-types.js'
import { readMeta, rememberLatest, useScene, Viewport, styles } from './viewport.js'

export interface ToolCallBlockLike {
  kind: 'tool-call' | 'tool-result'
  meta?: unknown
  isError?: boolean
  error?: { message?: string }
}

export interface CadCardProps {
  callId: string
  toolName: string
  block: ToolCallBlockLike
  cwd?: string
}

const VIEWPORT_HEIGHT = 360

export function CadCard({ block }: CadCardProps): JSX.Element {
  const running = block.kind === 'tool-call'
  // readMeta returns null for a settled non-CAD block (e.g. an errored call).
  const meta = running ? undefined : (readMeta(block) ?? undefined)
  const { scene, error } = useScene(meta?.sceneUrl)

  React.useEffect(() => { if (meta) rememberLatest(meta) }, [meta])

  if (meta === undefined) {
    // Running state or a result without our metadata: show a quiet placeholder.
    return <div style={styles.placeholder}>{running ? 'Converting CAD…' : 'CAD result'}</div>
  }

  return (
    <div style={cardStyles.card}>
      <div style={cardStyles.header}>
        <span style={cardStyles.title}>{meta.title}</span>
        <span style={cardStyles.stats}>{statsLine(meta)}</span>
      </div>
      <Viewport scene={scene} error={error} height={VIEWPORT_HEIGHT} lazy />
      <div style={cardStyles.footer}>
        {scene === null
          ? (meta.sceneUrl === undefined ? 'headless composition: viewer unavailable, see summary above' : 'loading geometry…')
          : footerLine(scene)}
      </div>
    </div>
  )
}

/**
 * Compact one-line stand-in for the inline viewport: the resident side panel
 * is the single CAD display area, so the chat row only records what the call
 * produced. Still feeds the panel's latest-model memory — it is the panel's
 * fallback channel on hosts without the sessions service.
 */
export function CadCallRow({ block }: CadCardProps): JSX.Element {
  const running = block.kind === 'tool-call'
  const meta = running ? undefined : (readMeta(block) ?? undefined)

  React.useEffect(() => { if (meta) rememberLatest(meta) }, [meta])

  if (meta === undefined) {
    return <div style={styles.placeholder}>{running ? 'Converting CAD…' : 'CAD result'}</div>
  }
  return (
    <div style={rowStyles.row}>
      <span style={rowStyles.title}>{meta.title}</span>
      <span style={rowStyles.stats}>{statsLine(meta)}</span>
      <span style={rowStyles.hint}>在右侧 CAD 面板查看</span>
    </div>
  )
}

function statsLine(meta: CadViewMeta): string {
  if (!meta.stats) return ''
  if (meta.kind === '3d') {
    const parts: string[] = []
    if (meta.stats.meshes !== undefined) parts.push(`${meta.stats.meshes} part${meta.stats.meshes === 1 ? '' : 's'}`)
    if (typeof meta.stats.triangles === 'number') parts.push(`${meta.stats.triangles.toLocaleString()} triangles`)
    return parts.join(' · ')
  }
  if (typeof meta.stats.entities === 'number') return `${meta.stats.entities.toLocaleString()} entities`
  return ''
}

function footerLine(scene: Parameters<typeof Viewport>[0]['scene'] & {}): string {
  if (scene === null) return ''
  if (scene.kind === '3d') {
    const bounds = scene.bounds
    const size = [
      bounds.max.x - bounds.min.x,
      bounds.max.y - bounds.min.y,
      bounds.max.z - bounds.min.z,
    ].map((value) => value.toFixed(2))
    return `size ${size.join(' × ')} ${scene.units === 'unitless' ? '' : scene.units}`.trim()
  }
  const bounds = scene.bounds
  const size = [(bounds.max.x - bounds.min.x).toFixed(2), (bounds.max.y - bounds.min.y).toFixed(2)]
  const layers = scene.layers.length > 0 ? ` · ${scene.layers.length} layers` : ''
  return `extent ${size.join(' × ')}${layers}`
}

const cardStyles: Record<string, React.CSSProperties> = {
  card: {
    border: '1px solid var(--dsw-alias-border-l1, #d7dbe0)',
    borderRadius: 10,
    margin: '6px 0',
    overflow: 'hidden',
    display: 'flex',
    flexDirection: 'column',
    maxWidth: 720,
    background: 'var(--dsw-alias-bg-base, #fff)',
  },
  header: {
    display: 'flex',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: 12,
    padding: '8px 12px',
  },
  title: { fontWeight: 600, fontSize: 13 },
  stats: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary, #6b7280)' },
  footer: {
    borderTop: '1px solid var(--dsw-alias-border-l1, #e5e7eb)',
    color: 'var(--dsw-alias-label-tertiary, #6b7280)',
    fontSize: 11,
    padding: '5px 12px',
  },
}

const rowStyles: Record<string, React.CSSProperties> = {
  row: {
    display: 'flex',
    alignItems: 'baseline',
    gap: 10,
    margin: '4px 0',
    padding: '6px 12px',
    border: '1px solid var(--dsw-alias-border-l1, #d7dbe0)',
    borderRadius: 8,
    maxWidth: 720,
    // `--dsw-alias-bg-subtle` is not defined by DSH's theme tokens (0.3.x),
    // so the old literal fallback painted a near-white bar in dark themes.
    // `bg-layer-1` is a real host surface token and is also rewritten by
    // wallpaper/glass themes; pair it with the matching primary label color.
    background: 'var(--dsw-alias-bg-layer-1, transparent)',
    color: 'var(--dsw-alias-label-primary, currentColor)',
  },
  title: { fontWeight: 600, fontSize: 12.5 },
  stats: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary, #6b7280)' },
  hint: {
    marginLeft: 'auto',
    fontSize: 11,
    color: 'var(--dsw-alias-label-tertiary, #9ca3af)',
    whiteSpace: 'nowrap',
  },
}

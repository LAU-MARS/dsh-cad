/**
 * dsh-cad client plugin:
 * - compact one-line rows for the cad_* tool calls in the chat flow (the
 *   resident panel is the single CAD display area; every settled row also
 *   feeds the latest-CAD memory behind the panel's fallback channel);
 * - the resident CAD display panel, mounted as a host rightbar PANE through
 *   the sidebar-right tab system (dsh ≥0.2.x — the host's docking kit owns
 *   width/collapse/float/fullscreen and remembers the open tab per session).
 *   Hosts without the pane system mount no panel.
 * - the CAD 空间 (workspace drive) as a host-global left-sidebar panel plus
 *   its full-screen main page (same two-stage path the host plugins use).
 */
import React from 'react'
import type { JSX } from 'react'
import type { CadCardProps } from './card.js'
import { CadCallRow } from './card.js'
import { mountCadPanel } from './pane.js'
import type { SessionsLike } from './sidepanel.js'
import { CAD_SPACE_PANEL_ID, CadSpaceGlyph, CadSpacePage, refreshSpaceSnapshot, spaceWorkspaceRoot } from './cad-space.js'
import type { CadSpacePageProps } from './cad-space.js'
import { configureCadPane } from './open-cad-pane.js'

export const inject = ['slots']

interface SlotsService {
  inject(slot: string, register: () => unknown): () => void
  register(options: {
    name: string; key?: string; id?: string; label?: string | (() => string)
    priority?: number; locale?: string; order?: number
  }, component: (props: never) => JSX.Element): unknown
}

interface ClientContext {
  slots: SlotsService
  get?: (name: string) => unknown
}

/** Every tool whose chat card is the CAD viewport. */
const CAD_TOOL_KEYS = [
  'cad_view',
  'cad_create_prim',
  'cad_extrude_profile',
  'cad_revolve',
  'cad_chamfer',
  'cad_shell',
  'cad_draft',
  'cad_pattern',
  'cad_loft',
  'cad_sweep',
  'cad_boolean',
  'cad_fillet',
  'cad_transform',
  'cad_export',
  'cad_delete',
  'cad_volume',
  'cad_freecad',
  'cad_image_profile',
  'cad_drawing',
  'cad_assembly_insert',
  'cad_assembly_move',
  'cad_assembly_remove',
  'cad_ansatz_import',
  'cad_ansatz_drive',
  'cad_doc_open',
  'cad_constraint',
  'cad_solve',
  'cad_motion',
]

export function apply(ctx: ClientContext): void {
  // Entry-crash supervision (the slots' onEntryError seam): render-time
  // failures abdicate an entry silently, so mirror them on the document —
  // the CadErrorBoundary data-cad-err pattern — for diagnosable drift.
  const supervised = ctx.slots as typeof ctx.slots & {
    onEntryError?: (fn: (key: string, entry: unknown, error: unknown, info: { abdicated: boolean }) => void) => () => void
  }
  supervised.onEntryError?.((key, _entry, error, info) => {
    try {
      document.documentElement.setAttribute(
        'data-cad-slot-crash',
        `${key}:${String(error instanceof Error ? error.message : error).slice(0, 160)}:abd=${String(info.abdicated)}`,
      )
    } catch { /* non-DOM host */ }
  })

  // Chat tool rows: keyed toolview entries (a keyed hit replaces the generic
  // row). `locale` tags the entry for the conversation namespace's `t` seat.
  for (const key of CAD_TOOL_KEYS) {
    ctx.slots.inject('tool.call.toolview', () =>
      ctx.slots.register({ name: 'tool.call.toolview', key, locale: 'conversation' }, CadCallRow as unknown as (props: never) => JSX.Element),
    )
  }

  // The resident CAD panel. `ctx.get(name)` is the optional-service
  // convention. The host rightbar pane (sidebar-right tab system): layout,
  // collapse, float, fullscreen, and per-session open state are the host's,
  // with zero self-measured positioning; the service lookup retries over the
  // first ~1.6s because this plugin activates before the sidebar-right
  // package provides it, and hosts without the pane system mount no panel.
  // (`ctx.get('sessions')` is the live conversation feed behind the panel's
  // model tracking; without it the panel falls back to the card-fed
  // latest-CAD memory. Direct `ctx.sessions` access would throw — the
  // property requires declaring an inject.)
  const sessions = ctx.get?.('sessions') as SessionsLike | undefined
  configureCadPane(ctx, spaceWorkspaceRoot)
  mountCadPanel(ctx, sessions)

  // The CAD 空间 (workspace drive): a host-global left-sidebar panel entry
  // (sidebar.panellist, id 'cad-space', order 5 → below 插件 / above 自动化任务)
  // plus the matching `main` keyed page. Both are optional-service lookups:
  // hosts without the layout/slots packages (dsh < 0.2.x) simply render no
  // drive entry, exactly like the rightbar pane above.
  try {
    ctx.slots.inject('sidebar.panellist', () =>
      ctx.slots.register(
        { name: 'sidebar.panellist', id: CAD_SPACE_PANEL_ID, order: 5, label: () => 'CAD 空间' },
        function CadSpacePanelIcon(props: { size?: number }): JSX.Element {
          return <CadSpaceGlyph size={props.size ?? 16} />
        } as unknown as (props: never) => JSX.Element,
      ))
    ctx.slots.inject('main', () =>
      ctx.slots.register(
        { name: 'main', key: CAD_SPACE_PANEL_ID },
        function CadSpaceMain(props: Record<string, unknown>): JSX.Element {
          return (
            <CadSpacePage
              ctx={ctx}
              useSessions={typeof props.useSessions === 'function'
                ? props.useSessions as CadSpacePageProps['useSessions']
                : undefined}
            />
          )
        } as unknown as (props: never) => JSX.Element,
      ))
    // Pre-warm the snapshot poll so opening the drive is instant.
    void refreshSpaceSnapshot()
  } catch {
    /* a host without these slots renders no drive entry */
  }
}

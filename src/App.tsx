/**
 * VidUp — application shell.
 *
 * Home screen when no project is open; otherwise the title bar, the active
 * workspace, the inspector dock (resizable, collapsible) and the status bar.
 * Global keyboard shortcuts live here; workspace-specific keys (blade tool…)
 * live in the workspace components.
 */
import { useEffect, useRef, useState } from 'react';
import { store, useApp, type WorkspaceId } from './core/store';
import { TitleBar } from './components/TitleBar';
import { CommandPalette } from './components/CommandPalette';
import { ContextMenuHost, ToastHost } from './components/Modal';
import { HomeScreen } from './components/HomeScreen';
import { Inspector } from './components/Inspector';
import { activeTimeline, timelineDuration } from './core/types';
import { togglePlayback, seek } from './engine/playback';
import { formatDuration, uid, clamp } from './core/format';
import { MediaWorkspace } from './workspaces/Media';
import { EditWorkspace } from './workspaces/Edit';
import { ColorWorkspace } from './workspaces/Color';
import { FusionWorkspace } from './workspaces/Fusion';
import { AudioWorkspace } from './workspaces/Audio';
import { MotionWorkspace } from './workspaces/Motion';
import { EffectsWorkspace } from './workspaces/Effects';
import { DeliverWorkspace } from './workspaces/Deliver';
import { ProjectWorkspace } from './workspaces/Project';
import { GraphicsWorkspace } from './workspaces/Graphics';
import { ReviewWorkspace } from './workspaces/Review';

const WORKSPACES: Record<WorkspaceId, () => React.ReactElement | null> = {
  media: MediaWorkspace,
  edit: EditWorkspace,
  color: ColorWorkspace,
  fusion: FusionWorkspace,
  audio: AudioWorkspace,
  motion: MotionWorkspace,
  effects: EffectsWorkspace,
  deliver: DeliverWorkspace,
  project: ProjectWorkspace,
  graphics: GraphicsWorkspace,
  review: ReviewWorkspace,
};

export default function App() {
  const state = useApp();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(() => localStorage.getItem('vidup.inspector') !== '0');
  const [inspectorWidth, setInspectorWidth] = useState(() => {
    const n = Number(localStorage.getItem('vidup.inspectorWidth'));
    return Number.isFinite(n) && n >= 240 ? Math.min(480, n) : 300;
  });

  // boot the store (loads recent projects, favorites)
  useEffect(() => { void store.boot(); }, []);

  // autosave tick — the store enforces the per-project interval; we poll
  useEffect(() => {
    const id = window.setInterval(() => { void store.autosaveTick(); }, 30_000);
    const flush = () => { void store.saveNow(); };
    window.addEventListener('beforeunload', flush);
    return () => { window.clearInterval(id); window.removeEventListener('beforeunload', flush); };
  }, []);

  // global shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable === true;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key;

      if (mod && (key === 'k' || key === 'K')) { e.preventDefault(); setPaletteOpen(v => !v); return; }
      if (mod && (key === 's' || key === 'S')) { e.preventDefault(); void store.saveNow().then(() => store.toast('Saved', 'success')); return; }
      if (typing) return;

      if (mod && (key === 'z' || key === 'Z')) { e.preventDefault(); if (e.shiftKey) store.redo(); else store.undo(); return; }
      if (mod && (key === 'y' || key === 'Y')) { e.preventDefault(); store.redo(); return; }
      if (mod && (key === 'a' || key === 'A')) { e.preventDefault(); const p = store.state.project; if (p) store.setSelection(activeTimeline(p).clips.map(c => c.id)); return; }
      if (mod && (key === 'd' || key === 'D')) { e.preventDefault(); store.duplicateSelection(); return; }
      if (mod && (key === 'c' || key === 'C')) { e.preventDefault(); store.copySelection(); return; }
      if (mod && (key === 'x' || key === 'X')) { e.preventDefault(); store.cutSelection(); return; }
      if (mod && (key === 'v' || key === 'V')) { e.preventDefault(); store.paste(); return; }
      if (mod && (key === 'e' || key === 'E')) { e.preventDefault(); store.setWorkspace('deliver'); return; }

      if (!mod) {
        switch (key) {
          case ' ':
            if (tag === 'BUTTON') return; // don't steal button activation
            e.preventDefault();
            togglePlayback();
            return;
          case 'Delete':
          case 'Backspace':
            e.preventDefault();
            store.deleteSelection(e.shiftKey);
            return;
          case 'Home': e.preventDefault(); seek(0); return;
          case 'End': {
            e.preventDefault();
            const p = store.state.project;
            if (p) seek(timelineDuration(activeTimeline(p)));
            return;
          }
          case 'ArrowLeft': {
            e.preventDefault();
            const p = store.state.project;
            const fps = p?.settings.fps ?? 30;
            seek(Math.max(0, store.time.current - (e.shiftKey ? 1 : 1 / fps)));
            return;
          }
          case 'ArrowRight': {
            e.preventDefault();
            const p = store.state.project;
            const fps = p?.settings.fps ?? 30;
            seek(store.time.current + (e.shiftKey ? 1 : 1 / fps));
            return;
          }
          case 's': case 'S': store.splitAtPlayhead(); return;
          case 'm': case 'M': store.update('Add marker', proj => {
            const t = activeTimeline(proj);
            t.markers.push({ id: uid(), time: store.time.current, name: `Marker ${t.markers.length + 1}`, color: '#e8b13c' });
          }); return;
          case 'i': case 'I': store.update('Set range in', proj => { activeTimeline(proj).exportRangeIn = store.time.current; }); return;
          case 'o': case 'O': store.update('Set range out', proj => { activeTimeline(proj).exportRangeOut = store.time.current; }); return;
          case 'n': case 'N': store.setSnapEnabled(!store.state.snapEnabled); return;
          case 'l': case 'L': store.setLoopPlayback(!store.state.loopPlayback); return;
          case 'Escape': store.setSelection([]); return;
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // inspector dock resize
  const resizeDrag = useRef<{ startX: number; startW: number } | null>(null);
  const onResizeStart = (e: React.PointerEvent) => {
    e.preventDefault();
    resizeDrag.current = { startX: e.clientX, startW: inspectorWidth };
    const onMove = (ev: PointerEvent) => {
      if (!resizeDrag.current) return;
      const w = clamp(resizeDrag.current.startW + (resizeDrag.current.startX - ev.clientX), 240, 480);
      setInspectorWidth(w);
    };
    const onUp = () => {
      resizeDrag.current = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      setInspectorWidth(w => { localStorage.setItem('vidup.inspectorWidth', String(w)); return w; });
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };
  const toggleInspector = () => setInspectorOpen(v => {
    localStorage.setItem('vidup.inspector', v ? '0' : '1');
    return !v;
  });

  if (!state.booted) {
    return (
      <div className="boot-screen">
        <div className="boot-logo">VID<span>UP</span></div>
        <div className="boot-sub">Loading…</div>
      </div>
    );
  }

  if (!state.project) {
    return (
      <div className="app">
        <HomeScreen />
        <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
        <ContextMenuHost />
        <ToastHost />
      </div>
    );
  }

  const ActiveWorkspace = WORKSPACES[state.workspace] ?? EditWorkspace;
  const tl = activeTimeline(state.project);
  const dur = timelineDuration(tl);

  return (
    <div className="app">
      <TitleBar onOpenPalette={() => setPaletteOpen(true)} />
      <div className="workspace-row">
        <main className="workspace-host">
          <ActiveWorkspace />
        </main>
        {inspectorOpen && (
          <>
            <div className="dock-resize" onPointerDown={onResizeStart} title="Drag to resize inspector" />
            <aside className="inspector-dock" style={{ width: inspectorWidth }}>
              <Inspector />
            </aside>
          </>
        )}
      </div>
      <div className="statusbar">
        <span className="status-item" title={`${state.project.settings.width}×${state.project.settings.height} @ ${state.project.settings.fps}fps`}>
          {state.project.settings.width}×{state.project.settings.height} · {state.project.settings.fps}fps
        </span>
        <span className="status-item">{tl.name} · {tl.clips.length} clips · {formatDuration(dur)}</span>
        {state.importing > 0 && <span className="status-item importing">Importing {state.importing} file(s)…</span>}
        {state.missingCount > 0 && <span className="status-item missing">⚠ {state.missingCount} missing media</span>}
        <span className="status-spacer" />
        <button className="status-btn" onClick={toggleInspector} title="Toggle inspector dock">{inspectorOpen ? 'Hide' : 'Show'} Inspector</button>
        <span className={`status-item ${state.dirty ? 'dirty' : 'saved'}`}>{state.dirty ? '● Unsaved changes' : state.lastSavedAt ? `Saved ${new Date(state.lastSavedAt).toLocaleTimeString()}` : 'All changes saved'}</span>
      </div>
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
      <ContextMenuHost />
      <ToastHost />
    </div>
  );
}

import { useApp, store, type WorkspaceId } from '../core/store';
import { WORKSPACE_NAMES } from '../core/commands';
import { useState } from 'react';
import { Modal } from './Modal';
import { newTimeline } from '../core/types';

const WORKSPACE_ORDER: WorkspaceId[] = ['media', 'edit', 'color', 'fusion', 'audio', 'motion', 'effects', 'deliver', 'project', 'graphics', 'review'];

export function TitleBar({ onOpenPalette }: { onOpenPalette: () => void }) {
  const state = useApp();
  const p = state.project;
  const [timelinePicker, setTimelinePicker] = useState(false);
  const activeTl = p?.timelines.find(t => t.id === p.activeTimelineId);

  return (
    <header className="titlebar">
      <div className="logo" title="VidUp — completely free, local-first video editing">
        <svg width="26" height="26" viewBox="0 0 64 64" aria-hidden>
          <rect width="64" height="64" rx="12" fill="#1a1c20" />
          <path d="M10 46V18l14 14z" fill="#e8b13c" />
          <path d="M30 46V18l14 14z" fill="#f4e9d0" />
          <path d="M50 46V18l8 8v20z" fill="#3fa7ff" />
        </svg>
        <span>Vid<b>Up</b><small>FREE · LOCAL · NO AI</small></span>
      </div>

      {p && (
        <button className="project-chip" title="Switch timeline / project home" onClick={() => setTimelinePicker(v => !v)}>
          <span className={`save-dot ${state.dirty ? 'dirty' : 'saved'}`} title={state.dirty ? 'Unsaved changes' : 'All changes saved'} />
          <span>
            <div className="name">{p.name}</div>
            <div className="sub">{activeTl?.name ?? 'Timeline'} · {p.settings.width}×{p.settings.height} · {p.settings.fps}fps</div>
          </span>
        </button>
      )}
      {!p && <button className="btn btn-ghost" onClick={onOpenPalette} disabled><span style={{ color: 'var(--text-2)' }}>No project open</span></button>}

      <nav className="ws-tabs" role="tablist" aria-label="Workspaces">
        {WORKSPACE_ORDER.map(id => (
          <button
            key={id}
            role="tab"
            aria-selected={state.workspace === id}
            className={`ws-tab${state.workspace === id ? ' active' : ''}`}
            onClick={() => store.setWorkspace(id)}
          >
            {WORKSPACE_NAMES[id]}
          </button>
        ))}
      </nav>

      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <button className="btn btn-icon btn-ghost" title="Undo (Ctrl+Z)" onClick={() => store.undo()} disabled={!state.canUndo}>↶</button>
        <button className="btn btn-icon btn-ghost" title="Redo (Ctrl+Shift+Z)" onClick={() => store.redo()} disabled={!state.canRedo}>↷</button>
        <button className="btn btn-icon btn-ghost" title={`Snapping ${state.snapEnabled ? 'on' : 'off'} (N)`} onClick={() => store.setSnapEnabled(!state.snapEnabled)}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke={state.snapEnabled ? '#e8b13c' : '#a8a69e'} strokeWidth="2.4" strokeLinecap="round"><path d="M4 4v7a8 8 0 0 0 16 0V4" /><path d="M4 4h4v6H4zM16 4h4v6h-4z" fill={state.snapEnabled ? '#e8b13c' : 'none'} stroke="none"/></svg>
        </button>
        <button className="btn btn-ghost" title="Command palette (Ctrl+K)" onClick={onOpenPalette}><kbd className="kbd">Ctrl</kbd> K</button>
        <button className="btn btn-accent" title="Export video (Ctrl+E)" onClick={() => store.setWorkspace('deliver')}>⬆ Export</button>
        {p && <button className="btn btn-icon btn-ghost" title="Close to Project Manager" onClick={() => void store.closeToHome()}>⏏</button>}
      </div>

      {timelinePicker && p && (
        <Modal title="Project · Timelines" onClose={() => setTimelinePicker(false)} width={520}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div className="inspector-title">Timelines in this project</div>
            {p.timelines.map(tl => (
              <div key={tl.id} style={{ display: 'flex', alignItems: 'center', gap: 8, background: tl.id === p.activeTimelineId ? 'var(--bg-3)' : 'transparent', borderRadius: 6, padding: '6px 8px' }}>
                <button
                  className="btn btn-ghost"
                  style={{ flex: 1, justifyContent: 'flex-start', color: tl.id === p.activeTimelineId ? 'var(--accent)' : undefined }}
                  onClick={() => { store.update('Switch timeline', proj => { proj.activeTimelineId = tl.id; }, { undo: false }); setTimelinePicker(false); }}
                >
                  ▤ {tl.name}{tl.id === p.activeTimelineId ? '  ●' : ''}
                </button>
                <span style={{ fontSize: 10, color: 'var(--text-2)' }}>{tl.clips.length} clips</span>
                <button className="btn btn-sm btn-ghost" title="Rename timeline" onClick={() => {
                  const name = window.prompt('Timeline name', tl.name);
                  if (name?.trim()) store.update('Rename timeline', proj => { const t = proj.timelines.find(x => x.id === tl.id); if (t) t.name = name.trim(); });
                }}>✎</button>
                <button className="btn btn-sm btn-ghost" title="Duplicate timeline" onClick={() => {
                  store.update('Duplicate timeline', proj => {
                    const src = proj.timelines.find(x => x.id === tl.id);
                    if (!src) return;
                    const copy = JSON.parse(JSON.stringify(src));
                    copy.id = crypto.randomUUID();
                    copy.name = `${src.name} copy`;
                    copy.clips = copy.clips.map((c: { id: string }) => ({ ...c, id: crypto.randomUUID() }));
                    proj.timelines.push(copy);
                  });
                }}>⧉</button>
              </div>
            ))}
            <button className="btn" onClick={() => {
              store.update('New timeline', proj => {
                const tl = newTimeline(`Timeline ${proj.timelines.length + 1}`);
                proj.timelines.push(tl);
                proj.activeTimelineId = tl.id;
              });
              setTimelinePicker(false);
            }}>+ New Timeline</button>
          </div>
        </Modal>
      )}
    </header>
  );
}

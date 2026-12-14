import { useEffect, useRef, useState } from 'react';
import { store, useApp } from '../core/store';
import { Modal } from '../components/Modal';
import { storage } from '../core/storage';
import { formatBytes, formatDuration } from '../core/format';
import { deserializeProject } from '../core/projectFile';
import type { ExportSettings } from '../core/types';

const RES_PRESETS = [
  { label: '1080p (1920×1080)', w: 1920, h: 1080 },
  { label: '720p (1280×720)', w: 1280, h: 720 },
  { label: '4K (3840×2160)', w: 3840, h: 2160 },
  { label: 'Vertical 1080×1920', w: 1080, h: 1920 },
  { label: 'Square 1080×1080', w: 1080, h: 1080 },
  { label: '8K (7680×4320)', w: 7680, h: 4320 },
];
const FPS_PRESETS = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60];

export function HomeScreen() {
  const state = useApp();
  const [newOpen, setNewOpen] = useState(false);
  const [name, setName] = useState('Untitled Project');
  const [res, setRes] = useState(0);
  const [fps, setFps] = useState(30);
  const [usage, setUsage] = useState<{ usage: number; quota: number } | null>(null);
  const importRef = useRef<HTMLInputElement>(null);

  useEffect(() => { void store.refreshRecentProjects(); }, []);
  useEffect(() => { void storage.estimate().then(setUsage).catch(() => setUsage(null)); }, []);

  const create = async () => {
    const p = RES_PRESETS[res];
    setNewOpen(false);
    await store.newProject(name.trim() || 'Untitled Project', p.w, p.h, fps);
  };

  const importFile = async (file: File) => {
    try {
      const text = await file.text();
      const { project, restoredAssets } = await deserializeProject(text);
      // always open the imported project as a fresh save under a new id? No —
      // keep its id; storage put is idempotent for identical content and the
      // user was asked on their side via the open-after-import flow.
      await storage.saveProject(project);
      await store.openProject(project.id);
      store.toast(`Imported "${project.name}" (${restoredAssets} media restored)`, 'success');
    } catch (err) {
      store.toast(`Import failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  return (
    <div className="home-root">
      <div className="home-inner">
        {/* brand */}
        <div className="home-brand">
          <div className="home-logo">
            <svg width="64" height="64" viewBox="0 0 64 64" fill="none" aria-hidden="true">
              <rect x="2" y="2" width="60" height="60" rx="14" fill="#17191d" stroke="#e8b13c" strokeWidth="2.5" />
              <path d="M24 20 L46 32 L24 44 Z" fill="#e8b13c" />
              <circle cx="47" cy="17" r="4" fill="#e8b13c" opacity="0.85" />
            </svg>
          </div>
          <div>
            <div className="home-title">VID<span className="home-accent">UP</span></div>
            <div className="home-tagline">Professional browser video editor — cut, color, mix, composite, export. No subscription, no cloud, no compromise.</div>
          </div>
        </div>

        {/* primary actions */}
        <div className="home-actions">
          <button className="home-cta" onClick={() => setNewOpen(true)}>
            <span className="home-cta-glyph">＋</span>
            <span><strong>New Project</strong><em>Pick resolution &amp; frame rate</em></span>
          </button>
          <button className="home-cta" onClick={() => importRef.current?.click()}>
            <span className="home-cta-glyph">⇩</span>
            <span><strong>Import Project</strong><em>.vidup project file</em></span>
          </button>
          <input ref={importRef} type="file" accept=".vidup,.json" style={{ display: 'none' }} onChange={e => { const f = e.target.files?.[0]; if (f) void importFile(f); e.target.value = ''; }} />
        </div>

        {/* recent projects */}
        <div className="home-recent-head">
          <span>Recent Projects</span>
          <span className="home-storage">{usage ? `Storage: ${formatBytes(usage.usage)} used of ${formatBytes(usage.quota)}` : ''}</span>
        </div>
        {state.recentProjects.length === 0 ? (
          <div className="empty-state home-empty">No projects yet — create your first one.<br /><span style={{ fontSize: 11 }}>Everything is stored locally in your browser (IndexedDB). Nothing leaves this machine.</span></div>
        ) : (
          <div className="home-grid">
            {state.recentProjects.map(p => (
              <div key={p.id} className="home-card" onDoubleClick={() => void store.openProject(p.id)}>
                <div className="home-card-thumb" aria-hidden="true"><span>{p.name.slice(0, 2).toUpperCase()}</span></div>
                <div className="home-card-name" title={p.name}>{p.name}</div>
                <div className="home-card-meta">{p.timelineName} · {formatDuration(p.duration)} · {new Date(p.modifiedAt).toLocaleDateString()}</div>
                <div className="home-card-actions">
                  <button className="btn btn-accent btn-sm" onClick={() => void store.openProject(p.id)}>Open</button>
                  <button className="btn btn-sm" title="Duplicate project" onClick={() => void store.duplicateProject(p.id)}>Duplicate</button>
                  <button className="btn btn-sm btn-danger" title="Delete project permanently" onClick={() => { if (window.confirm(`Delete "${p.name}" forever? Media files are shared by id and are NOT deleted unless unreferenced.`)) void store.deleteProject(p.id); }}>Delete</button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {newOpen && (
        <Modal title="New Project" onClose={() => setNewOpen(false)} width={440} footer={
          <>
            <button className="btn" onClick={() => setNewOpen(false)}>Cancel</button>
            <button className="btn btn-accent" onClick={() => void create()}>Create Project</button>
          </>
        }>
          <label className="field" style={{ marginBottom: 10 }}>Project name
            <input autoFocus className="input" value={name} onChange={e => setName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void create(); }} />
          </label>
          <label className="field" style={{ marginBottom: 10 }}>Resolution
            <select className="input" value={res} onChange={e => setRes(Number(e.target.value))}>
              {RES_PRESETS.map((r, i) => <option key={i} value={i}>{r.label}</option>)}
            </select>
          </label>
          <label className="field">Frame rate
            <select className="input" value={fps} onChange={e => setFps(Number(e.target.value))}>
              {FPS_PRESETS.map(f => <option key={f} value={f}>{f} fps</option>)}
            </select>
          </label>
        </Modal>
      )}
    </div>
  );
}

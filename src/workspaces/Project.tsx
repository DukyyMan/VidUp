import { useEffect, useRef, useState } from 'react';
import { store, useApp } from '../core/store';
import { activeTimeline, timelineDuration } from '../core/types';
import { storage } from '../core/storage';
import { serializeProject, deserializeProject, PROJECT_FILE_VERSION } from '../core/projectFile';
import { clearEchoCache } from '../engine/effectsFx';
import { clearAudioCaches } from '../engine/audioEngine';
import { formatBytes, formatDuration } from '../core/format';
import { Modal } from '../components/Modal';

const RES_PRESETS = [
  { label: '1920×1080 (1080p)', w: 1920, h: 1080 },
  { label: '1280×720 (720p)', w: 1280, h: 720 },
  { label: '3840×2160 (4K)', w: 3840, h: 2160 },
  { label: '1080×1920 (Vertical)', w: 1080, h: 1920 },
  { label: '1080×1080 (Square)', w: 1080, h: 1080 },
  { label: '7680×4320 (8K)', w: 7680, h: 4320 },
];
const FPS_PRESETS = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60];

export function ProjectWorkspace() {
  const state = useApp();
  const p = state.project;
  const [usage, setUsage] = useState<{ usage: number; quota: number } | null>(null);
  const [embedMedia, setEmbedMedia] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [restoreId, setRestoreId] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => { void storage.estimate().then(setUsage).catch(() => setUsage(null)); }, [p]);

  if (!p) return null;
  const tl = activeTimeline(p);
  const dur = timelineDuration(tl);

  const rename = (name: string) => store.update('Rename project', proj => { proj.name = name; });

  const exportVidup = async () => {
    setBusy('export');
    try {
      const { json, embeddedBytes, warned } = await serializeProject(p, embedMedia);
      if (warned) store.toast('Embedded media makes the file large — consider not embedding for huge projects', 'info');
      const blob = new Blob([json], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${p.name.replace(/[^\w.-]+/g, '_')}.vidup`;
      a.click();
      URL.revokeObjectURL(a.href);
      store.toast(embeddedBytes ? `Project exported with ${formatBytes(embeddedBytes)} of media embedded` : 'Project exported (media not embedded)', 'success');
    } catch (err) {
      store.toast(`Export failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setBusy(null);
    }
  };

  const importVidup = async (file: File) => {
    setBusy('import');
    try {
      const text = await file.text();
      const { project, restoredAssets, missingAssets } = await deserializeProject(text);
      await storage.saveProject(project);
      await store.openProject(project.id);
      store.toast(`Imported "${project.name}" (${restoredAssets} media restored${missingAssets.length ? `, ${missingAssets.length} missing` : ''})`, 'success');
    } catch (err) {
      store.toast(`Import failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setBusy(null);
    }
  };

  const saveVersion = () => {
    const name = window.prompt('Version name', `Version ${p.namedVersions.length + 1}`);
    if (!name) return;
    store.update('Save version', proj => {
      proj.namedVersions.push({
        id: crypto.randomUUID(),
        name,
        createdAt: Date.now(),
        // undefined-valued keys are dropped by JSON.stringify → snapshot without namedVersions
        snapshot: JSON.parse(JSON.stringify({ ...proj, namedVersions: undefined })),
      });
    }, { undo: false });
    store.toast('Version saved', 'success');
  };

  const restoreVersion = (id: string) => {
    store.update('Restore version', proj => {
      const v = proj.namedVersions.find(v => v.id === id);
      if (!v) return;
      const keep = proj.namedVersions;
      const snap = JSON.parse(JSON.stringify(v.snapshot)) as typeof proj;
      for (const key of Object.keys(proj) as (keyof typeof proj)[]) {
        if (key === 'namedVersions' || key === 'id') continue;
        (proj as unknown as Record<string, unknown>)[key] = (snap as unknown as Record<string, unknown>)[key];
      }
      proj.namedVersions = keep;
    });
    setRestoreId(null);
    store.toast('Version restored — Ctrl+Z undoes it', 'success');
  };

  const usageFrac = usage && usage.quota ? Math.min(1, usage.usage / usage.quota) : 0;

  return (
    <div className="project-root">
      <div className="panel-header"><span>Project — {p.name}</span></div>
      <div className="project-scroll">
        <div className="project-col">
          {/* ── settings ── */}
          <div className="inspector-section">
            <div className="inspector-title">Settings</div>
            <label className="field" style={{ marginBottom: 8 }}>Name
              <input className="input" value={p.name} onChange={e => rename(e.target.value)} />
            </label>
            <label className="field" style={{ marginBottom: 8 }}>Resolution
              <select className="input" value={RES_PRESETS.findIndex(r => r.w === p.settings.width && r.h === p.settings.height)} onChange={e => {
                const r = RES_PRESETS[Number(e.target.value)];
                if (r) store.update('Resolution', proj => { proj.settings.width = r.w; proj.settings.height = r.h; });
              }}>
                {RES_PRESETS.map((r, i) => <option key={i} value={i}>{r.label}</option>)}
                {RES_PRESETS.every(r => r.w !== p.settings.width || r.h !== p.settings.height) && <option value={-1}>Custom ({p.settings.width}×{p.settings.height})</option>}
              </select>
            </label>
            <label className="field" style={{ marginBottom: 8 }}>Frame rate
              <select className="input" value={p.settings.fps} onChange={e => store.update('Frame rate', proj => { proj.settings.fps = Number(e.target.value); })}>
                {FPS_PRESETS.map(f => <option key={f} value={f}>{f} fps</option>)}
              </select>
            </label>
            <label className="field" style={{ marginBottom: 8 }}>Background
              <input type="color" className="input" style={{ height: 28, padding: 2 }} value={p.settings.background} onChange={e => store.update('Background', proj => { proj.settings.background = e.target.value; })} />
            </label>
            <label className="field" style={{ marginBottom: 8 }}>Autosave every (minutes, 0 = off)
              <input className="input" type="number" min={0} max={60} value={p.settings.autosaveMinutes} onChange={e => store.update('Autosave', proj => { proj.settings.autosaveMinutes = Math.max(0, Number(e.target.value) || 0); })} />
            </label>
            <label className="field">Frame rate mode
              <select className="input" value={p.settings.frameRateMode} onChange={e => store.update('Frame rate mode', proj => { proj.settings.frameRateMode = e.target.value as 'constant' | 'variable'; })}>
                <option value="constant">Constant (CFR)</option>
                <option value="variable">Variable (VFR)</option>
              </select>
            </label>
            <div className="slider-row" style={{ marginTop: 10 }}>
              <span className="lbl">Timeline</span><span style={{ fontSize: 11 }}>{tl.name} · {tl.clips.length} clips · {tl.markers.length} markers · {formatDuration(dur)}</span>
            </div>
          </div>

          {/* ── storage ── */}
          <div className="inspector-section">
            <div className="inspector-title">Storage</div>
            {usage ? (
              <>
                <div className="usage-bar"><div className="usage-fill" style={{ width: `${usageFrac * 100}%` }} /></div>
                <div style={{ fontSize: 10.5, color: 'var(--text-2)', marginTop: 4 }}>{formatBytes(usage.usage)} used of {formatBytes(usage.quota)} browser quota</div>
              </>
            ) : <div style={{ fontSize: 10.5, color: 'var(--text-2)' }}>Storage estimate unavailable in this browser.</div>}
            <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
              <button className="btn btn-sm" onClick={() => { clearEchoCache(); clearAudioCaches(); store.toast('Render caches cleared — they will rebuild on next render', 'success'); }}>Clear Render Caches</button>
              <button className="btn btn-sm" onClick={() => void store.saveNow().then(() => store.toast('Saved', 'success'))}>Save Now (Ctrl+S)</button>
            </div>
          </div>

          {/* ── portable file ── */}
          <div className="inspector-section">
            <div className="inspector-title">Portable Project File (.vidup)</div>
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 11, marginBottom: 8, cursor: 'pointer' }}>
              <input type="checkbox" checked={embedMedia} onChange={e => setEmbedMedia(e.target.checked)} /> Embed media blobs (self-contained file, can be huge)
            </label>
            <div style={{ display: 'flex', gap: 6 }}>
              <button className="btn btn-accent btn-sm" disabled={busy !== null} onClick={() => void exportVidup()}>{busy === 'export' ? 'Exporting…' : 'Export .vidup'}</button>
              <button className="btn btn-sm" disabled={busy !== null} onClick={() => fileRef.current?.click()}>{busy === 'import' ? 'Importing…' : 'Import .vidup…'}</button>
              <input ref={fileRef} type="file" accept=".vidup,.json" style={{ display: 'none' }} onChange={e => { const f = e.target.files?.[0]; if (f) void importVidup(f); e.target.value = ''; }} />
            </div>
            <div style={{ fontSize: 9.5, color: 'var(--text-2)', marginTop: 6 }}>Format v{PROJECT_FILE_VERSION}. Projects import as new documents; originals are never overwritten.</div>
          </div>

          {/* ── versions ── */}
          <div className="inspector-section">
            <div className="inspector-title">
              <span>Named Versions · {p.namedVersions.length}</span>
              <button className="btn btn-sm" onClick={saveVersion}>＋ Save Version</button>
            </div>
            {p.namedVersions.length === 0 && <div style={{ fontSize: 10.5, color: 'var(--text-2)' }}>Snapshots of the whole project, kept with it. Restore is undoable.</div>}
            {[...p.namedVersions].reverse().map(v => (
              <div key={v.id} className="version-row">
                <span className="version-name" title={v.name}>{v.name}</span>
                <span className="version-date">{new Date(v.createdAt).toLocaleString()}</span>
                <button className="btn btn-sm" onClick={() => setRestoreId(v.id)}>Restore</button>
                <button className="tl-mini-btn" title="Delete version" onClick={() => store.update('Delete version', proj => { proj.namedVersions = proj.namedVersions.filter(x => x.id !== v.id); }, { undo: false })}>✕</button>
              </div>
            ))}
          </div>

          {/* ── danger zone ── */}
          <div className="inspector-section" style={{ borderColor: 'rgba(255,93,93,0.35)' }}>
            <div className="inspector-title" style={{ color: 'var(--red)' }}>Housekeeping</div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button className="btn btn-sm" onClick={() => void store.closeToHome()}>Close to Home (saves first)</button>
              <button className="btn btn-sm btn-danger" onClick={() => {
                if (window.confirm(`Delete project "${p.name}" permanently? This cannot be undone. Media files stay in local storage.`)) {
                  void store.deleteProject(p.id);
                }
              }}>Delete This Project…</button>
            </div>
          </div>
        </div>

        {/* ── project statistics ── */}
        <div className="project-col">
          <div className="inspector-section">
            <div className="inspector-title">Statistics</div>
            <StatRow label="Media assets" value={String(p.media.length)} />
            <StatRow label="Timelines" value={String(p.timelines.length)} />
            <StatRow label="Tracks" value={String(tl.tracks.length)} />
            <StatRow label="Clips (active timeline)" value={String(tl.clips.length)} />
            <StatRow label="Fusion graphs" value={String(p.fusionGraphs.length)} />
            <StatRow label="Named versions" value={String(p.namedVersions.length)} />
            <StatRow label="Video clips" value={String(tl.clips.filter(c => c.kind === 'video').length)} />
            <StatRow label="Audio clips" value={String(tl.clips.filter(c => c.kind === 'audio').length)} />
            <StatRow label="Text clips" value={String(tl.clips.filter(c => c.kind === 'text').length)} />
            <StatRow label="Adjustment layers" value={String(tl.clips.filter(c => c.kind === 'adjustment').length)} />
          </div>
        </div>
      </div>

      {restoreId && (
        <Modal title="Restore Version" onClose={() => setRestoreId(null)} width={400} footer={
          <>
            <button className="btn" onClick={() => setRestoreId(null)}>Cancel</button>
            <button className="btn btn-danger" onClick={() => restoreVersion(restoreId)}>Restore</button>
          </>
        }>
          <p style={{ fontSize: 12.5, lineHeight: 1.6 }}>The current state of <strong>{p.name}</strong> will be replaced by the snapshot. This is a single undoable step (Ctrl+Z). Media files are referenced, not embedded, so they are not affected.</p>
        </Modal>
      )}
    </div>
  );
}

function StatRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="slider-row" style={{ gridTemplateColumns: '1fr auto' }}>
      <span className="lbl">{label}</span>
      <span className="val" style={{ textAlign: 'right' }}>{value}</span>
    </div>
  );
}

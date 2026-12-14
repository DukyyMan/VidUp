import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApp, store } from '../core/store';
import { activeTimeline, timelineDuration } from '../core/types';
import { renderScene } from '../engine/compositor';
import { previewProvider } from '../engine/previewSources';
import { togglePlayback, play, pause, seek } from '../engine/playback';
import { formatTimecode, clamp } from '../core/format';
import { useProjectLuts } from './useProjectLuts';

export function PreviewMonitor({ compact = false }: { compact?: boolean }) {
  const state = useApp();
  const p = state.project;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const timeRef = useRef<HTMLSpanElement>(null);
  const renderBusy = useRef(false);
  const renderAgain = useRef(false);
  const [showSafe, setShowSafe] = useState(false);
  const luts = useProjectLuts(p);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const tl = p ? activeTimeline(p) : null;
  const fps = p?.settings.fps ?? 30;

  const renderFrame = useCallback(async () => {
    const project = store.state.project;
    const canvas = canvasRef.current;
    if (!project || !canvas) return;
    if (renderBusy.current) { renderAgain.current = true; return; }
    renderBusy.current = true;
    try {
      const timeline = activeTimeline(project);
      const scale = store.state.previewScale;
      const w = Math.max(2, Math.round(project.settings.width * scale));
      const h = Math.max(2, Math.round(project.settings.height * scale));
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      await renderScene(canvas, project, timeline, {
        width: w, height: h,
        time: store.time.current,
        frameRate: project.settings.fps || 30,
        frameIndex: Math.floor(store.time.current * (project.settings.fps || 30)),
        lutProvider: id => luts.get(id),
        fusionGraphs: new Map(project.fusionGraphs.map(g => [g.id, g])),
        playing: store.state.playing,
      }, previewProvider);
    } catch (err) {
      // never wedge the UI: surface the error once and keep the last frame
      console.error('[VidUp] render failed', err);
    } finally {
      renderBusy.current = false;
      if (renderAgain.current) { renderAgain.current = false; void renderFrame(); }
    }
  }, [luts]);

  // continuous render while playing
  useEffect(() => {
    if (!state.playing) return;
    let raf = 0;
    const loop = () => { void renderFrame(); raf = requestAnimationFrame(loop); };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [state.playing, renderFrame]);

  // re-render on project/tick/scale changes when paused
  useEffect(() => {
    if (!state.playing) void renderFrame();
  }, [state.previewTick, state.project, state.previewScale, renderFrame, state.playing]);

  // timecode readout via rAF (no React re-renders at 60fps)
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      if (timeRef.current) timeRef.current.textContent = formatTimecode(store.time.current, fps);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [fps]);

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  const aspect = p ? p.settings.width / p.settings.height : 16 / 9;
  const totalDuration = tl ? timelineDuration(tl) : 0;

  return (
    <div ref={wrapRef} style={{ display: 'flex', flexDirection: 'column', height: '100%', background: '#000' }}>
      {/* program header */}
      {!compact && (
        <div className="panel-header" style={{ justifyContent: 'space-between' }}>
          <span>Program · {p?.name ?? '—'}</span>
          <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button className={`btn btn-sm btn-ghost${showSafe ? ' active' : ''}`} title="Toggle safe margins (action/title)" onClick={() => setShowSafe(v => !v)}>Safe</button>
            <select className="input" style={{ width: 74, height: 22 }} title="Preview resolution" value={String(state.previewScale)} onChange={e => store.setPreviewScale(Number(e.target.value))}>
              <option value="1">100%</option>
              <option value="0.5">50%</option>
              <option value="0.25">25%</option>
            </select>
            <button className="btn btn-sm btn-ghost" title="Fullscreen preview (F)" onClick={() => {
              if (document.fullscreenElement) void document.exitFullscreen();
              else void wrapRef.current?.requestFullscreen().catch(() => {});
            }}>⛶</button>
          </span>
        </div>
      )}

      {/* canvas well */}
      <div style={{ flex: 1, minHeight: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', position: 'relative', background: '#050506', overflow: 'hidden' }}>
        <canvas
          ref={canvasRef}
          style={{ width: '100%', height: '100%', objectFit: 'contain', imageRendering: 'auto' }}
          onClick={() => { /* click canvas to play/pause like a real monitor? keep transport explicit */ }}
        />
        {/* safe margins overlay */}
        {showSafe && (
          <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none' }}>
            <div style={{ position: 'relative', width: '100%', aspectRatio: String(aspect), maxWidth: '100%', maxHeight: '100%' }}>
              <div style={{ position: 'absolute', inset: '5% 5%', border: '1px dashed rgba(232,177,60,.55)' }} title="Action safe" />
              <div style={{ position: 'absolute', inset: '10% 10%', border: '1px dashed rgba(232,177,60,.8)' }} title="Title safe" />
              <div style={{ position: 'absolute', left: '50%', top: 0, bottom: 0, width: 1, background: 'rgba(232,177,60,.28)' }} />
              <div style={{ position: 'absolute', top: '50%', left: 0, right: 0, height: 1, background: 'rgba(232,177,60,.28)' }} />
            </div>
          </div>
        )}
        {isFullscreen && <div style={{ position: 'absolute', bottom: 8, right: 12, fontSize: 10, color: 'rgba(255,255,255,.6)', pointerEvents: 'none' }}>VidUp — Fullscreen (Esc to exit)</div>}
      </div>

      {/* transport */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, height: 38, padding: '0 10px', background: 'var(--bg-1)', borderTop: '1px solid var(--border)', flexShrink: 0 }}>
        <button className="btn btn-icon btn-ghost" title="Go to start (Home)" onClick={() => seek(0)}>⏮</button>
        <button className="btn btn-icon btn-ghost" title="Step back 1 frame (←)" onClick={() => seek(store.time.current - 1 / fps)}>◀|</button>
        <button className="btn btn-icon btn-accent" style={{ width: 34 }} title="Play/Pause (Space)" onClick={() => togglePlayback()}>
          {state.playing ? '❚❚' : '▶'}
        </button>
        <button className="btn btn-icon btn-ghost" title="Step forward 1 frame (→)" onClick={() => seek(store.time.current + 1 / fps)}>|▶</button>
        <button className="btn btn-icon btn-ghost" title="Go to end (End)" onClick={() => seek(totalDuration)}>⏭</button>
        <button className={`btn btn-icon btn-ghost${state.loopPlayback ? ' active' : ''}`} title="Loop (L)" onClick={() => store.setLoopPlayback(!state.loopPlayback)}>🔁</button>
        <span ref={timeRef} className="mono" style={{ fontSize: 13, marginLeft: 6, color: 'var(--accent)' }}>00:00:00:00</span>
        <span className="mono" style={{ fontSize: 10, color: 'var(--text-2)' }}>/ {formatTimecode(totalDuration, fps)} · {fps}fps</span>
        <span style={{ marginLeft: 'auto', display: 'flex', gap: 4, alignItems: 'center' }}>
          <span className="chip">{p ? `${p.settings.width}×${p.settings.height}` : ''}</span>
          <span className="chip">{state.previewScale === 1 ? 'FULL' : `${state.previewScale * 100}%`} PREV</span>
        </span>
      </div>
    </div>
  );
}

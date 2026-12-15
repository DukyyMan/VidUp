import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { store, useApp } from '../core/store';
import { activeTimeline, type Clip, type Project } from '../core/types';
import { EFFECT_DEF_MAP, effectDefaults } from '../core/effects';
import { parseCube } from '../core/lut';
import { parseCurve } from '../engine/effectsFx';
import { storage } from '../core/storage';
import { PreviewMonitor } from '../components/PreviewMonitor';
import { renderScene } from '../engine/compositor';
import { previewProvider } from '../engine/previewSources';
import { useProjectLuts } from '../components/useProjectLuts';
import { uid, clamp } from '../core/format';

type Tab = 'primary' | 'curves' | 'lut';
type ScopeKind = 'waveform' | 'parade' | 'vectorscope' | 'histogram';
type CurveChannel = 'master' | 'red' | 'green' | 'blue';

export function ColorWorkspace() {
  const state = useApp();
  const p = state.project;
  const luts = useProjectLuts(p);
  const [tab, setTab] = useState<Tab>('primary');
  const [scope, setScope] = useState<ScopeKind>('waveform');
  const scopeRef = useRef<HTMLCanvasElement>(null);
  const scratch = useRef<{ canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null>(null);
  const frameSig = useRef('');

  const clip: Clip | null = p ? activeTimeline(p).clips.find(c => c.id === state.selectedClipIds[0]) ?? null : null;
  const cc = clip?.effects.find(e => e.type === 'colorCorrection');

  const patchParam = useCallback((type: string, key: string, value: number | string | boolean) => {
    const id = clip?.id;
    if (!id) return;
    store.update('Color correct', proj => {
      const t = activeTimeline(proj);
      const c = t.clips.find(c => c.id === id);
      if (!c) return;
      let e = c.effects.find(e => e.type === type);
      if (!e) { e = { id: uid(), type, enabled: true, params: effectDefaults(type) }; c.effects.push(e); }
      e.params[key] = value;
    });
  }, [clip?.id]);

  /* ── live scopes ─────────────────────────────────────────────── */
  useEffect(() => {
    let raf = 0;
    let last = 0;
    const loop = (ts: number) => {
      raf = requestAnimationFrame(loop);
      if (ts - last < (state.playing ? 130 : 60)) return;
      const sig = `${state.previewTick}:${scope}:${clip?.id ?? ''}`;
      if (!state.playing && sig === frameSig.current) return;
      last = ts;
      frameSig.current = sig;
      void computeScope();
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.playing, state.previewTick, scope, clip?.id, p]);

  const computeScope = useCallback(async () => {
    const proj = store.state.project;
    const canvasEl = scopeRef.current;
    if (!proj || !canvasEl) return;
    const tl = activeTimeline(proj);
    if (!scratch.current) {
      const c = document.createElement('canvas');
      scratch.current = { canvas: c, ctx: c.getContext('2d', { willReadFrequently: true, alpha: false })! };
    }
    const sc = Math.min(1, 288 / proj.settings.width);
    const w = Math.max(2, Math.round(proj.settings.width * sc));
    const h = Math.max(2, Math.round(proj.settings.height * sc));
    const s = scratch.current;
    if (s.canvas.width !== w || s.canvas.height !== h) { s.canvas.width = w; s.canvas.height = h; }
    try {
      await renderScene(s.canvas, proj, tl, {
        width: w, height: h,
        time: store.time.current,
        frameRate: proj.settings.fps || 30,
        frameIndex: Math.floor(store.time.current * (proj.settings.fps || 30)),
        lutProvider: id => luts.get(id),
        fusionGraphs: new Map(proj.fusionGraphs.map(g => [g.id, g])),
      }, previewProvider);
      const img = s.ctx.getImageData(0, 0, w, h);
      drawScope(canvasEl, img, scope);
    } catch { /* scopes are best-effort */ }
  }, [luts, scope]);

  if (!p) return null;

  const ccDef = EFFECT_DEF_MAP['colorCorrection'];
  const getParam = (key: string, def: number) => Number(cc?.params[key] ?? def);

  return (
    <div className="color-root">
      {/* viewer + scopes */}
      <div className="color-left">
        <PreviewMonitor compact />
        <div className="scope-wrap">
          <div className="scope-tabs">
            {(['waveform', 'parade', 'vectorscope', 'histogram'] as ScopeKind[]).map(k => (
              <button key={k} className={`ws-tab${scope === k ? ' active' : ''}`} onClick={() => setScope(k)}>{k[0].toUpperCase() + k.slice(1)}</button>
            ))}
            <span style={{ marginLeft: 'auto', fontSize: 9, color: 'var(--text-2)' }}>Full-resolution render → downscaled scope</span>
          </div>
          <canvas ref={scopeRef} className="scope-canvas" width={scope === 'vectorscope' ? 210 : 288} height={160} />
        </div>
      </div>

      {/* correction controls */}
      <div className="color-right">
        <div className="panel-header" style={{ justifyContent: 'space-between' }}>
          <span>Color{clip ? ` — ${clip.name}` : ''}</span>
          {clip && cc && <button className="btn btn-sm" onClick={() => store.update('Reset primary', proj => { const t = activeTimeline(proj); const c = t.clips.find(c => c.id === clip.id); const e = c?.effects.find(x => x.type === 'colorCorrection'); if (e) e.params = { ...effectDefaults('colorCorrection') }; })}>Reset</button>}
        </div>
        <div className="ws-tabs" style={{ borderBottom: '1px solid var(--border)' }}>
          {([['primary', 'Primary'], ['curves', 'Curves'], ['lut', 'LUTs']] as [Tab, string][]).map(([id, label]) => (
            <button key={id} className={`ws-tab${tab === id ? ' active' : ''}`} onClick={() => setTab(id)}>{label}</button>
          ))}
        </div>

        {!clip && <div className="empty-state" style={{ padding: 32 }}>Select a clip in the timeline to grade it.<br /><span style={{ fontSize: 11 }}>Corrections are non-destructive effects on the clip — reorder or bypass them in the Inspector.</span></div>}

        {clip && tab === 'primary' && (
          <div className="panel-body" style={{ padding: 10 }}>
            {ccDef.params.map(param => (
              <div key={param.key} className="slider-row" style={{ gridTemplateColumns: '88px 1fr 44px' }}>
                <span className="lbl" title={param.label}>{param.label}</span>
                <input type="range" className="ux" min={param.min} max={param.max} step={param.step}
                  value={getParam(param.key, Number(param.default))}
                  onChange={e => patchParam('colorCorrection', param.key, Number(e.target.value))} />
                <input className="input" type="number" min={param.min} max={param.max} step={param.step} style={{ height: 20, fontSize: 10, textAlign: 'right' }}
                  value={Number(getParam(param.key, Number(param.default)).toFixed(2))}
                  onChange={e => patchParam('colorCorrection', param.key, Number(e.target.value) || 0)} />
              </div>
            ))}
          </div>
        )}

        {clip && tab === 'curves' && <CurvesEditor clip={clip} patchParam={patchParam} />}

        {clip && tab === 'lut' && <LutPanel clip={clip} patchParam={patchParam} />}
      </div>
    </div>
  );
}

/* ───────────────── curves ─────────────────────────────────────────── */
const CHANNEL_COLORS: Record<CurveChannel, string> = { master: '#e8e4da', red: '#ff5d5d', green: '#4cc26b', blue: '#3fa7ff' };

function CurvesEditor({ clip, patchParam }: { clip: Clip; patchParam: (type: string, key: string, value: number | string | boolean) => void }) {
  const [channel, setChannel] = useState<CurveChannel>('master');
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragIdx = useRef(-1);
  const eff = clip.effects.find(e => e.type === 'curves');
  const raw = String(eff?.params[channel] ?? '0,0;1,1');
  const points = useMemo(() => parseCurve(raw), [raw]);

  const serialize = (pts: Array<[number, number]>) => pts.map(([x, y]) => `${x.toFixed(3)},${y.toFixed(3)}`).join(';');
  const commit = (pts: Array<[number, number]>) => patchParam('curves', channel, serialize(pts));

  // draw
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d')!;
    const W = canvas.width, H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#101216';
    ctx.fillRect(0, 0, W, H);
    // grid
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      ctx.beginPath(); ctx.moveTo((W * i) / 4, 0); ctx.lineTo((W * i) / 4, H); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, (H * i) / 4); ctx.lineTo(W, (H * i) / 4); ctx.stroke();
    }
    // diagonal reference
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    ctx.beginPath(); ctx.moveTo(0, H); ctx.lineTo(W, 0); ctx.stroke();
    ctx.setLineDash([]);
    // curve
    ctx.strokeStyle = CHANNEL_COLORS[channel];
    ctx.lineWidth = 2;
    ctx.shadowColor = CHANNEL_COLORS[channel];
    ctx.shadowBlur = 4;
    ctx.beginPath();
    points.forEach(([x, y], i) => { const px = x * W, py = (1 - y) * H; if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py); });
    ctx.stroke();
    ctx.shadowBlur = 0;
    // handles
    for (const [x, y] of points) {
      ctx.beginPath();
      ctx.arc(x * W, (1 - y) * H, 5, 0, Math.PI * 2);
      ctx.fillStyle = '#17191d';
      ctx.fill();
      ctx.strokeStyle = CHANNEL_COLORS[channel];
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  }, [points, channel]);

  const pos = (e: React.PointerEvent): [number, number] => {
    const r = canvasRef.current!.getBoundingClientRect();
    return [clamp((e.clientX - r.left) / r.width, 0, 1), clamp(1 - (e.clientY - r.top) / r.height, 0, 1)];
  };

  return (
    <div className="panel-body" style={{ padding: 10 }}>
      <div className="scope-tabs" style={{ marginBottom: 8 }}>
        {(['master', 'red', 'green', 'blue'] as CurveChannel[]).map(ch => (
          <button key={ch} className={`ws-tab${channel === ch ? ' active' : ''}`} onClick={() => setChannel(ch)} style={channel === ch ? { color: CHANNEL_COLORS[ch] } : { color: CHANNEL_COLORS[ch] + 'aa' }}>{ch === 'master' ? 'Master' : ch[0].toUpperCase() + ch.slice(1)}</button>
        ))}
        <button className="btn btn-sm" style={{ marginLeft: 'auto' }} onClick={() => commit([[0, 0], [1, 1]])}>Reset Channel</button>
      </div>
      <canvas
        ref={canvasRef}
        className="curve-canvas"
        width={300}
        height={220}
        onPointerDown={e => {
          const [nx, ny] = pos(e);
          if (e.button === 2) return;
          const hit = points.findIndex(([x, y]) => Math.hypot(x - nx, y - ny) < 0.06);
          if (hit >= 0) { dragIdx.current = hit; }
          else if (points.length < 12) {
            const next = [...points, [nx, ny] as [number, number]].sort((a, b) => a[0] - b[0]);
            commit(next);
            dragIdx.current = next.findIndex(([x, y]) => x === nx && y === ny);
          }
          (e.target as HTMLCanvasElement).setPointerCapture(e.pointerId);
        }}
        onPointerMove={e => {
          const di = dragIdx.current;
          if (di < 0) return;
          const [nx, ny] = pos(e);
          const next = points.map((pt, i) => (i === di ? [nx, ny] as [number, number] : pt));
          // keep x monotonic
          next.sort((a, b) => a[0] - b[0]);
          commit(next as Array<[number, number]>);
          dragIdx.current = next.findIndex(pt => pt[0] === nx && pt[1] === ny);
        }}
        onPointerUp={() => { dragIdx.current = -1; }}
        onPointerLeave={() => { dragIdx.current = -1; }}
        onContextMenu={e => {
          e.preventDefault();
          const [nx, ny] = pos(e as unknown as React.PointerEvent);
          const hit = points.findIndex(([x, y]) => Math.hypot(x - nx, y - ny) < 0.06);
          if (hit >= 0 && points.length > 2) commit(points.filter((_, i) => i !== hit));
        }}
      />
      <div style={{ fontSize: 9.5, color: 'var(--text-2)', marginTop: 6, lineHeight: 1.5 }}>
        Drag points to reshape the tonal curve. Click empty space to add a point, right-click a point to remove it. Applied before LUT and after primary wheels.
      </div>
      <button className="btn btn-sm" style={{ marginTop: 8 }} onClick={() => patchParam('curves', channel, '0,0;1,1')}>Reset {channel[0].toUpperCase() + channel.slice(1)}</button>
    </div>
  );
}

/* ───────────────── LUT panel ──────────────────────────────────────── */
function LutPanel({ clip, patchParam }: { clip: Clip; patchParam: (type: string, key: string, value: number | string | boolean) => void }) {
  const [luts, setLuts] = useState<{ id: string; name: string }[]>([]);
  const [importing, setImporting] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const lutEff = clip.effects.find(e => e.type === 'lut');
  const applied = String(lutEff?.params.lutId ?? '');
  const intensity = Number(lutEff?.params.intensity ?? 100);

  const refresh = useCallback(async () => {
    try {
      const ids = await storage.listLutIds();
      const out: { id: string; name: string }[] = [];
      for (const id of ids) {
        const raw = await storage.get<{ name: string }>('luts', id);
        out.push({ id, name: raw?.name ?? id.slice(0, 8) });
      }
      setLuts(out.sort((a, b) => a.name.localeCompare(b.name)));
    } catch { /* ignore */ }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);

  const onImport = async (file: File | undefined) => {
    if (!file) return;
    setImporting(true);
    try {
      const text = await file.text();
      const lut = parseCube(text, file.name.replace(/\.cube$/i, ''));
      const id = uid();
      await storage.saveLut(id, lut);
      await refresh();
      patchParam('lut', 'lutId', id);
      store.toast(`LUT "${lut.name}" imported and applied`, 'success');
    } catch (err) {
      store.toast(`LUT import failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="panel-body" style={{ padding: 10 }}>
      <button className="btn btn-accent" disabled={importing} onClick={() => fileRef.current?.click()}>{importing ? 'Parsing…' : 'Import .cube LUT…'}</button>
      <input ref={fileRef} type="file" accept=".cube" style={{ display: 'none' }} onChange={e => { void onImport(e.target.files?.[0]); e.target.value = ''; }} />
      <div className="divider" />
      {luts.length === 0 && <div className="empty-state" style={{ padding: 12 }}>No LUTs imported yet.<br /><span style={{ fontSize: 11 }}>VidUp reads standard .cube (IRIDAS/Adobe) files.</span></div>}
      {luts.map(l => (
        <div key={l.id} className={`fx-row${applied === l.id ? ' lut-applied' : ''}`} style={{ marginBottom: 4 }}>
          <div className="fx-row-head">
            <span className="name" title={l.name}>{l.name}</span>
            {applied === l.id && <span className="chip" style={{ fontSize: 8 }}>APPLIED</span>}
            <button className="btn btn-sm" onClick={() => patchParam('lut', 'lutId', applied === l.id ? '' : l.id)}>{applied === l.id ? 'Remove' : 'Apply'}</button>
            <button className="tl-mini-btn" title="Delete LUT (removes from all projects)" onClick={() => { void storage.del('luts', l.id).then(refresh); if (applied === l.id) patchParam('lut', 'lutId', ''); }}>✕</button>
          </div>
        </div>
      ))}
      <div className="slider-row" style={{ marginTop: 10 }}>
        <span className="lbl">Intensity</span>
        <input type="range" className="ux" min={0} max={100} step={1} value={intensity} onChange={e => patchParam('lut', 'intensity', Number(e.target.value))} />
        <span className="val">{intensity}%</span>
      </div>
    </div>
  );
}

/* ───────────────── scope renderers ─────────────────────────────────── */
const SCOPE_BG = '#0b0d10';
const SCOPE_GRID = 'rgba(255,255,255,0.07)';

function drawScope(canvas: HTMLCanvasElement, img: ImageData, kind: ScopeKind) {
  const ctx = canvas.getContext('2d')!;
  const W = canvas.width, H = canvas.height;
  ctx.fillStyle = SCOPE_BG;
  ctx.fillRect(0, 0, W, H);
  const data = img.data;
  const iw = img.width, ih = img.height;

  if (kind === 'waveform' || kind === 'parade') {
    const sections = kind === 'parade' ? 3 : 1;
    const secW = Math.floor(W / sections);
    for (let s = 0; s < sections; s++) {
      const counts = new Float32Array(secW * H);
      for (let y = 0; y < ih; y++) {
        for (let x = 0; x < iw; x++) {
          const o = (y * iw + x) * 4;
          const r = data[o], g = data[o + 1], b = data[o + 2];
          const v = kind === 'waveform' ? 0.2126 * r + 0.7152 * g + 0.0722 * b : s === 0 ? r : s === 1 ? g : b;
          const sx = Math.min(secW - 1, Math.floor((x / iw) * secW));
          const sy = H - 1 - Math.floor((v / 255) * (H - 1));
          counts[sy * secW + sx]++;
        }
      }
      let max = 1;
      for (let i = 0; i < counts.length; i += 7) if (counts[i] > max) max = counts[i];
      const color = kind === 'waveform' ? [232, 177, 60] : s === 0 ? [255, 93, 93] : s === 1 ? [76, 194, 107] : [63, 167, 255];
      const out = ctx.createImageData(secW, H);
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < secW; x++) {
          const c = counts[y * secW + x];
          if (c <= 0) continue;
          const a = Math.min(1, Math.pow(c / max, 0.45));
          const o = (y * secW + x) * 4;
          out.data[o] = color[0]; out.data[o + 1] = color[1]; out.data[o + 2] = color[2]; out.data[o + 3] = Math.round(a * 255);
        }
      }
      ctx.putImageData(out, s * secW, 0);
    }
    // graticule lines
    ctx.strokeStyle = SCOPE_GRID;
    ctx.beginPath();
    for (const fy of [0.25, 0.5, 0.75]) { ctx.moveTo(0, H * fy); ctx.lineTo(W, H * fy); }
    ctx.stroke();
    return;
  }

  if (kind === 'vectorscope') {
    const cx = W / 2, cy = H / 2, R = Math.min(W, H) / 2 - 6;
    ctx.strokeStyle = SCOPE_GRID;
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.arc(cx, cy, R * 0.5, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(cx - R, cy); ctx.lineTo(cx + R, cy); ctx.moveTo(cx, cy - R); ctx.lineTo(cx, cy + R); ctx.stroke();
    // target box labels (R G B C M Y)
    ctx.font = '9px Inter, sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.4)';
    const labels: Array<[string, number, number]> = [
      ['R', 1.0, 0], ['Yl', 0.5, 0.866], ['G', -0.5, 0.866], ['Cy', -1.0, 0], ['B', -0.5, -0.866], ['Mg', 0.5, -0.866],
    ];
    for (const [lbl, u, k] of labels) {
      const ang = Math.atan2(k, u);
      ctx.fillText(lbl, cx + Math.cos(ang) * (R + 2) - 5, cy + Math.sin(ang) * (R + 2) + 3);
    }
    const dot = ctx.createImageData(W, H);
    for (let y = 0; y < ih; y += 1) {
      for (let x = 0; x < iw; x += 1) {
        const o = (y * iw + x) * 4;
        const r = data[o], g = data[o + 1], b = data[o + 2];
        const cb = -0.168736 * r - 0.331264 * g + 0.5 * b + 128;
        const cr = 0.5 * r - 0.418688 * g - 0.081312 * b + 128;
        const maxc = Math.max(r, g, b), minc = Math.min(r, g, b);
        if (maxc - minc < 24) continue; // skip near-gray
        const px = Math.round(cx + ((cb - 128) / 128) * R);
        const py = Math.round(cy - ((cr - 128) / 128) * R);
        if (px < 0 || py < 0 || px >= W || py >= H) continue;
        const po = (py * W + px) * 4;
        dot.data[po] = Math.min(255, dot.data[po] + 42);
        dot.data[po + 1] = Math.min(255, dot.data[po + 1] + 36);
        dot.data[po + 2] = Math.min(255, dot.data[po + 2] + 12);
        dot.data[po + 3] = 255;
      }
    }
    ctx.putImageData(dot, 0, 0);
    return;
  }

  // histogram
  const bins = 256;
  const lum = new Float32Array(bins), rr = new Float32Array(bins), gg = new Float32Array(bins), bb = new Float32Array(bins);
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const l = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
    lum[l]++; rr[r]++; gg[g]++; bb[b]++;
  }
  const draw = (arr: Float32Array, color: string, fill: boolean) => {
    let max = 1;
    for (let i = 0; i < bins; i++) if (arr[i] > max) max = arr[i];
    ctx.beginPath();
    let started = false;
    for (let i = 0; i < bins; i++) {
      const x = (i / 255) * (W - 1);
      const v = Math.log1p(arr[i]) / Math.log1p(max);
      const y = H - 2 - v * (H - 10);
      if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
    }
    if (fill) { ctx.lineTo(W - 1, H); ctx.lineTo(0, H); ctx.closePath(); ctx.fillStyle = color; ctx.globalAlpha = 0.5; ctx.fill(); ctx.globalAlpha = 1; }
    else { ctx.strokeStyle = color; ctx.lineWidth = 1.2; ctx.stroke(); }
  };
  draw(rr, 'rgba(255,93,93,0.55)', true);
  draw(gg, 'rgba(76,194,107,0.55)', true);
  draw(bb, 'rgba(63,167,255,0.55)', true);
  draw(lum, '#e8e4da', false);
  ctx.strokeStyle = SCOPE_GRID;
  ctx.beginPath(); ctx.moveTo(0, H * 0.5); ctx.lineTo(W, H * 0.5); ctx.stroke();
}

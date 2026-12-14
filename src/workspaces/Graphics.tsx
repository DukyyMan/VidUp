import { useCallback, useEffect, useRef, useState } from 'react';
import { store, useApp } from '../core/store';
import { activeTimeline } from '../core/types';
import { renderScene } from '../engine/compositor';
import { previewProvider } from '../engine/previewSources';
import { useProjectLuts } from '../components/useProjectLuts';
import { uid } from '../core/format';

type LayerKind = 'text' | 'rect' | 'ellipse' | 'triangle' | 'star' | 'image';
type BgKind = 'solid' | 'gradient' | 'transparent';

interface GLayer {
  id: string;
  kind: LayerKind;
  name: string;
  x: number;
  y: number;
  scale: number;
  rotation: number;   // degrees
  opacity: number;    // 0..1
  color: string;
  // text
  text?: string;
  fontSize?: number;
  fontWeight?: number;
  align?: CanvasTextAlign;
  strokeColor?: string;
  strokeWidth?: number;
  shadow?: boolean;
  // shape
  w?: number;
  h?: number;
  radius?: number;
  image?: ImageBitmap | null;
}

const SIZES: Record<string, [number, number]> = {
  '1920 × 1080 (YouTube / HD)': [1920, 1080],
  '1280 × 720 (YouTube fast)': [1280, 720],
  '1080 × 1080 (Social square)': [1080, 1080],
  '1080 × 1350 (Social portrait)': [1080, 1350],
  '1080 × 1920 (Vertical)': [1080, 1920],
  '1200 × 630 (OpenGraph)': [1200, 630],
};

export function GraphicsWorkspace() {
  const state = useApp();
  const p = state.project;
  const luts = useProjectLuts(p);
  const [sizeKey, setSizeKey] = useState<keyof typeof SIZES>('1280 × 720 (YouTube fast)');
  const [bg, setBg] = useState<BgKind>('gradient');
  const [bgColor, setBgColor] = useState('#17191d');
  const [bgColor2, setBgColor2] = useState('#e8b13c');
  const [gradientAngle, setGradientAngle] = useState(25);
  const [layers, setLayers] = useState<GLayer[]>([
    { id: uid(), kind: 'text', name: 'Title', x: 640, y: 400, scale: 1, rotation: 0, opacity: 1, color: '#ffffff', text: 'YOUR TITLE HERE', fontSize: 96, fontWeight: 800, align: 'center', strokeColor: '#000000', strokeWidth: 0, shadow: true },
  ]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [fileName, setFileName] = useState('thumbnail');
  const [exporting, setExporting] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const measured = useRef(new Map<string, { w: number; h: number }>());
  const drag = useRef<{ id: string; dx: number; dy: number } | null>(null);

  const [W, H] = SIZES[sizeKey];
  const selected = layers.find(l => l.id === selectedId) ?? null;

  const patchLayer = (id: string, patch: Partial<GLayer>) =>
    setLayers(ls => ls.map(l => (l.id === id ? { ...l, ...patch } : l)));
  const addLayer = (kind: LayerKind) => {
    const base = { id: uid(), x: W / 2, y: H / 2, scale: 1, rotation: 0, opacity: 1 };
    const layer: GLayer = kind === 'text'
      ? { ...base, kind, name: 'Text', color: '#ffffff', text: 'TEXT', fontSize: 84, fontWeight: 800, align: 'center', strokeColor: '#000000', strokeWidth: 0, shadow: true }
      : kind === 'star'
        ? { ...base, kind, name: 'Star', color: '#e8b13c', w: 180, h: 180 }
        : { ...base, kind, name: kind[0].toUpperCase() + kind.slice(1), color: kind === 'rect' ? '#e8b13c' : '#3fa7ff', w: 220, h: 140, radius: 12 };
    setLayers(ls => [...ls, layer]);
    setSelectedId(layer.id);
  };

  const importFrame = async () => {
    const proj = store.state.project;
    if (!proj) return;
    const tl = activeTimeline(proj);
    const c = document.createElement('canvas');
    const scale = Math.min(1, W / proj.settings.width);
    c.width = W; c.height = Math.max(2, Math.round(proj.settings.height * scale));
    try {
      await renderScene(c, proj, tl, {
        width: c.width, height: c.height,
        time: store.time.current,
        frameRate: proj.settings.fps || 30,
        frameIndex: Math.floor(store.time.current * (proj.settings.fps || 30)),
        lutProvider: id => luts.get(id),
        fusionGraphs: new Map(proj.fusionGraphs.map(g => [g.id, g])),
      }, previewProvider);
      const bmp = await createImageBitmap(c);
      const layer: GLayer = { id: uid(), kind: 'image', name: 'Timeline frame', x: W / 2, y: H / 2, scale: 1, rotation: 0, opacity: 1, color: '#000000', image: bmp };
      setLayers(ls => [...ls, layer]);
      setSelectedId(layer.id);
      store.toast('Current timeline frame imported as a layer', 'success');
    } catch (err) {
      store.toast(`Frame import failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  };

  /* ── draw ─────────────────────────────────────────────────── */
  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext('2d')!;
    measured.current.clear();

    // background
    if (bg === 'transparent') ctx.clearRect(0, 0, W, H);
    else if (bg === 'solid') { ctx.fillStyle = bgColor; ctx.fillRect(0, 0, W, H); }
    else {
      const rad = (gradientAngle * Math.PI) / 180;
      const dx = Math.cos(rad) * W, dy = Math.sin(rad) * H;
      const grad = ctx.createLinearGradient(W / 2 - dx / 2, H / 2 - dy / 2, W / 2 + dx / 2, H / 2 + dy / 2);
      grad.addColorStop(0, bgColor); grad.addColorStop(1, bgColor2);
      ctx.fillStyle = grad; ctx.fillRect(0, 0, W, H);
    }

    for (const l of layers) {
      ctx.save();
      ctx.globalAlpha = l.opacity;
      ctx.translate(l.x, l.y);
      ctx.rotate((l.rotation * Math.PI) / 180);
      ctx.scale(l.scale, l.scale);
      if (l.kind === 'text') {
        const size = l.fontSize ?? 84;
        ctx.font = `${l.fontWeight ?? 800} ${size}px Inter, Helvetica, Arial, sans-serif`;
        try { (ctx as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = '1px'; } catch { /* older engines */ }
        ctx.textAlign = l.align ?? 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = l.color;
        const lines = (l.text ?? '').split('\n');
        const lh = size * 1.15;
        let maxW = 1;
        lines.forEach((line, i) => {
          const y = (i - (lines.length - 1) / 2) * lh;
          if (l.shadow) { ctx.shadowColor = 'rgba(0,0,0,0.75)'; ctx.shadowBlur = 18; ctx.shadowOffsetY = 4; }
          if (l.strokeWidth && l.strokeWidth > 0) {
            ctx.lineWidth = l.strokeWidth;
            ctx.strokeStyle = l.strokeColor ?? '#000000';
            ctx.lineJoin = 'round';
            ctx.strokeText(line, 0, y);
          }
          ctx.fillText(line, 0, y);
          ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
          maxW = Math.max(maxW, ctx.measureText(line).width);
        });
        measured.current.set(l.id, { w: maxW + 24, h: lines.length * lh + 12 });
      } else if (l.kind === 'image' && l.image) {
        const iw = l.image.width, ih = l.image.height;
        const s = Math.min(W / iw, H / ih);
        ctx.drawImage(l.image, (-iw * s) / 2, (-ih * s) / 2, iw * s, ih * s);
        measured.current.set(l.id, { w: iw * s, h: ih * s });
      } else if (l.kind === 'rect') {
        const w = l.w ?? 220, h = l.h ?? 140, r = Math.min(l.radius ?? 0, w / 2, h / 2);
        ctx.beginPath(); ctx.roundRect(-w / 2, -h / 2, w, h, r);
        ctx.fillStyle = l.color; ctx.fill();
        measured.current.set(l.id, { w, h });
      } else if (l.kind === 'ellipse') {
        const w = l.w ?? 220, h = l.h ?? 140;
        ctx.beginPath(); ctx.ellipse(0, 0, w / 2, h / 2, 0, 0, Math.PI * 2);
        ctx.fillStyle = l.color; ctx.fill();
        measured.current.set(l.id, { w, h });
      } else if (l.kind === 'triangle') {
        const w = l.w ?? 200, h = l.h ?? 180;
        ctx.beginPath(); ctx.moveTo(0, -h / 2); ctx.lineTo(w / 2, h / 2); ctx.lineTo(-w / 2, h / 2); ctx.closePath();
        ctx.fillStyle = l.color; ctx.fill();
        measured.current.set(l.id, { w, h });
      } else if (l.kind === 'star') {
        const R = (l.w ?? 180) / 2, r = R * 0.45;
        ctx.beginPath();
        for (let i = 0; i < 10; i++) {
          const rad = i % 2 === 0 ? R : r;
          const a = (i * Math.PI) / 5 - Math.PI / 2;
          const px = Math.cos(a) * rad, py = Math.sin(a) * rad;
          if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fillStyle = l.color; ctx.fill();
        measured.current.set(l.id, { w: 2 * R, h: 2 * R });
      }
      ctx.restore();
    }

    // selection box
    if (selectedId) {
      const l = layers.find(l => l.id === selectedId);
      const m = l ? measured.current.get(l.id) : undefined;
      if (l && m) {
        ctx.save();
        ctx.translate(l.x, l.y);
        ctx.rotate((l.rotation * Math.PI) / 180);
        ctx.strokeStyle = '#e8b13c';
        ctx.setLineDash([6, 5]);
        ctx.lineWidth = 2;
        ctx.strokeRect((-m.w * l.scale) / 2 - 6, (-m.h * l.scale) / 2 - 6, m.w * l.scale + 12, m.h * l.scale + 12);
        ctx.restore();
      }
    }
  }, [layers, sizeKey, bg, bgColor, bgColor2, gradientAngle, selectedId, W, H]);

  useEffect(() => { draw(); }, [draw]);

  const toLayerSpace = (e: React.PointerEvent<HTMLCanvasElement>, l: GLayer): [number, number] => {
    const r = canvasRef.current!.getBoundingClientRect();
    const sx = W / r.width, sy = H / r.height;
    let x = (e.clientX - r.left) * sx - l.x;
    let y = (e.clientY - r.top) * sy - l.y;
    const rad = (-l.rotation * Math.PI) / 180;
    const c = Math.cos(rad), s = Math.sin(rad);
    return [x * c - y * s, x * s + y * c];
  };
  const hitLayer = (e: React.PointerEvent<HTMLCanvasElement>, l: GLayer): boolean => {
    const m = measured.current.get(l.id);
    if (!m) return false;
    const [lx, ly] = toLayerSpace(e, l);
    return Math.abs(lx) < (m.w * l.scale) / 2 && Math.abs(ly) < (m.h * l.scale) / 2;
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    for (let i = layers.length - 1; i >= 0; i--) {
      if (hitLayer(e, layers[i])) {
        setSelectedId(layers[i].id);
        const r = canvasRef.current!.getBoundingClientRect();
        drag.current = { id: layers[i].id, dx: (e.clientX - r.left) * (W / r.width) - layers[i].x, dy: (e.clientY - r.top) * (H / r.height) - layers[i].y };
        (e.target as HTMLCanvasElement).setPointerCapture(e.pointerId);
        return;
      }
    }
    setSelectedId(null);
  };
  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    if (!d) return;
    const r = canvasRef.current!.getBoundingClientRect();
    const x = (e.clientX - r.left) * (W / r.width) - d.dx;
    const y = (e.clientY - r.top) * (H / r.height) - d.dy;
    patchLayer(d.id, { x: Math.round(x), y: Math.round(y) });
  };

  const exportImage = async (mime: 'image/png' | 'image/jpeg' | 'image/webp') => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    setExporting(true);
    // ensure full-quality render
    draw();
    canvas.toBlob(blob => {
      setExporting(false);
      if (!blob) { store.toast('Export failed — canvas too large?', 'error'); return; }
      const ext = mime === 'image/png' ? 'png' : mime === 'image/jpeg' ? 'jpg' : 'webp';
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${fileName.replace(/[^\w.-]+/g, '_') || 'thumbnail'}.${ext}`;
      a.click();
      URL.revokeObjectURL(a.href);
      store.toast(`Exported ${ext.toUpperCase()} (${W}×${H})`, 'success');
    }, mime, 0.92);
  };

  if (!p) return null;
  const zMove = (dir: 1 | -1) => {
    if (!selectedId) return;
    setLayers(ls => {
      const i = ls.findIndex(l => l.id === selectedId);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= ls.length) return ls;
      const next = [...ls];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  };

  return (
    <div className="graphics-root">
      {/* toolbar */}
      <div className="panel-header" style={{ gap: 6, flexWrap: 'wrap' }}>
        <span>Thumbnail Studio</span>
        <select className="input" style={{ width: 210, fontSize: 11 }} value={sizeKey} onChange={e => setSizeKey(e.target.value as keyof typeof SIZES)}>
          {Object.keys(SIZES).map(k => <option key={k} value={k}>{k}</option>)}
        </select>
        <span style={{ width: 1, height: 18, background: 'var(--border)' }} />
        <button className="btn btn-sm" onClick={() => addLayer('text')}>＋ Text</button>
        <button className="btn btn-sm" onClick={() => addLayer('rect')}>＋ Rect</button>
        <button className="btn btn-sm" onClick={() => addLayer('ellipse')}>＋ Ellipse</button>
        <button className="btn btn-sm" onClick={() => addLayer('triangle')}>＋ Triangle</button>
        <button className="btn btn-sm" onClick={() => addLayer('star')}>＋ Star</button>
        <button className="btn btn-sm" onClick={() => void importFrame()} title="Render the current timeline frame as an image layer">⇩ Timeline Frame</button>
        <span style={{ flex: 1 }} />
        <input className="input" style={{ width: 140, fontSize: 11 }} value={fileName} onChange={e => setFileName(e.target.value)} title="File name" />
        <button className="btn btn-accent btn-sm" disabled={exporting} onClick={() => void exportImage('image/png')}>PNG</button>
        <button className="btn btn-sm" disabled={exporting} onClick={() => void exportImage('image/jpeg')}>JPG</button>
        <button className="btn btn-sm" disabled={exporting} onClick={() => void exportImage('image/webp')}>WebP</button>
      </div>

      <div className="graphics-body">
        {/* canvas */}
        <div className="graphics-canvas-wrap">
          <canvas
            ref={canvasRef}
            className="graphics-canvas"
            style={{ aspectRatio: `${W} / ${H}` }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={() => { drag.current = null; }}
            onPointerLeave={() => { drag.current = null; }}
          />
        </div>

        {/* layers + inspector */}
        <div className="graphics-side">
          <div className="ctx-label" style={{ padding: '6px 10px 2px' }}>Background</div>
          <div style={{ display: 'flex', gap: 6, padding: '0 10px', alignItems: 'center', flexWrap: 'wrap' }}>
            <select className="input" style={{ width: 110, height: 24, fontSize: 10 }} value={bg} onChange={e => setBg(e.target.value as BgKind)}>
              <option value="solid">Solid color</option>
              <option value="gradient">Gradient</option>
              <option value="transparent">Transparent</option>
            </select>
            {bg !== 'transparent' && <input type="color" className="input" style={{ width: 40, height: 24, padding: 2 }} value={bgColor} onChange={e => setBgColor(e.target.value)} />}
            {bg === 'gradient' && <>
              <span style={{ color: 'var(--text-2)' }}>→</span>
              <input type="color" className="input" style={{ width: 40, height: 24, padding: 2 }} value={bgColor2} onChange={e => setBgColor2(e.target.value)} />
              <input type="range" className="ux" style={{ width: 80 }} min={0} max={360} value={gradientAngle} onChange={e => setGradientAngle(Number(e.target.value))} title="Gradient angle" />
            </>}
          </div>

          <div className="ctx-label" style={{ padding: '8px 10px 2px', display: 'flex', justifyContent: 'space-between' }}>
            <span>Layers · {layers.length}</span>
            <span style={{ display: 'flex', gap: 4 }}>
              <button className="tl-mini-btn" title="Bring forward (z)" onClick={() => zMove(1)}>▲</button>
              <button className="tl-mini-btn" title="Send backward" onClick={() => zMove(-1)}>▼</button>
            </span>
          </div>
          <div className="graphics-layers">
            {[...layers].reverse().map(l => (
              <div key={l.id} className={`graphics-layer${selectedId === l.id ? ' active' : ''}`} onClick={() => setSelectedId(l.id)}>
                <span className="graphics-layer-kind">{l.kind === 'text' ? 'T' : l.kind === 'image' ? '▧' : '●'}</span>
                <span className="graphics-layer-name">{l.kind === 'text' ? (l.text || 'Text').split('\n')[0].slice(0, 28) : l.name}</span>
                <button className="tl-mini-btn" title="Duplicate" onClick={e => { e.stopPropagation(); const copy = { ...JSON.parse(JSON.stringify({ ...l, image: undefined })), id: uid(), x: l.x + 6, y: l.y + 6, name: `${l.name} copy`, image: l.image }; setLayers(ls => [...ls, copy]); }}>⧉</button>
                <button className="tl-mini-btn" title="Delete" onClick={e => { e.stopPropagation(); setLayers(ls => ls.filter(x => x.id !== l.id)); if (selectedId === l.id) setSelectedId(null); }}>✕</button>
              </div>
            ))}
          </div>

          {/* selected layer inspector */}
          {selected && (
            <div className="graphics-inspector">
              <div className="ctx-label" style={{ padding: '4px 10px 2px' }}>Selected — {selected.name}</div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4, padding: '0 10px' }}>
                <MiniField label="X (px)" value={selected.x} onChange={v => patchLayer(selected.id, { x: v })} />
                <MiniField label="Y (px)" value={selected.y} onChange={v => patchLayer(selected.id, { y: v })} />
                <MiniField label="Scale" value={selected.scale} step={0.05} onChange={v => patchLayer(selected.id, { scale: Math.max(0.05, v) })} />
                <MiniField label="Rotation°" value={selected.rotation} onChange={v => patchLayer(selected.id, { rotation: v })} />
                <MiniField label="Opacity %" value={Math.round(selected.opacity * 100)} onChange={v => patchLayer(selected.id, { opacity: Math.min(1, Math.max(0, v / 100)) })} />
              </div>
              {selected.kind === 'text' && (
                <>
                  <textarea className="input" style={{ margin: '6px 10px 0', width: 'calc(100% - 20px)' }} rows={2} value={selected.text} onChange={e => patchLayer(selected.id, { text: e.target.value })} />
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 4, padding: '6px 10px 0' }}>
                    <MiniField label="Size" value={selected.fontSize ?? 84} onChange={v => patchLayer(selected.id, { fontSize: Math.max(8, v) })} />
                    <MiniField label="Weight" value={selected.fontWeight ?? 800} step={100} onChange={v => patchLayer(selected.id, { fontWeight: Math.max(100, Math.min(900, v)) })} />
                    <label className="field">Align
                      <select className="input" value={selected.align ?? 'center'} onChange={e => patchLayer(selected.id, { align: e.target.value as CanvasTextAlign })}>
                        <option value="left">Left</option><option value="center">Center</option><option value="right">Right</option>
                      </select>
                    </label>
                  </div>
                  <div style={{ display: 'flex', gap: 8, padding: '6px 10px 0', alignItems: 'center', flexWrap: 'wrap' }}>
                    <label style={{ display: 'flex', gap: 4, alignItems: 'center', fontSize: 9.5 }}>Fill<input type="color" className="input" style={{ width: 34, height: 22, padding: 1 }} value={selected.color} onChange={e => patchLayer(selected.id, { color: e.target.value })} /></label>
                    <label style={{ display: 'flex', gap: 4, alignItems: 'center', fontSize: 9.5 }}>Stroke<input type="color" className="input" style={{ width: 34, height: 22, padding: 1 }} value={selected.strokeColor ?? '#000000'} onChange={e => patchLayer(selected.id, { strokeColor: e.target.value })} /></label>
                    <MiniField label="Stroke W" value={selected.strokeWidth ?? 0} onChange={v => patchLayer(selected.id, { strokeWidth: Math.max(0, v) })} small />
                    <label style={{ display: 'flex', gap: 4, alignItems: 'center', fontSize: 9.5, cursor: 'pointer' }}><input type="checkbox" checked={selected.shadow ?? true} onChange={e => patchLayer(selected.id, { shadow: e.target.checked })} />Shadow</label>
                  </div>
                </>
              )}
              {selected.kind !== 'text' && selected.kind !== 'image' && (
                <>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4, padding: '6px 10px 0' }}>
                    <MiniField label="Width" value={selected.w ?? 220} onChange={v => patchLayer(selected.id, { w: Math.max(2, v) })} />
                    <MiniField label="Height" value={selected.h ?? 140} onChange={v => patchLayer(selected.id, { h: Math.max(2, v) })} />
                    {selected.kind === 'rect' && <MiniField label="Corner radius" value={selected.radius ?? 0} onChange={v => patchLayer(selected.id, { radius: Math.max(0, v) })} />}
                  </div>
                  <div style={{ display: 'flex', gap: 4, padding: '6px 10px 0', alignItems: 'center' }}>
                    <span style={{ fontSize: 9.5, color: 'var(--text-2)' }}>Fill</span>
                    <input type="color" className="input" style={{ width: 44, height: 24, padding: 2 }} value={selected.color} onChange={e => patchLayer(selected.id, { color: e.target.value })} />
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function MiniField({ label, value, onChange, step, small }: { label: string; value: number; onChange: (v: number) => void; step?: number; small?: boolean }) {
  return (
    <label className="field">{label}
      <input className="input" type="number" step={step ?? 1} style={small ? { width: 64 } : undefined} value={Number(value.toFixed(2))} onChange={e => onChange(Number(e.target.value) || 0)} />
    </label>
  );
}

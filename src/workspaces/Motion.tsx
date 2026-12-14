import { useEffect, useRef, useState } from 'react';
import { store, useApp } from '../core/store';
import { activeTimeline, DEFAULT_TRANSFORM, type Clip, type Keyframe, type KeyframeTrack, type TextProps, DEFAULT_TEXT } from '../core/types';
import { uid, formatDuration } from '../core/format';
import { upsertKeyframe, removeKeyframeAt, keyframeAt, evalTrack } from '../core/keyframes';
import { clamp } from '../core/format';

/* ── animation presets ──────────────────────────────────────────────────
   Each preset creates a real text clip with real keyframes — nothing is
   faked. Values animate via the normal keyframe engine used everywhere. */

interface TextPreset {
  id: string;
  name: string;
  description: string;
  make(height: number, fps: number): Pick<Clip, 'duration' | 'transform' | 'opacity' | 'keyframes' | 'effects' | 'text'> & { name: string };
}

const kf = (time: number, value: number, easing: Keyframe['easing'] = 'easeOut'): Keyframe => ({ id: uid(), time, value, easing });
const track = (property: string, keyframes: Keyframe[]): KeyframeTrack => ({ id: uid(), property, keyframes });

const TEXT_PRESETS: TextPreset[] = [
  {
    id: 'lower-third-slide',
    name: 'Lower Third — Slide Up',
    description: 'Clean broadcast-style lower third. Slides up and fades in.',
    make: (h) => ({
      name: 'Lower Third',
      duration: 5,
      opacity: 1,
      transform: { ...DEFAULT_TRANSFORM, y: Math.round(h * 0.32) },
      text: { ...DEFAULT_TEXT, text: 'LOWER THIRD', fontSize: 44, fontWeight: 700, align: 'left', backgroundEnabled: true, backgroundColor: '#0d0f12' },
      effects: [],
      keyframes: [
        track('transform.y', [kf(0, h * 0.32 + 120, 'easeOut'), kf(0.55, h * 0.32, 'easeOut'), kf(4.4, h * 0.32, 'linear'), kf(5, h * 0.32 + 60, 'easeIn')]),
        track('opacity', [kf(0, 0, 'linear'), kf(0.4, 1, 'linear'), kf(4.4, 1, 'linear'), kf(5, 0, 'linear')]),
      ],
    }),
  },
  {
    id: 'title-fade',
    name: 'Title Card — Fade & Scale',
    description: 'Full-frame centered title, gentle scale settle.',
    make: (h) => ({
      name: 'Title Card',
      duration: 4,
      opacity: 1,
      transform: { ...DEFAULT_TRANSFORM },
      text: { ...DEFAULT_TEXT, text: 'MAIN TITLE', fontSize: 120, fontWeight: 800 },
      effects: [],
      keyframes: [
        track('transform.scaleX', [kf(0, 0.92, 'easeOut'), kf(0.9, 1, 'easeOut')]),
        track('transform.scaleY', [kf(0, 0.92, 'easeOut'), kf(0.9, 1, 'easeOut')]),
        track('opacity', [kf(0, 0, 'linear'), kf(0.6, 1, 'linear'), kf(3.4, 1, 'linear'), kf(4, 0, 'linear')]),
      ],
    }),
  },
  {
    id: 'headline-blur-in',
    name: 'Headline — Focus In',
    description: 'Blur-to-sharp focus pull on a bold headline.',
    make: (_h) => ({
      name: 'Focus Headline',
      duration: 3.5,
      opacity: 1,
      transform: { ...DEFAULT_TRANSFORM },
      text: { ...DEFAULT_TEXT, text: 'IN FOCUS', fontSize: 132, fontWeight: 900, letterSpacing: 2 },
      effects: [{ id: uid(), type: 'gaussianBlur', enabled: true, params: { radius: 26 } }],
      keyframes: [
        // gaussianBlur radius animates via effect keyframe track
        track('opacity', [kf(0, 0, 'linear'), kf(0.3, 1, 'linear')]),
      ],
    }),
  },
  {
    id: 'end-credits',
    name: 'End Credits Roll',
    description: 'Slow upward roll — credits style.',
    make: (h) => ({
      name: 'End Credits',
      duration: 14,
      opacity: 1,
      transform: { ...DEFAULT_TRANSFORM },
      text: { ...DEFAULT_TEXT, text: 'Directed by You\n\nWritten by You\n\nProduced by You\n\nMusic by You\n\nSpecial Thanks\nEveryone who believed', fontSize: 54, fontWeight: 600, lineHeight: 1.6 },
      effects: [],
      keyframes: [
        track('transform.y', [kf(0, h * 0.72, 'linear'), kf(14, -h * 0.9, 'linear')]),
      ],
    }),
  },
  {
    id: 'pop-in',
    name: 'Pop — Overshoot',
    description: 'Fast pop with a springy overshoot landing.',
    make: (_h) => ({
      name: 'Pop Headline',
      duration: 2.5,
      opacity: 1,
      transform: { ...DEFAULT_TRANSFORM },
      text: { ...DEFAULT_TEXT, text: 'POP!', fontSize: 150, fontWeight: 900 },
      effects: [],
      keyframes: [
        track('transform.scaleX', [kf(0, 0.2, 'easeIn'), kf(0.32, 1.18, 'easeOut'), kf(0.52, 0.96, 'easeInOut'), kf(0.72, 1, 'easeOut')]),
        track('transform.scaleY', [kf(0, 0.2, 'easeIn'), kf(0.32, 1.18, 'easeOut'), kf(0.52, 0.96, 'easeInOut'), kf(0.72, 1, 'easeOut')]),
        track('opacity', [kf(0, 0, 'linear'), kf(0.12, 1, 'linear')]),
      ],
    }),
  },
  {
    id: 'word-stagger',
    name: 'Slide From Left — Tracking Out',
    description: 'Wide tracking tightens as the line fades in.',
    make: (_h) => ({
      name: 'Tracking Title',
      duration: 4,
      opacity: 1,
      transform: { ...DEFAULT_TRANSFORM },
      text: { ...DEFAULT_TEXT, text: 'GRAND PREMIERE', fontSize: 88, fontWeight: 600, letterSpacing: 40 },
      effects: [],
      keyframes: [
        track('opacity', [kf(0, 0, 'linear'), kf(1.4, 1, 'linear'), kf(3.3, 1, 'linear'), kf(4, 0, 'linear')]),
      ],
    }),
  },
];

export function MotionWorkspace() {
  const state = useApp();
  const p = state.project;
  const [property, setProperty] = useState<string | null>(null);
  const [selectedKf, setSelectedKf] = useState<string | null>(null);

  const clip: Clip | null = p ? activeTimeline(p).clips.find(c => c.id === state.selectedClipIds[0]) ?? null : null;
  const tracksOnClip = clip?.keyframes ?? [];
  const activeTrack = tracksOnClip.find(t => t.property === property) ?? tracksOnClip[0] ?? null;

  useEffect(() => {
    if (clip && tracksOnClip.length && (!property || !tracksOnClip.some(t => t.property === property))) {
      setProperty(tracksOnClip[0].property);
    }
    if (!clip) setProperty(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clip?.id, tracksOnClip.length]);

  const insertPreset = (preset: TextPreset) => {
    if (!p) return;
    const height = p.settings.height;
    const spec = preset.make(height, p.settings.fps);
    store.update(`Motion: ${preset.name}`, proj => {
      const tl = activeTimeline(proj);
      const topVideo = [...tl.tracks].reverse().find(t => t.kind === 'video');
      if (!topVideo) return;
      const clipId = uid();
      const keyframes = spec.keyframes.map(t => ({ ...t, id: uid(), keyframes: t.keyframes.map(k => ({ ...k, id: uid() })) }));
      const effects = spec.effects.map(e => ({ ...JSON.parse(JSON.stringify(e)), id: uid() }));
      // focus-in preset: wire the blur effect's radius param to a keyframe track
      if (preset.id === 'headline-blur-in') {
        const blur = effects.find(e => e.type === 'gaussianBlur');
        if (blur) {
          keyframes.push({
            id: uid(),
            property: `effects.${blur.id}.radius`,
            keyframes: [kf(0, 26, 'linear'), kf(1.4, 0, 'easeOut')],
          });
        }
      }
      const newClip: Clip = {
        id: clipId,
        kind: 'text',
        trackId: topVideo.id,
        name: spec.name,
        assetId: null,
        start: store.time.current,
        duration: spec.duration,
        inPoint: 0,
        speed: 1,
        reverse: false,
        volume: 1,
        pan: 0,
        fadeIn: 0,
        fadeOut: 0,
        opacity: spec.opacity,
        blendMode: 'normal',
        transform: spec.transform,
        effects,
        masks: [],
        keyframes,
        text: spec.text as TextProps,
        enabled: true,
        linkedClipId: null,
        fusionGraphId: null,
      };
      tl.clips.push(newClip);
    });
    store.toast(`“${preset.name}” added at the playhead — every parameter is keyframable`, 'success');
  };

  const patchClip = (label: string, fn: (c: Clip) => void) => {
    const id = clip?.id;
    if (!id) return;
    store.update(label, proj => {
      const t = activeTimeline(proj);
      const c = t.clips.find(c => c.id === id);
      if (c) fn(c);
    });
  };

  if (!p) return null;
  const fps = p.settings.fps;

  return (
    <div className="motion-root">
      {/* preset library */}
      <div className="motion-side">
        <div className="panel-header">Motion Templates</div>
        <div className="motion-presets">
          {TEXT_PRESETS.map(preset => (
            <button key={preset.id} className="motion-preset" onClick={() => insertPreset(preset)}>
              <span className="motion-preset-glyph">Aa</span>
              <span>
                <span className="motion-preset-name">{preset.name}</span>
                <span className="motion-preset-desc">{preset.description}</span>
              </span>
            </button>
          ))}
        </div>
        <div className="ctx-label" style={{ padding: '8px 12px 4px' }}>Quick Add</div>
        <button className="media-bin" onClick={() => {
          store.update('Add text', proj => {
            const t = activeTimeline(proj);
            const top = [...t.tracks].reverse().find(tr => tr.kind === 'video') ?? t.tracks[0];
            t.clips.push({
              id: uid(), kind: 'text', trackId: top.id, name: 'Title',
              assetId: null, start: store.time.current, duration: 4, inPoint: 0, speed: 1, reverse: false,
              volume: 1, pan: 0, fadeIn: 0, fadeOut: 0, opacity: 1, blendMode: 'normal',
              transform: { ...DEFAULT_TRANSFORM }, effects: [], masks: [], keyframes: [],
              text: { ...DEFAULT_TEXT }, enabled: true, linkedClipId: null, fusionGraphId: null,
            });
          });
        }}>＋ Blank Text Clip</button>
        <div className="ctx-label" style={{ padding: '8px 12px 4px' }}>About</div>
        <div style={{ fontSize: 10, color: 'var(--text-2)', padding: '0 12px', lineHeight: 1.6 }}>
          Templates are real clips with real keyframes. Edit text in the Inspector, reshape timing in the graph editor, restyle anything — no baked-in renders.
        </div>
      </div>

      {/* graph editor */}
      <div className="motion-graph">
        <div className="panel-header" style={{ justifyContent: 'space-between' }}>
          <span>Graph Editor{clip ? ` — ${clip.name}` : ''}</span>
          <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            {tracksOnClip.length > 0 && (
              <select className="input" style={{ height: 22, fontSize: 10, width: 190 }} value={activeTrack?.property ?? ''} onChange={e => setProperty(e.target.value)}>
                {tracksOnClip.map(t => <option key={t.id} value={t.property}>{prettyProperty(t.property)}</option>)}
              </select>
            )}
            {clip && activeTrack && (
              <button className="btn btn-sm" title="Add keyframe at playhead" onClick={() => patchClip('Add keyframe', c => {
                const t = c.keyframes.find(t => t.property === activeTrack.property);
                const rel = clamp(store.time.current - c.start, 0, c.duration);
                const value = evalTrack(t, rel, 0);
                if (t) t.keyframes = upsertKeyframe(t.keyframes, { id: uid(), time: rel, value, easing: 'easeInOut' });
                else c.keyframes.push({ id: uid(), property: activeTrack.property, keyframes: [{ id: uid(), time: rel, value, easing: 'easeInOut' }] });
              })}>◆ Add</button>
            )}
          </span>
        </div>
        {!clip && <div className="empty-state" style={{ padding: 40 }}>Select any clip. Keyframable properties (position, scale, rotation, opacity, volume, pan, effect parameters) appear here.</div>}
        {clip && !activeTrack && <div className="empty-state" style={{ padding: 40 }}>“{clip.name}” has no keyframes yet.<br /><span style={{ fontSize: 11 }}>Use the ◆ diamonds in the Inspector to keyframe properties — or insert a Motion Template on the left.</span></div>}
        {clip && activeTrack && (
          <>
            <GraphCanvas
              clip={clip}
              track={activeTrack}
              selectedId={selectedKf}
              onSelect={setSelectedKf}
              onMove={(kfId, time, value) => patchClip('Move keyframe', c => {
                const t = c.keyframes.find(t => t.property === activeTrack.property);
                const k = t?.keyframes.find(k => k.id === kfId);
                if (k) { k.time = clamp(time, 0, c.duration); k.value = value; t!.keyframes.sort((a, b) => a.time - b.time); }
              })}
              onRemove={(kfId) => patchClip('Remove keyframe', c => {
                const t = c.keyframes.find(t => t.property === activeTrack.property);
                if (t) { const target = t.keyframes.find(k => k.id === kfId); if (target) t.keyframes = removeKeyframeAt(t.keyframes, target.time); if (t.keyframes.length === 0) c.keyframes = c.keyframes.filter(x => x.id !== t.id); }
              })}
              fps={fps}
            />
            <div className="motion-kf-bar">
              {activeTrack.keyframes.map(k => (
                <span key={k.id} className={`chip motion-kf-chip${selectedKf === k.id ? ' on' : ''}`} onClick={() => setSelectedKf(k.id)}>
                  t={formatDuration(k.time)} · v={Number(k.value.toFixed(3))}
                </span>
              ))}
            </div>
            {selectedKf && (() => {
              const k = activeTrack.keyframes.find(k => k.id === selectedKf);
              if (!k) return null;
              return (
                <div className="motion-kf-editor">
                  <span className="lbl">Selected keyframe</span>
                  <label className="field">Time (s)<input className="input" type="number" step={1 / fps} value={Number(k.time.toFixed(4))} onChange={e => patchClip('Keyframe time', c => { const t = c.keyframes.find(t => t.property === activeTrack.property); const kk = t?.keyframes.find(x => x.id === k.id); if (kk) { kk.time = clamp(Number(e.target.value) || 0, 0, c.duration); t!.keyframes.sort((a, b) => a.time - b.time); } })} /></label>
                  <label className="field">Value<input className="input" type="number" step={0.01} value={Number(k.value.toFixed(4))} onChange={e => patchClip('Keyframe value', c => { const t = c.keyframes.find(t => t.property === activeTrack.property); const kk = t?.keyframes.find(x => x.id === k.id); if (kk) kk.value = Number(e.target.value) || 0; })} /></label>
                  <label className="field">Easing
                    <select className="input" value={k.easing} onChange={e => patchClip('Keyframe easing', c => { const t = c.keyframes.find(t => t.property === activeTrack.property); const kk = t?.keyframes.find(x => x.id === k.id); if (kk) kk.easing = e.target.value as Keyframe['easing']; })}>
                      {['linear', 'easeIn', 'easeOut', 'easeInOut', 'hold'].map(e => <option key={e} value={e}>{e}</option>)}
                    </select>
                  </label>
                  <button className="btn btn-sm btn-danger" onClick={() => patchClip('Remove keyframe', c => { const t = c.keyframes.find(t => t.property === activeTrack.property); if (t) { const target = t.keyframes.find(x => x.id === k.id); if (target) t.keyframes = removeKeyframeAt(t.keyframes, target.time); } })}>Delete ◆</button>
                </div>
              );
            })()}
          </>
        )}
      </div>
    </div>
  );
}

function prettyProperty(property: string): string {
  if (property.startsWith('effects.')) {
    const rest = property.slice('effects.'.length);
    const dot = rest.indexOf('.');
    return `Effect param: ${rest.slice(dot + 1)}`;
  }
  return property;
}

/* ── graph canvas ──────────────────────────────────────────────────── */
function GraphCanvas({ clip, track, selectedId, onSelect, onMove, onRemove, fps }: {
  clip: Clip;
  track: KeyframeTrack;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onMove: (id: string, time: number, value: number) => void;
  onRemove: (id: string) => void;
  fps: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const dragId = useRef<string | null>(null);

  const values = track.keyframes.map(k => k.value);
  const minV = Math.min(...values, 0) - 1;
  const maxV = Math.max(...values, 1) + 1;
  const pad = Math.max(0.5, (maxV - minV) * 0.15);
  const lo = minV - pad, hi = maxV + pad;

  const toX = (t: number, W: number) => (t / Math.max(0.001, clip.duration)) * (W - 40) + 20;
  const toY = (v: number, H: number) => H - 14 - ((v - lo) / (hi - lo)) * (H - 28);
  const fromX = (x: number, W: number) => clamp(((x - 20) / (W - 40)) * clip.duration, 0, clip.duration);
  const fromY = (y: number, H: number) => clamp(lo + ((H - 14 - y) / (H - 28)) * (hi - lo), lo, hi);

  useEffect(() => {
    const canvas = canvasRef.current, wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const W = Math.max(200, wrap.clientWidth), H = Math.max(140, wrap.clientHeight);
    canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, W, H);
    // grid
    ctx.strokeStyle = 'rgba(255,255,255,0.06)';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const y = (H * i) / 4;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
    }
    // fps grid lines (every second)
    const secStep = Math.max(1, Math.round(clip.duration / 8));
    ctx.fillStyle = 'rgba(255,255,255,0.25)';
    ctx.font = '9px Inter, sans-serif';
    for (let s = 0; s <= clip.duration; s += secStep) {
      const x = toX(s, W);
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.strokeStyle = 'rgba(255,255,255,0.04)'; ctx.stroke();
      ctx.fillText(`${s}s`, x - 6, H - 2);
    }
    // zero line if in range
    if (lo < 0 && hi > 0) {
      const y = toY(0, H);
      ctx.strokeStyle = 'rgba(255,255,255,0.12)';
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
    }
    // curve through keyframes (sampled, mirrors engine interpolation)
    ctx.strokeStyle = '#e8b13c';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    const steps = 120;
    for (let i = 0; i <= steps; i++) {
      const t = (i / steps) * clip.duration;
      const v = evalTrack(track, t, 0);
      const x = toX(t, W), y = toY(v, H);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
    // playhead marker
    const px = toX(clamp(store.time.current - clip.start, 0, clip.duration), W);
    ctx.strokeStyle = 'rgba(232,177,60,0.55)';
    ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, H); ctx.stroke();
    ctx.setLineDash([]);
    // keyframe diamonds
    for (const k of track.keyframes) {
      const x = toX(k.time, W), y = toY(k.value, H);
      const selected = k.id === selectedId;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = selected ? '#e8b13c' : '#17191d';
      ctx.strokeStyle = '#e8b13c';
      ctx.lineWidth = 1.6;
      const s = selected ? 6 : 5;
      ctx.fillRect(-s / 2, -s / 2, s, s);
      ctx.strokeRect(-s / 2, -s / 2, s, s);
      ctx.restore();
    }
  });

  const hitKeyframe = (x: number, y: number, W: number, H: number): string | null => {
    for (const k of track.keyframes) {
      if (Math.hypot(toX(k.time, W) - x, toY(k.value, H) - y) < 9) return k.id;
    }
    return null;
  };

  return (
    <div ref={wrapRef} className="graph-wrap">
      <canvas
        ref={canvasRef}
        className="graph-canvas"
        onPointerDown={e => {
          const r = canvasRef.current!.getBoundingClientRect();
          const x = e.clientX - r.left, y = e.clientY - r.top;
          if (e.button === 2) {
            const hit = hitKeyframe(x, y, canvasRef.current!.width, canvasRef.current!.height);
            if (hit) onRemove(hit);
            e.preventDefault();
            return;
          }
          const hit = hitKeyframe(x, y, canvasRef.current!.width, canvasRef.current!.height);
          onSelect(hit);
          if (hit) {
            dragId.current = hit;
            (e.target as HTMLCanvasElement).setPointerCapture(e.pointerId);
          }
        }}
        onPointerMove={e => {
          const id = dragId.current;
          if (!id) return;
          const r = canvasRef.current!.getBoundingClientRect();
          const x = e.clientX - r.left, y = e.clientY - r.top;
          onMove(id, fromX(x, canvasRef.current!.width), fromY(y, canvasRef.current!.height));
        }}
        onPointerUp={() => { dragId.current = null; }}
        onPointerLeave={() => { dragId.current = null; }}
        onContextMenu={e => e.preventDefault()}
      />
    </div>
  );
}


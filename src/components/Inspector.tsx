import { useEffect, useMemo, useState } from 'react';
import { useApp, store } from '../core/store';
import { activeTimeline, type Clip, type EffectInstance, type MaskInstance } from '../core/types';
import { EFFECT_DEFS, EFFECT_DEF_MAP, type EffectParamDef } from '../core/effects';
import { TRANSITION_DEFS } from '../core/transitions';
import { keyframeAt, upsertKeyframe, removeKeyframeAt } from '../core/keyframes';
import { formatDuration, uid } from '../core/format';
import { openContextMenu } from '../core/contextMenu';
import { storage } from '../core/storage';
import type { ParsedLut } from '../core/lut';

const fp = (t: number) => t.toFixed(2);

export function Inspector() {
  const state = useApp();
  const p = state.project;
  const tl = p ? activeTimeline(p) : null;
  const selected = tl?.clips.find(c => c.id === state.selectedClipIds[0]) ?? null;
  const multi = state.selectedClipIds.length > 1;

  if (!p || !tl) return <div className="panel-body"><div className="empty-state">No project</div></div>;
  if (multi) {
    return (
      <div className="panel-body" style={{ padding: 12 }}>
        <div className="inspector-section">
          <div className="inspector-title">Multiple selection</div>
          <div style={{ fontSize: 12, marginBottom: 8 }}>{state.selectedClipIds.length} clips selected</div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button className="btn" onClick={() => store.duplicateSelection()}>Duplicate</button>
            <button className="btn" onClick={() => store.update('Enable clips', proj => { const t = activeTimeline(proj); for (const c of t.clips) if (state.selectedClipIds.includes(c.id)) c.enabled = true; })}>Enable</button>
            <button className="btn" onClick={() => store.update('Disable clips', proj => { const t = activeTimeline(proj); for (const c of t.clips) if (state.selectedClipIds.includes(c.id)) c.enabled = false; })}>Disable</button>
            <button className="btn btn-danger" onClick={() => store.deleteSelection(false)}>Delete</button>
          </div>
        </div>
      </div>
    );
  }
  if (!selected) {
    return (
      <div className="panel-body" style={{ padding: 12 }}>
        <div className="inspector-title">Timeline</div>
        <div className="slider-row"><span className="lbl">Timeline</span><span style={{ fontSize: 11 }}>{tl.name}</span></div>
        <div className="slider-row"><span className="lbl">Clips</span><span style={{ fontSize: 11 }}>{tl.clips.length}</span></div>
        <div className="slider-row"><span className="lbl">Markers</span><span style={{ fontSize: 11 }}>{tl.markers.length}</span></div>
        <div className="slider-row"><span className="lbl">Duration</span><span style={{ fontSize: 11 }}>{formatDuration(Math.max(0, ...tl.clips.map(c => c.start + c.duration)))}</span></div>
        <div className="divider" />
        <div style={{ fontSize: 10.5, color: 'var(--text-2)', lineHeight: 1.5 }}>
          Select a clip to edit its transform, effects, masks, transitions, keyframes, text and audio properties.
          <br /><br />
          Right-click clips for edit actions. <kbd className="kbd">S</kbd> splits at the playhead, <kbd className="kbd">B</kbd> enables the blade tool.
        </div>
      </div>
    );
  }

  const clip = selected;
  const playheadRel = Math.max(0, Math.min(clip.duration, store.time.current - clip.start));
  const isText = clip.kind === 'text';
  const isAudio = clip.kind === 'audio';
  const isAdjustment = clip.kind === 'adjustment';
  const asset = clip.assetId ? p.media.find(a => a.id === clip.assetId) : undefined;

  const patchClip = (label: string, fn: (c: Clip) => void) => {
    store.update(label, proj => {
      const t = activeTimeline(proj);
      const c = t.clips.find(c => c.id === clip.id);
      if (c) fn(c);
    });
  };
  const patchEffect = (effectId: string, label: string, fn: (e: EffectInstance) => void) =>
    patchClip(label, c => { const e = c.effects.find(e => e.id === effectId); if (e) fn(e); });
  const patchMask = (maskId: string, label: string, fn: (m: MaskInstance) => void) =>
    patchClip(label, c => { const m = c.masks.find(m => m.id === maskId); if (m) fn(m); });

  const kfToggle = (property: string, currentValue: number) => {
    patchClip('Toggle keyframe', c => {
      const track = c.keyframes.find(k => k.property === property);
      const existing = track ? keyframeAt(track.keyframes, playheadRel) : undefined;
      if (existing) {
        const remaining = removeKeyframeAt(track!.keyframes, playheadRel);
        if (remaining.length === 0) c.keyframes = c.keyframes.filter(k => k !== track);
        else track!.keyframes = remaining;
      } else {
        if (track) track.keyframes = upsertKeyframe(track.keyframes, { id: uid(), time: playheadRel, value: currentValue, easing: 'linear' });
        else c.keyframes.push({ id: uid(), property, keyframes: [{ id: uid(), time: playheadRel, value: currentValue, easing: 'linear' }] });
      }
    });
  };
  const kfHas = (property: string) => {
    const track = clip.keyframes.find(k => k.property === property);
    return track ? Boolean(keyframeAt(track.keyframes, playheadRel)) : false;
  };

  return (
    <div className="panel-body">
      {/* ── Clip ─────────────────────────────────────────── */}
      <div className="inspector-section">
        <div className="inspector-title"><span>Clip · {clip.kind.toUpperCase()}</span>
          <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer', textTransform: 'none', letterSpacing: 0, fontSize: 10 }}>
            <input type="checkbox" checked={clip.enabled} onChange={e => patchClip('Toggle clip', c => { c.enabled = e.target.checked; })} /> enabled
          </label>
        </div>
        <input className="input" style={{ marginBottom: 6, fontWeight: 600 }} value={clip.name} onChange={e => patchClip('Rename clip', c => { c.name = e.target.value; })} />
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, fontSize: 10.5 }}>
          <label className="field">Start (s)<input className="input" type="number" step={0.01} value={fp(clip.start)} onChange={e => patchClip('Move clip', c => { c.start = Math.max(0, Number(e.target.value) || 0); })} /></label>
          <label className="field">Duration (s)<input className="input" type="number" step={0.01} value={fp(clip.duration)} onChange={e => patchClip('Resize clip', c => { c.duration = Math.max(0.01, Number(e.target.value) || 0.01); })} /></label>
          <label className="field">Source In (s)<input className="input" type="number" step={0.01} value={fp(clip.inPoint)} onChange={e => patchClip('Slide source', c => { c.inPoint = Math.max(0, Number(e.target.value) || 0); })} /></label>
          <label className="field">Speed<input className="input" type="number" step={0.05} min={0} max={16} value={clip.speed} onChange={e => patchClip('Speed', c => { c.speed = Math.max(0, Number(e.target.value) || 1); })} /></label>
        </div>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 10.5, marginTop: 6, cursor: 'pointer' }}>
          <input type="checkbox" checked={clip.reverse} onChange={e => patchClip('Reverse', c => { c.reverse = e.target.checked; })} /> Reverse playback
        </label>
        {asset && (
          <div className="chip" style={{ marginTop: 6 }}>{asset.width > 0 ? `${asset.width}×${asset.height}` : asset.kind.toUpperCase()} · {asset.fps > 0 ? `${asset.fps}fps · ` : ''}{formatDuration(asset.duration)}{asset.missing ? ' · MISSING' : ''}</div>
        )}
        {isAdjustment && <div style={{ fontSize: 10, color: 'var(--purple)', marginTop: 6 }}>Effects on this layer apply to everything below it on the lower tracks.</div>}
      </div>

      {/* ── Text ─────────────────────────────────────────── */}
      {isText && clip.text && (
        <div className="inspector-section">
          <div className="inspector-title">Text</div>
          <textarea className="input" rows={2} value={clip.text.text} onChange={e => patchClip('Text', c => { if (c.text) c.text.text = e.target.value; })} />
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, marginTop: 6 }}>
            <label className="field">Size<input className="input" type="number" min={8} max={400} value={clip.text.fontSize} onChange={e => patchClip('Text size', c => { if (c.text) c.text.fontSize = Number(e.target.value) || 96; })} /></label>
            <label className="field">Weight
              <select className="input" value={clip.text.fontWeight} onChange={e => patchClip('Text weight', c => { if (c.text) c.text.fontWeight = Number(e.target.value); })}>
                {[300, 400, 500, 600, 700, 800, 900].map(w => <option key={w} value={w}>{w}</option>)}
              </select>
            </label>
            <label className="field">Color<input className="input" type="color" style={{ height: 26, padding: 2 }} value={clip.text.color} onChange={e => patchClip('Text color', c => { if (c.text) c.text.color = e.target.value; })} /></label>
            <label className="field">Align
              <select className="input" value={clip.text.align} onChange={e => patchClip('Text align', c => { if (c.text) c.text.align = e.target.value as 'left' | 'center' | 'right'; })}>
                <option value="left">Left</option><option value="center">Center</option><option value="right">Right</option>
              </select>
            </label>
            <label className="field">Letter spacing<input className="input" type="number" step={0.5} value={clip.text.letterSpacing} onChange={e => patchClip('Letter spacing', c => { if (c.text) c.text.letterSpacing = Number(e.target.value) || 0; })} /></label>
            <label className="field">Line height<input className="input" type="number" step={0.05} min={0.8} max={3} value={clip.text.lineHeight} onChange={e => patchClip('Line height', c => { if (c.text) c.text.lineHeight = Number(e.target.value) || 1.15; })} /></label>
            <label className="field">Stroke width<input className="input" type="number" min={0} max={40} value={clip.text.strokeWidth} onChange={e => patchClip('Stroke', c => { if (c.text) c.text.strokeWidth = Number(e.target.value) || 0; })} /></label>
            <label className="field">Stroke color<input className="input" type="color" style={{ height: 26, padding: 2 }} value={clip.text.strokeColor} onChange={e => patchClip('Stroke color', c => { if (c.text) c.text.strokeColor = e.target.value; })} /></label>
          </div>
          <div style={{ display: 'flex', gap: 10, marginTop: 6 }}>
            <label style={{ display: 'flex', gap: 5, alignItems: 'center', fontSize: 10.5, cursor: 'pointer' }}><input type="checkbox" checked={clip.text.shadow} onChange={e => patchClip('Shadow', c => { if (c.text) c.text.shadow = e.target.checked; })} /> Shadow</label>
            <label style={{ display: 'flex', gap: 5, alignItems: 'center', fontSize: 10.5, cursor: 'pointer' }}><input type="checkbox" checked={clip.text.backgroundEnabled} onChange={e => patchClip('Background', c => { if (c.text) c.text.backgroundEnabled = e.target.checked; })} /> Background bar</label>
          </div>
        </div>
      )}

      {/* ── Transform & keyframes ─────────────────────────── */}
      <div className="inspector-section">
        <div className="inspector-title"><span>Transform</span><button className="kf-btn" title="Reset transform" onClick={() => patchClip('Reset transform', c => { c.transform = { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, anchorX: 0.5, anchorY: 0.5 }; })}>↺</button></div>
        <KfSlider label="Position X" value={clip.transform.x} min={-2000} max={2000} step={1} unit="px" property="transform.x" onChange={v => patchClip('Move X', c => { c.transform.x = v; })} kfToggle={kfToggle} kfHas={kfHas} />
        <KfSlider label="Position Y" value={clip.transform.y} min={-1200} max={1200} step={1} unit="px" property="transform.y" onChange={v => patchClip('Move Y', c => { c.transform.y = v; })} kfToggle={kfToggle} kfHas={kfHas} />
        <KfSlider label="Scale X" value={clip.transform.scaleX} min={0.02} max={8} step={0.01} property="transform.scaleX" onChange={v => patchClip('Scale X', c => { c.transform.scaleX = v; })} kfToggle={kfToggle} kfHas={kfHas} />
        <KfSlider label="Scale Y" value={clip.transform.scaleY} min={0.02} max={8} step={0.01} property="transform.scaleY" onChange={v => patchClip('Scale Y', c => { c.transform.scaleY = v; })} kfToggle={kfToggle} kfHas={kfHas} />
        <KfSlider label="Rotation" value={clip.transform.rotation} min={-360} max={360} step={0.5} unit="°" property="transform.rotation" onChange={v => patchClip('Rotate', c => { c.transform.rotation = v; })} kfToggle={kfToggle} kfHas={kfHas} />
        <KfSlider label="Opacity" value={clip.opacity * 100} min={0} max={100} step={1} unit="%" property="opacity" onChange={v => patchClip('Opacity', c => { c.opacity = v / 100; })} kfToggle={(p_, v_) => kfToggle(p_, v_ / 100)} kfHas={kfHas} displayValue={clip.opacity * 100} />
        <div className="slider-row" style={{ marginTop: 4 }}>
          <span className="lbl" title="Blend mode with lower layers">Blend</span>
          <select className="input" value={clip.blendMode} onChange={e => patchClip('Blend mode', c => { c.blendMode = e.target.value as Clip['blendMode']; })}>
            {['normal','multiply','screen','overlay','darken','lighten','color-dodge','color-burn','hard-light','soft-light','difference','exclusion','hue','saturation','color','luminosity'].map(m => <option key={m} value={m}>{m}</option>)}
          </select>
        </div>
      </div>

      {/* ── Audio ─────────────────────────────────────────── */}
      {(isAudio || clip.kind === 'video' || clip.kind === 'image') && (
        <div className="inspector-section">
          <div className="inspector-title">Audio</div>
          <KfSlider label="Volume" value={clip.volume * 100} min={0} max={200} step={1} unit="%" property="volume" onChange={v => patchClip('Volume', c => { c.volume = v / 100; })} kfToggle={(p_, v_) => kfToggle(p_, v_ / 100)} kfHas={kfHas} displayValue={clip.volume * 100} />
          <KfSlider label="Pan" value={clip.pan * 100} min={-100} max={100} step={1} property="pan" onChange={v => patchClip('Pan', c => { c.pan = v / 100; })} kfToggle={(p_, v_) => kfToggle(p_, v_ / 100)} kfHas={kfHas} displayValue={clip.pan * 100} />
          <KfSlider label="Fade in" value={clip.fadeIn} min={0} max={5} step={0.05} unit="s" property="fadeIn" onChange={v => patchClip('Fade in', c => { c.fadeIn = v; })} kfToggle={kfToggle} kfHas={kfHas} kfDisabled />
          <KfSlider label="Fade out" value={clip.fadeOut} min={0} max={5} step={0.05} unit="s" property="fadeOut" onChange={v => patchClip('Fade out', c => { c.fadeOut = v; })} kfToggle={kfToggle} kfHas={kfHas} kfDisabled />
        </div>
      )}

      {/* ── Effects stack ─────────────────────────────────── */}
      <EffectsStack clip={clip} onPatchClip={patchClip} onPatchEffect={patchEffect} playheadRel={playheadRel} />

      {/* ── Masks ─────────────────────────────────────────── */}
      <MasksSection clip={clip} onPatchClip={patchClip} onPatchMask={patchMask} />

      {/* ── Transition in ─────────────────────────────────── */}
      <div className="inspector-section">
        <div className="inspector-title">Transition In</div>
        {clip.transitionIn ? (
          <>
            <div className="slider-row">
              <select className="input" value={clip.transitionIn.type} onChange={e => patchClip('Transition', c => { if (c.transitionIn) c.transitionIn.type = e.target.value; })}>
                {TRANSITION_DEFS.map(t => <option key={t.type} value={t.type}>{t.name}</option>)}
              </select>
              <input className="input" type="number" min={0.1} max={5} step={0.05} value={clip.transitionIn.duration} title="Duration (s)" onChange={e => patchClip('Transition duration', c => { if (c.transitionIn) c.transitionIn.duration = Math.max(0.1, Number(e.target.value) || 0.5); })} />
              <button className="btn btn-sm btn-danger" onClick={() => patchClip('Remove transition', c => { c.transitionIn = undefined; })}>Remove</button>
            </div>
            <div style={{ fontSize: 9.5, color: 'var(--text-2)', marginTop: 4 }}>Blended against the previous clip on this track. Set duration as low as 0.1s for a cut-like flash.</div>
          </>
        ) : (
          <div style={{ display: 'flex', gap: 6 }}>
            <select className="input" defaultValue="" onChange={e => { if (e.target.value) patchClip('Add transition', c => { const def = TRANSITION_DEFS.find(t => t.type === e.target.value); c.transitionIn = { type: e.target.value, duration: def?.defaultDuration ?? 1, params: {} }; }); e.target.value = ''; }}>
              <option value="">Add transition…</option>
              {TRANSITION_DEFS.map(t => <option key={t.type} value={t.type}>{t.name}</option>)}
            </select>
          </div>
        )}
      </div>
    </div>
  );
}

/* ── KfSlider — slider with keyframe diamond ─────────────────────────── */
function KfSlider({ label, value, min, max, step, unit, property, onChange, kfToggle, kfHas, displayValue, kfDisabled }: {
  label: string; value: number; min: number; max: number; step: number; unit?: string;
  property: string; onChange: (v: number) => void;
  kfToggle: (property: string, currentValue: number) => void;
  kfHas: (property: string) => boolean;
  displayValue?: number;
  kfDisabled?: boolean;
}) {
  const dv = displayValue ?? value;
  return (
    <div className="slider-row">
      <span className="lbl" title={label}>{label}</span>
      <input type="range" className="ux" min={min} max={max} step={step} value={value} onChange={e => onChange(Number(e.target.value))} />
      <span style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
        <input
          className="input" style={{ width: 54, height: 20, padding: '0 4px', fontSize: 10, textAlign: 'right' }}
          type="number" step={step} min={min} max={max} value={Number(dv.toFixed(3))}
          onChange={e => onChange(Number(e.target.value) || 0)}
        />
        {unit && <span style={{ fontSize: 9, color: 'var(--text-2)', width: 14 }}>{unit}</span>}
        {!kfDisabled && (
          <button className={`kf-btn${kfHas(property) ? ' on' : ''}`} title={kfHas(property) ? 'Remove keyframe at playhead' : 'Add keyframe at playhead'} onClick={() => kfToggle(property, value)}>◆</button>
        )}
      </span>
    </div>
  );
}

/* ── Effects stack ───────────────────────────────────────────────────── */
function EffectsStack({ clip, onPatchClip, onPatchEffect, playheadRel }: {
  clip: Clip;
  onPatchClip: (label: string, fn: (c: Clip) => void) => void;
  onPatchEffect: (effectId: string, label: string, fn: (e: EffectInstance) => void) => void;
  playheadRel: number;
}) {
  const [query, setQuery] = useState('');
  const [addOpen, setAddOpen] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return EFFECT_DEFS.filter(d => !q || d.name.toLowerCase().includes(q) || d.category.toLowerCase().includes(q));
  }, [query]);

  const kfFor = (effectId: string, paramKey: string) => {
    const property = `effects.${effectId}.${paramKey}`;
    const track = clip.keyframes.find(k => k.property === property);
    return track ? keyframeAt(track.keyframes, playheadRel) : undefined;
  };
  const toggleParamKf = (effectId: string, paramKey: string, currentValue: number) => {
    const property = `effects.${effectId}.${paramKey}`;
    onPatchClip('Toggle effect keyframe', c => {
      const track = c.keyframes.find(k => k.property === property);
      const existing = track ? keyframeAt(track.keyframes, playheadRel) : undefined;
      if (existing) {
        const remaining = removeKeyframeAt(track!.keyframes, playheadRel);
        if (!remaining.length) c.keyframes = c.keyframes.filter(k => k !== track);
        else track!.keyframes = remaining;
      } else if (track) {
        track.keyframes = upsertKeyframe(track.keyframes, { id: uid(), time: playheadRel, value: currentValue, easing: 'linear' });
      } else {
        c.keyframes.push({ id: uid(), property, keyframes: [{ id: uid(), time: playheadRel, value: currentValue, easing: 'linear' }] });
      }
    });
  };

  return (
    <div className="inspector-section">
      <div className="inspector-title">
        <span>Effects · {clip.effects.length}</span>
        <button className="btn btn-sm" onClick={() => setAddOpen(v => !v)}>+ Add</button>
      </div>

      {addOpen && (
        <div style={{ marginBottom: 8 }}>
          <input autoFocus className="input" placeholder="Search effects…" value={query} onChange={e => setQuery(e.target.value)} />
          <div style={{ maxHeight: 168, overflowY: 'auto', marginTop: 4, border: '1px solid var(--border)', borderRadius: 4 }}>
            {filtered.map(def => (
              <button
                key={def.type}
                className="ctx-item"
                style={{ width: '100%', border: 0, background: 'transparent', textAlign: 'left' }}
                onClick={() => {
                  onPatchClip('Add effect', c => {
                    const params: Record<string, number | string | boolean> = {};
                    for (const prm of def.params) params[prm.key] = prm.default;
                    c.effects.push({ id: uid(), type: def.type, enabled: true, params });
                  });
                  setAddOpen(false);
                  setQuery('');
                }}
              >
                <span>{def.name}</span>
                <span className="shortcut" style={{ marginLeft: 'auto' }}>{def.category}</span>
              </button>
            ))}
            {filtered.length === 0 && <div className="palette-empty">No effects match.</div>}
          </div>
        </div>
      )}

      {clip.effects.length === 0 && !addOpen && <div style={{ fontSize: 10, color: 'var(--text-2)' }}>No effects yet. Stack them — order matters.</div>}

      {clip.effects.map((ef, idx) => {
        const def = EFFECT_DEF_MAP[ef.type];
        const open = expanded === ef.id;
        return (
          <div key={ef.id} className={`fx-row${ef.enabled ? '' : ' fx-disabled'}`}>
            <div className="fx-row-head">
              <input type="checkbox" checked={ef.enabled} title="Enable / bypass" onChange={e => onPatchEffect(ef.id, 'Toggle effect', x => { x.enabled = e.target.checked; })} />
              <span className="name" onDoubleClick={() => setExpanded(open ? null : ef.id)}>{def?.name ?? ef.type}</span>
              <button className="tl-mini-btn" title={open ? 'Collapse' : 'Expand'} onClick={() => setExpanded(open ? null : ef.id)}>{open ? '▾' : '▸'}</button>
              <button className="tl-mini-btn" title="Move up (applied earlier)" disabled={idx === 0} onClick={() => onPatchClip('Reorder fx', c => { const i = c.effects.findIndex(e => e.id === ef.id); if (i > 0) { const [x] = c.effects.splice(i, 1); c.effects.splice(i - 1, 0, x); } })}>▲</button>
              <button className="tl-mini-btn" title="Move down" disabled={idx === clip.effects.length - 1} onClick={() => onPatchClip('Reorder fx', c => { const i = c.effects.findIndex(e => e.id === ef.id); if (i < c.effects.length - 1) { const [x] = c.effects.splice(i, 1); c.effects.splice(i + 1, 0, x); } })}>▼</button>
              <button className="tl-mini-btn" title="Duplicate effect" onClick={() => onPatchClip('Duplicate fx', c => { const i = c.effects.findIndex(e => e.id === ef.id); const src = c.effects[i]; c.effects.splice(i + 1, 0, { ...JSON.parse(JSON.stringify(src)), id: uid() }); })}>⧉</button>
              <button className="tl-mini-btn" title="Remove effect" onClick={() => onPatchClip('Remove fx', c => { c.effects = c.effects.filter(e => e.id !== ef.id); })}>✕</button>
            </div>
            {open && def && (
              <div className="fx-row-body">
                {def.params.map(prm => (
                  <EffectParamRow
                    key={prm.key}
                    def={prm}
                    value={ef.params[prm.key]}
                    onChange={v => onPatchEffect(ef.id, 'Edit effect', x => { x.params[prm.key] = v; })}
                    keyframeable={prm.type === 'number'}
                    kfOn={Boolean(kfFor(ef.id, prm.key))}
                    onToggleKf={() => toggleParamKf(ef.id, prm.key, Number(ef.params[prm.key]) || 0)}
                  />
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function EffectParamRow({ def, value, onChange, keyframeable, kfOn, onToggleKf }: {
  def: EffectParamDef;
  value: number | string | boolean | undefined;
  onChange: (v: number | string | boolean) => void;
  keyframeable?: boolean;
  kfOn?: boolean;
  onToggleKf?: () => void;
}) {
  const label = def.label;
  switch (def.type) {
    case 'number': {
      const num = Number(value ?? def.default ?? 0);
      return (
        <div className="slider-row" style={{ gridTemplateColumns: '92px 1fr 46px 18px' }}>
          <span className="lbl" title={label}>{label}</span>
          <input type="range" className="ux" min={def.min ?? 0} max={def.max ?? 100} step={def.step ?? 1} value={num} onChange={e => onChange(Number(e.target.value))} />
          <input className="input" style={{ height: 20, fontSize: 10, padding: '0 4px', textAlign: 'right' }} type="number" step={def.step ?? 1} value={num} onChange={e => onChange(Number(e.target.value) || 0)} />
          {keyframeable ? <button className={`kf-btn${kfOn ? ' on' : ''}`} title="Keyframe this parameter" onClick={onToggleKf}>◆</button> : <span />}
        </div>
      );
    }
    case 'boolean':
      return <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 11 }}><input type="checkbox" checked={Boolean(value ?? def.default)} onChange={e => onChange(e.target.checked)} />{label}</label>;
    case 'select':
      return (
        <div className="slider-row" style={{ gridTemplateColumns: '92px 1fr' }}>
          <span className="lbl">{label}</span>
          <select className="input" value={String(value ?? def.default)} onChange={e => onChange(e.target.value)}>
            {def.options?.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </div>
      );
    case 'color':
      return (
        <div className="slider-row" style={{ gridTemplateColumns: '92px 1fr' }}>
          <span className="lbl">{label}</span>
          <input type="color" className="input" style={{ padding: 2, height: 24 }} value={String(value ?? def.default)} onChange={e => onChange(e.target.value)} />
        </div>
      );
    case 'lut':
      return <LutParamRow label={label} value={String(value ?? '')} onChange={onChange} />;
    case 'string':
      return (
        <div className="slider-row" style={{ gridTemplateColumns: '92px 1fr' }}>
          <span className="lbl">{label}</span>
          <input className="input" value={String(value ?? def.default ?? '')} onChange={e => onChange(e.target.value)} />
        </div>
      );
    default:
      return null;
  }
}

export function useLutList(): { id: string; name: string }[] {
  const [luts, setLuts] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const ids = await storage.listLutIds();
        const out: { id: string; name: string }[] = [];
        for (const id of ids) {
          const lut = await storage.loadLut(id);
          out.push({ id, name: lut?.name ?? id.slice(0, 8) });
        }
        if (!cancelled) setLuts(out);
      } catch { /* ignore */ }
    })();
    return () => { cancelled = true; };
  }, []);
  return luts;
}

function LutParamRow({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const luts = useLutList();
  return (
    <div className="slider-row" style={{ gridTemplateColumns: '92px 1fr' }}>
      <span className="lbl">{label}</span>
      <select className="input" value={value} onChange={e => onChange(e.target.value)}>
        <option value="">— none —</option>
        {luts.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
      </select>
    </div>
  );
}

/* ── Masks ───────────────────────────────────────────────────────────── */
function MasksSection({ clip, onPatchClip, onPatchMask }: {
  clip: Clip;
  onPatchClip: (label: string, fn: (c: Clip) => void) => void;
  onPatchMask: (maskId: string, label: string, fn: (m: MaskInstance) => void) => void;
}) {
  const addMask = (kind: MaskInstance['kind']) => {
    onPatchClip('Add mask', c => {
      const base: MaskInstance = kind === 'polygon'
        ? { id: uid(), kind, enabled: true, points: [[0.35, 0.3], [0.65, 0.3], [0.65, 0.7], [0.35, 0.7]], feather: 12, invert: false, opacity: 1 }
        : { id: uid(), kind, enabled: true, points: [[0.3, 0.3], [0.7, 0.7]], feather: 12, invert: false, opacity: 1 };
      c.masks.push(base);
    });
  };
  return (
    <div className="inspector-section">
      <div className="inspector-title">
        <span>Masks · {clip.masks.length}</span>
        <span style={{ display: 'flex', gap: 4 }}>
          <button className="btn btn-sm" title="Add rectangle mask" onClick={() => addMask('rect')}>▭</button>
          <button className="btn btn-sm" title="Add ellipse mask" onClick={() => addMask('ellipse')}>◯</button>
          <button className="btn btn-sm" title="Add polygon mask" onClick={() => addMask('polygon')}>⬠</button>
        </span>
      </div>
      {clip.masks.map(mask => (
        <div key={mask.id} className={`fx-row${mask.enabled ? '' : ' fx-disabled'}`}>
          <div className="fx-row-head">
            <input type="checkbox" checked={mask.enabled} onChange={e => onPatchMask(mask.id, 'Toggle mask', m => { m.enabled = e.target.checked; })} />
            <span className="name">{mask.kind === 'rect' ? '▭ Rectangle' : mask.kind === 'ellipse' ? '◯ Ellipse' : '⬠ Polygon'}</span>
            <label style={{ display: 'flex', gap: 3, alignItems: 'center', fontSize: 9.5 }} title="Invert mask"><input type="checkbox" checked={mask.invert} onChange={e => onPatchMask(mask.id, 'Invert mask', m => { m.invert = e.target.checked; })} />invert</label>
            <button className="tl-mini-btn" onClick={() => onPatchClip('Remove mask', c => { c.masks = c.masks.filter(m => m.id !== mask.id); })}>✕</button>
          </div>
          <div className="fx-row-body">
            <div className="slider-row">
              <span className="lbl">Feather</span>
              <input type="range" className="ux" min={0} max={200} step={1} value={mask.feather} onChange={e => onPatchMask(mask.id, 'Feather', m => { m.feather = Number(e.target.value); })} />
              <span className="val">{mask.feather}px</span>
            </div>
            <div className="slider-row">
              <span className="lbl">Opacity</span>
              <input type="range" className="ux" min={0} max={100} step={1} value={mask.opacity * 100} onChange={e => onPatchMask(mask.id, 'Mask opacity', m => { m.opacity = Number(e.target.value) / 100; })} />
              <span className="val">{Math.round(mask.opacity * 100)}%</span>
            </div>
            {mask.kind !== 'polygon' && mask.points.length >= 2 && (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: 4 }}>
                {['X %', 'Y %', 'W %', 'H %'].map((lbl, i) => {
                  const [a, b] = mask.points;
                  const vals = [a[0] * 100, a[1] * 100, Math.abs(b[0] - a[0]) * 100, Math.abs(b[1] - a[1]) * 100];
                  return (
                    <label key={i} className="field">{lbl}
                      <input className="input" type="number" value={Number(vals[i].toFixed(1))} onChange={e => {
                        const v = Number(e.target.value) || 0;
                        onPatchMask(mask.id, 'Mask bounds', m => {
                          const [p0, p1] = m.points;
                          const cur = [p0[0] * 100, p0[1] * 100, Math.abs(p1[0] - p0[0]) * 100, Math.abs(p1[1] - p0[1]) * 100];
                          cur[i] = v;
                          m.points = [[cur[0] / 100, cur[1] / 100], [(cur[0] + cur[2]) / 100, (cur[1] + cur[3]) / 100]];
                        });
                      }} />
                    </label>
                  );
                })}
              </div>
            )}
            {mask.kind === 'polygon' && (
              <div>
                <div style={{ fontSize: 9, color: 'var(--text-2)', marginBottom: 4 }}>Points (normalized 0–1). Click “+ pt” to add, ✕ to remove.</div>
                {mask.points.map((pt, i) => (
                  <div key={i} style={{ display: 'flex', gap: 4, alignItems: 'center', marginBottom: 3 }}>
                    <input className="input" style={{ width: 60 }} type="number" step={0.01} value={pt[0]} onChange={e => onPatchMask(mask.id, 'Poly point', m => { m.points[i] = [Number(e.target.value) || 0, m.points[i][1]]; })} />
                    <input className="input" style={{ width: 60 }} type="number" step={0.01} value={pt[1]} onChange={e => onPatchMask(mask.id, 'Poly point', m => { m.points[i] = [m.points[i][0], Number(e.target.value) || 0]; })} />
                    <button className="tl-mini-btn" onClick={() => onPatchMask(mask.id, 'Remove point', m => { if (m.points.length > 3) m.points.splice(i, 1); })}>✕</button>
                  </div>
                ))}
                <button className="btn btn-sm" onClick={() => onPatchMask(mask.id, 'Add point', m => { const last = m.points[m.points.length - 1]; m.points.push([Math.min(1, last[0] + 0.05), last[1]]); })}>+ Point</button>
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

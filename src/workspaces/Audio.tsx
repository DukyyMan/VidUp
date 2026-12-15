import { useEffect, useRef, useState } from 'react';
import { store, useApp } from '../core/store';
import { activeTimeline, type Project, type Track, type TrackFxInstance } from '../core/types';
import { loadAudioBuffer } from '../engine/audioEngine';
import { getMasterAnalyser } from '../engine/playback';
import { uid } from '../core/format';

const TRACK_FX: { type: string; label: string; params: { key: string; label: string; min: number; max: number; step: number; def: number; unit?: string }[] }[] = [
  { type: 'eq3', label: '3-Band EQ', params: [
    { key: 'low', label: 'Low gain', min: -18, max: 18, step: 0.5, def: 0, unit: 'dB' },
    { key: 'midFreq', label: 'Mid freq', min: 200, max: 6000, step: 10, def: 1000, unit: 'Hz' },
    { key: 'mid', label: 'Mid gain', min: -18, max: 18, step: 0.5, def: 0, unit: 'dB' },
    { key: 'high', label: 'High gain', min: -18, max: 18, step: 0.5, def: 0, unit: 'dB' },
  ] },
  { type: 'compressor', label: 'Compressor', params: [
    { key: 'threshold', label: 'Threshold', min: -60, max: 0, step: 0.5, def: -18, unit: 'dB' },
    { key: 'knee', label: 'Knee', min: 0, max: 40, step: 0.5, def: 6, unit: 'dB' },
    { key: 'ratio', label: 'Ratio', min: 1, max: 20, step: 0.1, def: 3, unit: ':1' },
    { key: 'attack', label: 'Attack', min: 0, max: 0.5, step: 0.001, def: 0.012, unit: 's' },
    { key: 'release', label: 'Release', min: 0, max: 1.5, step: 0.005, def: 0.18, unit: 's' },
  ] },
  { type: 'limiter', label: 'Limiter', params: [
    { key: 'threshold', label: 'Ceiling', min: -20, max: 0, step: 0.1, def: -2, unit: 'dB' },
  ] },
  { type: 'highpass', label: 'Highpass Filter', params: [
    { key: 'frequency', label: 'Cutoff', min: 10, max: 800, step: 1, def: 80, unit: 'Hz' },
  ] },
  { type: 'lowpass', label: 'Lowpass Filter', params: [
    { key: 'frequency', label: 'Cutoff', min: 200, max: 20000, step: 10, def: 12000, unit: 'Hz' },
  ] },
  { type: 'reverb', label: 'Convolution Reverb', params: [
    { key: 'seconds', label: 'Room size', min: 0.2, max: 6, step: 0.05, def: 1.8, unit: 's' },
    { key: 'decay', label: 'Decay', min: 0.5, max: 8, step: 0.1, def: 2.4 },
    { key: 'mix', label: 'Wet mix', min: 0, max: 0.6, step: 0.01, def: 0.22 },
  ] },
  { type: 'delay', label: 'Delay / Echo', params: [
    { key: 'time', label: 'Time', min: 0.02, max: 1.5, step: 0.005, def: 0.28, unit: 's' },
    { key: 'feedback', label: 'Feedback', min: 0, max: 0.85, step: 0.01, def: 0.32 },
    { key: 'mix', label: 'Mix', min: 0, max: 0.6, step: 0.01, def: 0.18 },
  ] },
  { type: 'distortion', label: 'Distortion', params: [
    { key: 'amount', label: 'Amount', min: 0, max: 1, step: 0.01, def: 0.4 },
  ] },
  { type: 'chorus', label: 'Chorus', params: [
    { key: 'rate', label: 'Rate', min: 0.1, max: 4, step: 0.05, def: 0.8, unit: 'Hz' },
    { key: 'mix', label: 'Mix', min: 0, max: 0.6, step: 0.01, def: 0.35 },
  ] },
  { type: 'flanger', label: 'Flanger', params: [
    { key: 'rate', label: 'Rate', min: 0.05, max: 2, step: 0.02, def: 0.35, unit: 'Hz' },
    { key: 'mix', label: 'Mix', min: 0, max: 0.6, step: 0.01, def: 0.35 },
  ] },
  { type: 'widener', label: 'Stereo Widener', params: [
    { key: 'width', label: 'Width', min: 0.5, max: 2, step: 0.01, def: 1.4 },
  ] },
  { type: 'bassBoost', label: 'Bass Boost', params: [
    { key: 'gain', label: 'Gain', min: 0, max: 12, step: 0.5, def: 6, unit: 'dB' },
  ] },
  { type: 'deEsser', label: 'De-Esser', params: [
    { key: 'frequency', label: 'Freq', min: 4000, max: 10000, step: 50, def: 6500, unit: 'Hz' },
    { key: 'threshold', label: 'Threshold', min: -40, max: 0, step: 0.5, def: -26, unit: 'dB' },
    { key: 'ratio', label: 'Ratio', min: 1, max: 20, step: 0.5, def: 6, unit: ':1' },
  ] },
];

/** Instantaneous RMS over a small window — cheap enough for 30fps meters. */
function rmsAt(buffer: AudioBuffer, sourceTimeSec: number, windowSamples = 2048): number {
  const ch = buffer.getChannelData(0);
  const center = Math.max(0, Math.min(ch.length - 1, Math.floor(sourceTimeSec * buffer.sampleRate)));
  const from = Math.max(0, center - windowSamples / 2);
  const to = Math.min(ch.length, center + windowSamples / 2);
  let sum = 0;
  for (let i = from; i < to; i++) sum += ch[i] * ch[i];
  const n = Math.max(1, to - from);
  return Math.sqrt(sum / n);
}

export function AudioWorkspace() {
  const state = useApp();
  const p = state.project;
  const tl = p ? activeTimeline(p) : null;
  const audioTracks = tl?.tracks.filter(t => t.kind === 'audio') ?? [];
  const videoTracks = tl?.tracks.filter(t => t.kind === 'video') ?? [];

  // preload decoded audio buffers for all assets used in this timeline
  const bufferMap = useRef(new Map<string, AudioBuffer | null>());
  useEffect(() => {
    if (!p || !tl) return;
    let cancelled = false;
    const needed = new Set<string>();
    for (const c of tl.clips) if (c.assetId) needed.add(c.assetId);
    (async () => {
      for (const id of needed) {
        if (bufferMap.current.has(id)) continue;
        const buf = await loadAudioBuffer(id);
        if (cancelled) return;
        bufferMap.current.set(id, buf);
      }
    })();
    return () => { cancelled = true; };
  }, [p, tl]);

  void videoTracks;

  if (!p || !tl) return null;

  const patchTrack = (trackId: string, label: string, fn: (t: Track) => void) => {
    store.update(label, proj => {
      const t = activeTimeline(proj).tracks.find(t => t.id === trackId);
      if (t) fn(t);
    });
  };

  return (
    <div className="mixer-root">
      <div className="panel-header" style={{ justifyContent: 'space-between' }}>
        <span>Mixer — {tl.name}</span>
        <span style={{ fontSize: 10, color: 'var(--text-2)' }}>Live meters · FX render in preview and export · Ducking: source → target track</span>
      </div>
      <div className="mixer-scroll">
        {audioTracks.length === 0 && <div className="empty-state">No audio tracks. Use Timeline → ＋ A to add one.</div>}
        {audioTracks.map(track => (
          <ChannelStrip
            key={track.id}
            track={track}
            allAudioTracks={audioTracks}
            bufferMap={bufferMap}
            onPatch={patchTrack}
          />
        ))}
        <MasterStrip />
      </div>
      <div className="mixer-foot">
        <span style={{ fontSize: 10, color: 'var(--text-2)' }}>Volume automation: select a clip → Inspector → Volume ◆, animate over time. Ducking reduces this track automatically while another track is audible.</span>
      </div>
    </div>
  );
}

function ChannelStrip({ track, allAudioTracks, bufferMap, onPatch }: {
  track: Track;
  allAudioTracks: Track[];
  bufferMap: React.MutableRefObject<Map<string, AudioBuffer | null>>;
  onPatch: (trackId: string, label: string, fn: (t: Track) => void) => void;
}) {
  const state = useApp();
  const meterRef = useRef<HTMLCanvasElement>(null);
  const [fxType, setFxType] = useState('eq3');
  const [showDuck, setShowDuck] = useState(false);
  const db = (g: number) => (g <= 0.0001 ? '-∞' : (20 * Math.log10(g)).toFixed(1));
  const gainDb = (dB: number) => Math.pow(10, dB / 20);

  // live meter
  useEffect(() => {
    let raf = 0;
    let level = 0;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const canvas = meterRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const p = store.state.project;
      let target = 0;
      if (p) {
        const tl = activeTimeline(p);
        const tNow = store.time.current;
        for (const clip of tl.clips) {
          if (clip.trackId !== track.id || !clip.assetId) continue;
          if (tNow < clip.start || tNow >= clip.start + clip.duration) continue;
          const buf = bufferMap.current.get(clip.assetId);
          if (!buf) continue;
          const speed = Math.abs(clip.speed || 1);
          const srcT = clip.inPoint + (tNow - clip.start) * speed;
          let v = rmsAt(buf, srcT) * clip.volume * track.gain;
          if (track.muted) v = 0;
          if (v > target) target = v;
        }
        // solo logic
        const anySolo = tl.tracks.some(t => t.kind === 'audio' && t.solo);
        if (anySolo && !track.solo) target = 0;
      }
      // ballistics: fast attack, slow release
      level = target > level ? level * 0.35 + target * 0.65 : level * 0.88 + target * 0.12;
      const W = canvas.width, H = canvas.height;
      ctx.clearRect(0, 0, W, H);
      ctx.fillStyle = '#101216';
      ctx.fillRect(0, 0, W, H);
      const frac = Math.min(1, level / 1.0);
      const g = ctx.createLinearGradient(0, 0, W, 0);
      g.addColorStop(0, '#4cc26b'); g.addColorStop(0.72, '#b6d94c'); g.addColorStop(0.88, '#e8b13c'); g.addColorStop(1, '#ff5d5d');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W * frac, H);
      // clip indicator
      if (level > 0.99) { ctx.fillStyle = '#ff5d5d'; ctx.fillRect(W - 6, 0, 6, H); }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [track.id, track.gain, track.muted, track.solo, bufferMap]);

  return (
    <div className="channel-strip">
      {/* header */}
      <div className="strip-head">
        <button className={`tl-mini-btn${track.solo ? ' on' : ''}`} title="Solo (S)" onClick={() => onPatch(track.id, 'Solo track', t => { t.solo = !t.solo; })}>S</button>
        <button className={`tl-mini-btn${track.muted ? ' on' : ''}`} title="Mute (M)" onClick={() => onPatch(track.id, 'Mute track', t => { t.muted = !t.muted; })}>M</button>
        <span className="strip-name" title={track.name}>{track.name}</span>
        {track.duckEnabled && <span className="chip" style={{ fontSize: 8 }}>DUCK</span>}
      </div>

      {/* meter */}
      <canvas ref={meterRef} className="meter-bar" width={170} height={7} />

      {/* fader + pan */}
      <div className="strip-fader">
        <input
          type="range" className="ux vertical"
          min={-60} max={6} step={0.1}
          value={Math.max(-60, Math.min(6, 20 * Math.log10(Math.max(0.0001, track.gain))))}
          onChange={e => onPatch(track.id, 'Track gain', t => { t.gain = gainDb(Number(e.target.value)); })}
          title={`Gain: ${db(track.gain)} dB`}
        />
        <div className="strip-db">{db(track.gain)} dB</div>
      </div>
      <div className="slider-row" style={{ gridTemplateColumns: '28px 1fr 34px', padding: '0 8px' }}>
        <span className="lbl">Pan</span>
        <input type="range" className="ux" min={-100} max={100} step={1} value={Math.round(track.pan * 100)} onChange={e => onPatch(track.id, 'Track pan', t => { t.pan = Number(e.target.value) / 100; })} />
        <span className="val" style={{ textAlign: 'right' }}>{track.pan === 0 ? 'C' : track.pan < 0 ? `L${-Math.round(track.pan * 100)}` : `R${Math.round(track.pan * 100)}`}</span>
      </div>

      {/* FX rack */}
      <div className="strip-fx">
        <div className="strip-fx-head">
          <span>Inserts</span>
          <span style={{ display: 'flex', gap: 4 }}>
            <select className="input" style={{ height: 20, fontSize: 9, width: 110 }} value={fxType} onChange={e => setFxType(e.target.value)}>
              {TRACK_FX.map(f => <option key={f.type} value={f.type}>{f.label}</option>)}
            </select>
            <button className="tl-mini-btn" title="Add insert" onClick={() => {
              const def = TRACK_FX.find(f => f.type === fxType)!;
              onPatch(track.id, 'Add insert FX', t => {
                const params: Record<string, number | string | boolean> = {};
                for (const prm of def.params) params[prm.key] = prm.def;
                t.fx.push({ id: uid(), type: def.type, enabled: true, params });
              });
            }}>＋</button>
          </span>
        </div>
        {track.fx.length === 0 && <div className="strip-fx-empty">No inserts</div>}
        {track.fx.map(fx => {
          const def = TRACK_FX.find(f => f.type === fx.type);
          return (
            <div key={fx.id} className={`strip-fx-row${fx.enabled ? '' : ' fx-disabled'}`}>
              <div className="strip-fx-row-head">
                <input type="checkbox" checked={fx.enabled} title="Enable / bypass" onChange={e => onPatch(track.id, 'Toggle insert', t => { const f = t.fx.find(f => f.id === fx.id); if (f) f.enabled = e.target.checked; })} />
                <span className="strip-fx-name">{def?.label ?? fx.type}</span>
                <button className="tl-mini-btn" title="Remove insert" onClick={() => onPatch(track.id, 'Remove insert', t => { t.fx = t.fx.filter(f => f.id !== fx.id); })}>✕</button>
              </div>
              {def && def.params.map(prm => (
                <div key={prm.key} className="slider-row" style={{ gridTemplateColumns: '58px 1fr 38px', padding: '0 4px' }}>
                  <span className="lbl" style={{ fontSize: 9 }} title={prm.label}>{prm.label}</span>
                  <input type="range" className="ux" min={prm.min} max={prm.max} step={prm.step} value={Number(fx.params[prm.key] ?? prm.def)} onChange={e => onPatch(track.id, 'Insert param', t => { const f = t.fx.find(f => f.id === fx.id); if (f) f.params[prm.key] = Number(e.target.value); })} />
                  <span className="val" style={{ fontSize: 8.5, textAlign: 'right' }}>{Number(fx.params[prm.key] ?? prm.def)}{prm.unit ?? ''}</span>
                </div>
              ))}
            </div>
          );
        })}
      </div>

      {/* ducking */}
      <div className="strip-duck">
        <button className="strip-duck-toggle" onClick={() => setShowDuck(v => !v)}>
          {showDuck ? '▾' : '▸'} Ducking {track.duckEnabled ? `(${track.duckAmount} dB)` : 'off'}
        </button>
        {showDuck && (
          <div className="strip-duck-body">
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 10.5 }}>
              <input type="checkbox" checked={track.duckEnabled} onChange={e => onPatch(track.id, 'Enable ducking', t => { t.duckEnabled = e.target.checked; })} />
              Duck this track when a source is audible
            </label>
            <div className="slider-row" style={{ gridTemplateColumns: '58px 1fr 40px' }}>
              <span className="lbl">Reduction</span>
              <input type="range" className="ux" min={-30} max={0} step={0.5} value={track.duckAmount} onChange={e => onPatch(track.id, 'Duck amount', t => { t.duckAmount = Number(e.target.value); })} />
              <span className="val" style={{ fontSize: 9 }}>{track.duckAmount} dB</span>
            </div>
            <div className="slider-row" style={{ gridTemplateColumns: '58px 1fr 40px' }}>
              <span className="lbl">Attack</span>
              <input type="range" className="ux" min={1} max={500} step={1} value={track.duckAttack} onChange={e => onPatch(track.id, 'Duck attack', t => { t.duckAttack = Number(e.target.value); })} />
              <span className="val" style={{ fontSize: 9 }}>{track.duckAttack} ms</span>
            </div>
            <div className="slider-row" style={{ gridTemplateColumns: '58px 1fr 40px' }}>
              <span className="lbl">Release</span>
              <input type="range" className="ux" min={10} max={2000} step={5} value={track.duckRelease} onChange={e => onPatch(track.id, 'Duck release', t => { t.duckRelease = Number(e.target.value); })} />
              <span className="val" style={{ fontSize: 9 }}>{track.duckRelease} ms</span>
            </div>
            <div style={{ fontSize: 9, color: 'var(--text-2)', marginTop: 2 }}>Sources:</div>
            {allAudioTracks.filter(t => t.id !== track.id).map(src => (
              <label key={src.id} style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 10 }}>
                <input type="checkbox" checked={track.duckFrom.includes(src.id)} onChange={e => onPatch(track.id, 'Duck source', t => { t.duckFrom = e.target.checked ? [...t.duckFrom, src.id] : t.duckFrom.filter(id => id !== src.id); })} />
                {src.name}
              </label>
            ))}
            {allAudioTracks.length < 2 && <div style={{ fontSize: 9, color: 'var(--text-2)' }}>Add another audio track to use as a duck source.</div>}
          </div>
        )}
      </div>
    </div>
  );
}

function MasterStrip() {
  const meterRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let raf = 0;
    let level = 0;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const canvas = meterRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      let target = 0;
      const analyser = getMasterAnalyser();
      if (analyser && store.state.playing) {
        const data = new Uint8Array(analyser.fftSize);
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) { const v = (data[i] - 128) / 128; sum += v * v; }
        target = Math.sqrt(sum / data.length) * 2.4;
      }
      level = Math.max(target, level * 0.88);
      const W = canvas.width, H = canvas.height;
      ctx.clearRect(0, 0, W, H);
      ctx.fillStyle = '#101216';
      ctx.fillRect(0, 0, W, H);
      const frac = Math.min(1, level);
      const g = ctx.createLinearGradient(0, 0, W, 0);
      g.addColorStop(0, '#4cc26b'); g.addColorStop(0.72, '#b6d94c'); g.addColorStop(0.88, '#e8b13c'); g.addColorStop(1, '#ff5d5d');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W * frac, H);
      if (level > 0.99) { ctx.fillStyle = '#ff5d5d'; ctx.fillRect(W - 6, 0, 6, H); }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, []);
  return (
    <div className="channel-strip master">
      <div className="strip-head"><span className="strip-name" style={{ color: 'var(--accent)' }}>MASTER</span></div>
      <canvas ref={meterRef} className="meter-bar" width={170} height={9} />
      <div style={{ fontSize: 9.5, color: 'var(--text-2)', padding: '6px 10px', lineHeight: 1.5 }}>
        Stereo mix bus.<br />Export measures integrated LUFS offline and applies true-peak safe levels in the codec.
      </div>
    </div>
  );
}

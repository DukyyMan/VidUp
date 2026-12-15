import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { store, useApp } from '../core/store';
import { activeTimeline, timelineDuration, type ExportSettings, type Project, type Timeline } from '../core/types';
import { exportTimeline, exportWav, cancelExport, estimateFileSize, ExportFrameProvider } from '../engine/exporter';
import { renderScene } from '../engine/compositor';
import { useProjectLuts } from '../components/useProjectLuts';
import { renderMixdown } from '../engine/audioEngine';
import { encodeGif, type GifFrame } from '../core/gif';
import { makeZip } from '../core/zip';
import { formatBytes, formatDuration, uid } from '../core/format';
import { seek } from '../engine/playback';

type ExportFormat = 'mp4' | 'webm' | 'wav' | 'gif' | 'images';
type JobStatus = 'queued' | 'running' | 'done' | 'error' | 'cancelled';

interface ExportJob {
  id: string;
  name: string;
  format: ExportFormat;
  status: JobStatus;
  progress: number;
  message?: string;
  stats?: string;
  rangeStart: number;
  rangeEnd: number;
  settings: ExportSettings;
  project: Project;   // frozen snapshot at queue time
  timeline: Timeline;
  blob?: Blob;
  blobUrl?: string;
  createdAt: number;
}

const FORMATS: { id: ExportFormat; label: string; desc: string }[] = [
  { id: 'mp4', label: 'MP4', desc: 'H.264 + AAC · universal' },
  { id: 'webm', label: 'WebM', desc: 'VP9/AV1 + Opus · web-native, royalty-free' },
  { id: 'wav', label: 'WAV', desc: '48 kHz PCM audio of the timeline' },
  { id: 'gif', label: 'GIF', desc: 'Animated · ≤15 fps, ≤640 px wide' },
  { id: 'images', label: 'Image Seq', desc: 'PNG frame sequence in a .zip' },
];

interface Preset {
  id: string;
  label: string;
  group: string;
  apply(s: ExportSettings, projW: number, projH: number, fps: number): ExportSettings;
}
const withPreset = (base: ExportSettings, over: Partial<ExportSettings>): ExportSettings => ({ ...base, ...over });

export function DeliverWorkspace() {
  const state = useApp();
  const p = state.project;
  const luts = useProjectLuts(p);
  const defaultName = p ? p.name.replace(/[^\w.-]+/g, '_') + '_export' : 'export';
  const tl = p ? activeTimeline(p) : null;
  const duration = tl ? timelineDuration(tl) : 0;

  const [format, setFormat] = useState<ExportFormat>('mp4');
  const [settings, setSettings] = useState<ExportSettings>({
    preset: 'custom',
    container: 'mp4',
    videoCodec: 'avc',
    width: 1920,
    height: 1080,
    fps: 30,
    bitrateMode: 'vbr',
    videoBitrate: 8_000_000,
    crf: 20,
    audioCodec: 'aac',
    audioBitrate: 192_000,
    audioSampleRate: 48000,
    keyframeInterval: 2,
    range: 'entire',
    fileName: defaultName,
  });
  const [jobs, setJobs] = useState<ExportJob[]>([]);
  const [codecSupport, setCodecSupport] = useState<'checking' | 'yes' | 'no' | 'unknown'>('unknown');
  const jobsRef = useRef(jobs);
  const pumping = useRef(false);
  const jobCancel = useRef(new Set<string>());
  useEffect(() => { jobsRef.current = jobs; }, [jobs]);

  // fileName follows the project name until the user edits it manually
  const [nameTouched, setNameTouched] = useState(false);
  useEffect(() => { if (!nameTouched && p) setSettings(s => ({ ...s, fileName: p.name.replace(/[^\w.-]+/g, '_') + '_export' })); }, [p, nameTouched]);

  const presets = useMemo<Preset[]>(() => [
    { id: 'yt-1080', label: 'YouTube 1080p', group: 'Social', apply: s => withPreset(s, { container: 'mp4', videoCodec: 'avc', width: 1920, height: 1080, fps: 30, bitrateMode: 'vbr', videoBitrate: 8_000_000, crf: 20, audioCodec: 'aac', audioBitrate: 192_000, preset: 'yt-1080' }) },
    { id: 'yt-4k', label: 'YouTube 4K', group: 'Social', apply: s => withPreset(s, { container: 'mp4', videoCodec: 'avc', width: 3840, height: 2160, fps: 30, bitrateMode: 'vbr', videoBitrate: 35_000_000, crf: 18, audioCodec: 'aac', audioBitrate: 320_000, preset: 'yt-4k' }) },
    { id: 'tiktok', label: 'TikTok / Reels', group: 'Social', apply: s => withPreset(s, { container: 'mp4', videoCodec: 'avc', width: 1080, height: 1920, fps: 30, bitrateMode: 'vbr', videoBitrate: 8_000_000, crf: 20, audioCodec: 'aac', audioBitrate: 192_000, preset: 'tiktok' }) },
    { id: 'square', label: 'Instagram Square', group: 'Social', apply: s => withPreset(s, { container: 'mp4', videoCodec: 'avc', width: 1080, height: 1080, fps: 30, bitrateMode: 'vbr', videoBitrate: 6_000_000, crf: 20, audioCodec: 'aac', audioBitrate: 192_000, preset: 'square' }) },
    { id: 'twitter', label: 'Twitter / X 720p', group: 'Social', apply: s => withPreset(s, { container: 'mp4', videoCodec: 'avc', width: 1280, height: 720, fps: 30, bitrateMode: 'vbr', videoBitrate: 5_000_000, crf: 22, audioCodec: 'aac', audioBitrate: 160_000, preset: 'twitter' }) },
    { id: 'master-4k', label: '4K Master', group: 'Archive', apply: s => withPreset(s, { container: 'mp4', videoCodec: 'avc', width: 3840, height: 2160, fps: 60, bitrateMode: 'cbr', videoBitrate: 45_000_000, audioCodec: 'aac', audioBitrate: 320_000, preset: 'master-4k' }) },
    { id: 'webm-1440', label: 'WebM VP9 1440p', group: 'Archive', apply: s => withPreset(s, { container: 'webm', videoCodec: 'vp9', width: 2560, height: 1440, fps: 30, bitrateMode: 'vbr', videoBitrate: 16_000_000, crf: 22, audioCodec: 'opus', audioBitrate: 192_000, preset: 'webm-1440' }) },
    { id: 'webm-av1', label: 'AV1 Small File', group: 'Archive', apply: s => withPreset(s, { container: 'webm', videoCodec: 'av1', width: 1920, height: 1080, fps: 30, bitrateMode: 'vbr', videoBitrate: 4_500_000, crf: 30, audioCodec: 'opus', audioBitrate: 160_000, preset: 'webm-av1' }) },
    { id: 'phone-720', label: 'Small 720p', group: 'Archive', apply: s => withPreset(s, { container: 'mp4', videoCodec: 'avc', width: 1280, height: 720, fps: 30, bitrateMode: 'vbr', videoBitrate: 2_500_000, crf: 26, audioCodec: 'aac', audioBitrate: 128_000, preset: 'phone-720' }) },
  ], []);

  // codec support probe (real WebCodecs capability check)
  useEffect(() => {
    let cancelled = false;
    setCodecSupport('checking');
    const codec = format === 'mp4' ? 'avc' : settings.videoCodec;
    const stringFor = (c: 'avc' | 'vp9' | 'av1', level: number) =>
      c === 'avc' ? (level >= 5.1 ? 'avc1.640033' : 'avc1.640028') : c === 'vp9' ? (level >= 5.1 ? 'vp09.00.51.08' : 'vp09.00.41.08') : 'av01.0.08M.08';
    const level = settings.width * settings.height >= 3840 * 2160 ? 5.1 : 4.0;
    (async () => {
      try {
        if (typeof VideoEncoder === 'undefined') { if (!cancelled) setCodecSupport('no'); return; }
        const res = await VideoEncoder.isConfigSupported({ codec: stringFor(codec as 'avc' | 'vp9' | 'av1', level), width: settings.width, height: settings.height, framerate: settings.fps, bitrate: settings.videoBitrate });
        if (!cancelled) setCodecSupport(res.supported ? 'yes' : 'no');
      } catch {
        if (!cancelled) setCodecSupport('unknown');
      }
    })();
    return () => { cancelled = true; };
  }, [format, settings.videoCodec, settings.width, settings.height, settings.fps, settings.videoBitrate]);

  const patch = (p2: Partial<ExportSettings>) => setSettings(s => ({ ...s, ...p2 }));
  const rangeStart = settings.range === 'range' ? Math.max(0, tl?.exportRangeIn ?? 0) : 0;
  const rangeEnd = settings.range === 'range' ? Math.min(duration, tl?.exportRangeOut ?? duration) : duration;
  const effectiveDuration = Math.max(0, rangeEnd - rangeStart);
  const estimate = format === 'mp4' || format === 'webm' ? estimateFileSize({ ...settings, width: settings.width, height: settings.height }, effectiveDuration) : null;

  const enqueue = () => {
    if (!p || !tl) return;
    if (effectiveDuration <= 0.05) { store.toast('Nothing to export — the timeline (or chosen range) is empty', 'error'); return; }
    if (format === 'gif' && settings.width > 640) { /* allowed but warn */ store.toast('Large GIF — consider the GIF preset resolution cap', 'info'); }
    const frozenProject = JSON.parse(JSON.stringify(p)) as Project;
    const frozenTimeline = frozenProject.timelines.find(t => t.id === tl.id) ?? frozenProject.timelines[0];
    const job: ExportJob = {
      id: uid(),
      name: settings.fileName || 'export',
      format,
      status: 'queued',
      progress: 0,
      rangeStart,
      rangeEnd,
      settings: { ...settings },
      project: frozenProject,
      timeline: frozenTimeline,
      createdAt: Date.now(),
    };
    setJobs(js => [...js, job]);
  };

  /* ── queue pump ─────────────────────────────────────────── */
  const setJob = (id: string, patchJob: Partial<ExportJob>) =>
    setJobs(js => js.map(j => (j.id === id ? { ...j, ...patchJob } : j)));

  const renderJobVideo = useCallback(async (job: ExportJob) => {
    const { settings } = job;
    const useSettings = { ...settings, range: job.settings.range };
    job.timeline.exportRangeIn = job.rangeStart;
    job.timeline.exportRangeOut = job.rangeEnd;
    const result = await exportTimeline(job.project, job.timeline, useSettings, prog => {
      if (prog.phase === 'done' || prog.phase === 'cancelled') return;
      setJob(job.id, { progress: prog.totalFrames ? prog.frame / prog.totalFrames : 0, message: prog.phase === 'preparing' ? 'Preparing…' : `Frame ${prog.frame}/${prog.totalFrames}` });
    });
    return result.blob;
  }, []);

  const renderJobWav = useCallback(async (job: ExportJob) => {
    setJob(job.id, { progress: 0.15, message: 'Rendering mix…' });
    const blob = await exportWav(job.project, job.timeline, job.rangeStart, job.rangeEnd);
    setJob(job.id, { progress: 0.8, message: 'Measuring…' });
    // measured stats: peak & RMS dBFS of the offline mix
    const mix = await renderMixdown(job.project, job.timeline, job.rangeStart, job.rangeEnd);
    let peak = 0, sum = 0;
    for (let ch = 0; ch < mix.numberOfChannels; ch++) {
      const d = mix.getChannelData(ch);
      for (let i = 0; i < d.length; i += 16) peak = Math.max(peak, Math.abs(d[i]));
      for (let i = 0; i < d.length; i += 16) sum += d[i] * d[i];
    }
    const n = Math.max(1, Math.ceil(mix.length / 16) * mix.numberOfChannels);
    const rms = Math.sqrt(sum / n);
    setJob(job.id, { stats: `Peak ${peak > 0 ? (20 * Math.log10(peak)).toFixed(1) : '-∞'} dBFS · RMS ${rms > 0 ? (20 * Math.log10(rms)).toFixed(1) : '-∞'} dBFS · ${mix.numberOfChannels}ch · 48 kHz` });
    return blob;
  }, []);

  const renderJobFrames = useCallback(async (job: ExportJob) => {
    const proj = job.project, timeline = job.timeline;
    const isGif = job.format === 'gif';
    const fps = isGif ? Math.min(15, proj.settings.fps) : proj.settings.fps;
    const aspect = proj.settings.height / proj.settings.width;
    const outW = isGif ? Math.min(640, job.settings.width) : job.settings.width;
    const outH = Math.max(2, Math.round(outW * aspect));
    const totalFrames = Math.max(1, Math.ceil((job.rangeEnd - job.rangeStart) * fps));
    if (!isGif && totalFrames > 1200 && !window.confirm(`This export is ${totalFrames} frames — the .zip could be big. Continue?`)) {
      throw new Error('Image sequence cancelled by user');
    }
    const canvas = document.createElement('canvas');
    canvas.width = outW; canvas.height = outH;
    const ctx = canvas.getContext('2d', { willReadFrequently: true, alpha: false })!;
    const fusionGraphs = new Map(proj.fusionGraphs.map(g => [g.id, g]));
    const provider = new ExportFrameProvider(proj); // source-accurate decode, same as MP4/WebM
    const gifFrames: GifFrame[] = [];
    const pngEntries: { name: string; data: Uint8Array }[] = [];
    try {
    for (let f = 0; f < totalFrames; f++) {
      if (jobCancel.current.has(job.id)) throw new Error('Export cancelled');
      const t = job.rangeStart + f / fps;
      await renderScene(canvas, proj, timeline, {
        width: outW, height: outH, time: t,
        frameRate: fps, frameIndex: f,
        lutProvider: id => luts.get(id),
        fusionGraphs,
      }, provider);
      if (isGif) {
        const img = ctx.getImageData(0, 0, outW, outH);
        gifFrames.push({ pixels: img.data, width: outW, height: outH, delayCs: Math.max(1, Math.round(100 / fps)) });
      } else {
        const blob = await new Promise<Blob | null>(res => canvas.toBlob(res, 'image/png'));
        if (blob) pngEntries.push({ name: `frame_${String(f + 1).padStart(5, '0')}.png`, data: new Uint8Array(await blob.arrayBuffer()) });
      }
      setJob(job.id, { progress: (f + 1) / totalFrames, message: `Frame ${f + 1}/${totalFrames}` });
    }
    } finally {
      await provider.dispose();
    }
    if (isGif) {
      setJob(job.id, { progress: 0.98, message: 'Encoding GIF…' });
      const gifBytes = encodeGif(gifFrames, outW, outH, true);
      const gifCopy = new Uint8Array(new ArrayBuffer(gifBytes.length));
      gifCopy.set(gifBytes);
      return new Blob([gifCopy], { type: 'image/gif' });
    }
    setJob(job.id, { progress: 0.98, message: 'Compressing .zip…' });
    return makeZip(pngEntries);
  }, [luts]);

  const pump = useCallback(async () => {
    if (pumping.current) return;
    pumping.current = true;
    for (;;) {
      const next = jobsRef.current.find(j => j.status === 'queued');
      if (!next) break;
      setJob(next.id, { status: 'running', progress: 0, message: 'Starting…' });
      try {
        let blob: Blob;
        if (next.format === 'wav') blob = await renderJobWav(next);
        else if (next.format === 'mp4' || next.format === 'webm') blob = await renderJobVideo(next);
        else blob = await renderJobFrames(next);
        const url = URL.createObjectURL(blob);
        setJob(next.id, { status: 'done', progress: 1, blob, blobUrl: url, message: 'Done — click Download' });
        // auto-download
        const a = document.createElement('a');
        a.href = url;
        const ext = next.format === 'images' ? 'zip' : next.format === 'webm' ? 'webm' : next.format === 'mp4' ? 'mp4' : next.format === 'wav' ? 'wav' : 'gif';
        a.download = `${next.name}.${ext}`;
        a.click();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const cancelled = msg.toLowerCase().includes('cancel');
        setJob(next.id, { status: cancelled ? 'cancelled' : 'error', message: msg });
      }
    }
    pumping.current = false;
  }, [renderJobVideo, renderJobWav, renderJobFrames]);

  useEffect(() => { void pump(); }, [jobs, pump]);

  useEffect(() => () => { for (const j of jobsRef.current) if (j.blobUrl) URL.revokeObjectURL(j.blobUrl); }, []);

  const cancelJob = (job: ExportJob) => {
    if (job.status !== 'running' && job.status !== 'queued') return;
    jobCancel.current.add(job.id);
    cancelExport(); // video queue checks this flag
  };
  const clearFinished = () => setJobs(js => { for (const j of js) if (j.status !== 'queued' && j.status !== 'running' && j.blobUrl) URL.revokeObjectURL(j.blobUrl); return js.filter(j => j.status === 'queued' || j.status === 'running'); });

  if (!p || !tl) return null;
  const isVideo = format === 'mp4' || format === 'webm';

  return (
    <div className="deliver-root">
      {/* ── settings column ── */}
      <div className="deliver-settings">
        <div className="panel-header"><span>Export — {p.name}</span></div>
        <div className="deliver-scroll">
          {/* presets */}
          <div className="ctx-label" style={{ padding: '8px 12px 4px' }}>Presets</div>
          <div className="preset-grid">
            {presets.map(pr => (
              <button
                key={pr.id}
                className={`preset-btn${settings.preset === pr.id ? ' active' : ''}`}
                title={pr.group}
                onClick={() => setSettings(s => pr.apply({ ...s, fileName: s.fileName }, p.settings.width, p.settings.height, p.settings.fps))}
              >
                {pr.label}
              </button>
            ))}
          </div>

          {/* format */}
          <div className="ctx-label" style={{ padding: '10px 12px 4px' }}>Format</div>
          <div className="format-grid">
            {FORMATS.map(f => (
              <button key={f.id} className={`format-btn${format === f.id ? ' active' : ''}`} onClick={() => {
                setFormat(f.id);
                if (f.id === 'webm') patch({ container: 'webm', videoCodec: 'vp9', audioCodec: 'opus' });
                else if (f.id === 'mp4') patch({ container: 'mp4', videoCodec: 'avc', audioCodec: 'aac' });
              }}>
                <strong>{f.label}</strong><span>{f.desc}</span>
              </button>
            ))}
          </div>

          {isVideo && (
            <>
              <div className="ctx-label" style={{ padding: '10px 12px 4px' }}>Video</div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, padding: '0 12px' }}>
                <label className="field">Width<input className="input" type="number" min={16} max={7680} step={2} value={settings.width} onChange={e => patch({ width: Math.max(16, Math.min(7680, Number(e.target.value) || 1920)) })} /></label>
                <label className="field">Height<input className="input" type="number" min={16} max={4320} step={2} value={settings.height} onChange={e => patch({ height: Math.max(16, Math.min(4320, Number(e.target.value) || 1080)) })} /></label>
                <label className="field">Frame rate
                  <select className="input" value={settings.fps} onChange={e => patch({ fps: Number(e.target.value) })}>
                    {[23.976, 24, 25, 29.97, 30, 50, 59.94, 60].map(f => <option key={f} value={f}>{f} fps</option>)}
                  </select>
                </label>
                <label className="field">Codec
                  {format === 'mp4' ? (
                    <select className="input" value={settings.videoCodec} onChange={e => patch({ videoCodec: e.target.value as ExportSettings['videoCodec'] })}>
                      <option value="avc">H.264 (AVC)</option>
                    </select>
                  ) : (
                    <select className="input" value={settings.videoCodec} onChange={e => patch({ videoCodec: e.target.value as ExportSettings['videoCodec'] })}>
                      <option value="vp9">VP9</option>
                      <option value="av1">AV1</option>
                    </select>
                  )}
                </label>
                <label className="field">Bitrate mode
                  <select className="input" value={settings.bitrateMode} onChange={e => patch({ bitrateMode: e.target.value as 'cbr' | 'vbr' })}>
                    <option value="vbr">VBR (target quality)</option>
                    <option value="cbr">CBR (constant bitrate)</option>
                  </select>
                </label>
                <label className="field">{settings.bitrateMode === 'cbr' ? 'Bitrate (Mbps)' : 'Target bitrate (Mbps) + CRF'}
                  <div style={{ display: 'flex', gap: 4 }}>
                    <input className="input" type="number" min={0.2} max={120} step={0.5} value={Number((settings.videoBitrate / 1_000_000).toFixed(1))} onChange={e => patch({ videoBitrate: Math.round(Math.max(0.2, Number(e.target.value) || 8) * 1_000_000) })} />
                    {settings.bitrateMode === 'vbr' && <input className="input" style={{ width: 64 }} type="number" min={0} max={51} step={1} title="Quantizer (CRF-style). Lower = higher quality." value={settings.crf} onChange={e => patch({ crf: Math.max(0, Math.min(51, Number(e.target.value) || 0)) })} />}
                  </div>
                </label>
                <label className="field">Keyframe interval (s)<input className="input" type="number" min={0.5} max={10} step={0.5} value={settings.keyframeInterval} onChange={e => patch({ keyframeInterval: Math.max(0.5, Number(e.target.value) || 2) })} /></label>
                <label className="field">Audio codec
                  {format === 'mp4' ? (
                    <select className="input" value={settings.audioCodec} disabled><option value="aac">AAC</option></select>
                  ) : (
                    <select className="input" value={settings.audioCodec} onChange={e => patch({ audioCodec: e.target.value as 'aac' | 'opus' })}><option value="opus">Opus</option><option value="aac">AAC</option></select>
                  )}
                </label>
                <label className="field">Audio bitrate (kbps)<input className="input" type="number" min={32} max={512} step={32} value={Math.round(settings.audioBitrate / 1000)} onChange={e => patch({ audioBitrate: Math.max(32, Number(e.target.value) || 192) * 1000 })} /></label>
              </div>
              {/* capability check */}
              <div className={`capability-line ${codecSupport}`}>
                {codecSupport === 'checking' && 'Checking WebCodecs support…'}
                {codecSupport === 'yes' && `✓ ${settings.videoCodec.toUpperCase()} encode is supported by this browser/hardware`}
                {codecSupport === 'no' && `⚠ ${settings.videoCodec.toUpperCase()} encode NOT supported at this size — export may fail or fall back`}
                {codecSupport === 'unknown' && 'WebCodecs support unknown in this browser'}
              </div>
            </>
          )}

          {format === 'gif' && (
            <div style={{ padding: '0 12px', fontSize: 10.5, color: 'var(--text-2)', lineHeight: 1.6 }}>
              GIF export renders at ≤15 fps and ≤640 px wide. For long timelines this is slow — it’s a preview/sharing format, not a mastering format.
            </div>
          )}
          {format === 'images' && (
            <div style={{ padding: '0 12px', fontSize: 10.5, color: 'var(--text-2)', lineHeight: 1.6 }}>
              Every frame is rendered losslessly as PNG and packed into one .zip (sequence: frame_00001.png…). Use it for compositing round-trips.
            </div>
          )}

          {/* range + filename */}
          <div className="ctx-label" style={{ padding: '10px 12px 4px' }}>Range &amp; File</div>
          <div style={{ display: 'flex', gap: 8, padding: '0 12px', alignItems: 'center', flexWrap: 'wrap' }}>
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 11, cursor: 'pointer' }}>
              <input type="radio" name="range" checked={settings.range === 'entire'} onChange={() => patch({ range: 'entire' })} /> Entire timeline ({formatDuration(duration)})
            </label>
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 11, cursor: 'pointer' }}>
              <input type="radio" name="range" checked={settings.range === 'range'} onChange={() => patch({ range: 'range' })} /> In/Out range ({formatDuration(Math.max(0, (tl.exportRangeOut ?? 0) - (tl.exportRangeIn ?? 0)))})
            </label>
            <button className="btn btn-sm" onClick={() => { store.update('Set in at playhead', proj => { activeTimeline(proj).exportRangeIn = store.time.current; activeTimeline(proj).exportRangeOut = activeTimeline(proj).exportRangeOut ?? duration; }); }} title="Set In at playhead (I)">Set In ⟦</button>
            <button className="btn btn-sm" onClick={() => { store.update('Set out at playhead', proj => { activeTimeline(proj).exportRangeOut = store.time.current; activeTimeline(proj).exportRangeIn = activeTimeline(proj).exportRangeIn ?? 0; }); }} title="Set Out at playhead (O)">Set Out ⟧</button>
            <button className="btn btn-sm" onClick={() => seek(tl.exportRangeIn ?? 0)}>→ In</button>
          </div>
          <div style={{ padding: '8px 12px 0' }}>
            <label className="field">File name (no extension)
              <input className="input" value={settings.fileName} onChange={e => { setNameTouched(true); patch({ fileName: e.target.value }); }} />
            </label>
            {estimate !== null && <div style={{ fontSize: 10.5, color: 'var(--text-2)', marginTop: 6 }}>Estimated size: ≈ {formatBytes(estimate)} · {Math.ceil(effectiveDuration * settings.fps)} frames · {effectiveDuration.toFixed(1)}s</div>}
          </div>

          <button className="btn btn-accent deliver-export-btn" onClick={enqueue}>
            {format === 'wav' ? 'Add Audio Export to Queue' : format === 'gif' ? 'Add GIF to Queue' : format === 'images' ? 'Add Image Sequence to Queue' : 'Add to Render Queue'}
          </button>
        </div>
      </div>

      {/* ── queue column ── */}
      <div className="deliver-queue">
        <div className="panel-header" style={{ justifyContent: 'space-between' }}>
          <span>Render Queue · {jobs.length}</span>
          <button className="btn btn-sm" onClick={clearFinished} disabled={!jobs.some(j => j.status === 'done' || j.status === 'error' || j.status === 'cancelled')}>Clear finished</button>
        </div>
        <div className="deliver-queue-list">
          {jobs.length === 0 && (
            <div className="empty-state" style={{ padding: 40 }}>
              Queue is empty.<br />
              <span style={{ fontSize: 11 }}>Exports render the real timeline frame-by-frame — effects, transitions, text, masks, fusion graphs and the audio mix — not a screen capture.</span>
            </div>
          )}
          {jobs.map(job => (
            <div key={job.id} className="queue-item">
              <div className="queue-item-top">
                <span className="queue-item-name" title={job.name}>{job.name}</span>
                <span className={`queue-status ${job.status}`}>{job.status.toUpperCase()}</span>
              </div>
              <div className="queue-item-meta">
                {job.format.toUpperCase()} · {job.rangeEnd - job.rangeStart > 0 ? formatDuration(job.rangeEnd - job.rangeStart) : ''}
                {job.format !== 'wav' && ` · ${job.settings.width}×${job.settings.height} · ${job.settings.fps}fps`}
                {job.stats ? ` · ${job.stats}` : ''}
              </div>
              <div className="progress-track" style={{ marginTop: 4 }}>
                <div className="progress-fill" style={{ width: `${Math.round(job.progress * 100)}%` }} />
              </div>
              <div className="queue-item-bottom">
                <span style={{ fontSize: 9.5, color: 'var(--text-2)' }}>{job.message ?? ''}</span>
                <span style={{ display: 'flex', gap: 4 }}>
                  {(job.status === 'running' || job.status === 'queued') && <button className="btn btn-sm btn-danger" onClick={() => cancelJob(job)}>Cancel</button>}
                  {job.status === 'done' && job.blobUrl && <a className="btn btn-sm btn-accent" href={job.blobUrl} download={`${job.name}.${job.format === 'images' ? 'zip' : job.format === 'webm' ? 'webm' : job.format === 'mp4' ? 'mp4' : job.format === 'wav' ? 'wav' : 'gif'}`}>Download</a>}
                  {(job.status === 'error' || job.status === 'cancelled') && <button className="btn btn-sm" onClick={() => setJobs(js => js.filter(j => j.id !== job.id))}>Dismiss</button>}
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}


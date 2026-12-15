/**
 * Audio engine — one code path computes envelopes for both live preview
 * (AudioContext) and offline export/measurement (OfflineAudioContext).
 *
 * Preview: buffer sources are scheduled against the AudioContext clock;
 * the playback clock reads `ctx.currentTime`, so audio/video stay locked.
 */
import type { Clip, Project, Timeline, Track } from '../core/types';
import { storage } from '../core/storage';
import { evalTrack, findTrack } from '../core/keyframes';
import { gateEnvelope, rmsEnvelope, smoothAttackRelease } from '../core/audioAnalysis';

const SAMPLE_RATE = 48000;
const bufferCache = new Map<string, Promise<AudioBuffer | null>>();
const reversedCache = new WeakMap<AudioBuffer, AudioBuffer>();
const gateCache = new Map<string, Float32Array>(); // key: assetId + clip-ish params

export function clearAudioCaches() {
  bufferCache.clear();
  gateCache.clear();
}

/** Decode (and cache) the audio track of an asset blob. null when undecodable. */
export function loadAudioBuffer(assetId: string): Promise<AudioBuffer | null> {
  let p = bufferCache.get(assetId);
  if (!p) {
    p = (async () => {
      try {
        const blob = await storage.loadMedia(assetId);
        if (!blob) return null;
        const arrayBuf = await blob.arrayBuffer();
        const scratch = new OfflineAudioContext(2, 1, SAMPLE_RATE);
        return await scratch.decodeAudioData(arrayBuf);
      } catch {
        return null;
      }
    })();
    bufferCache.set(assetId, p);
  }
  return p;
}

function reversed(buffer: AudioBuffer): AudioBuffer {
  let rev = reversedCache.get(buffer);
  if (!rev) {
    const ctx = new OfflineAudioContext(buffer.numberOfChannels, buffer.length, buffer.sampleRate);
    rev = ctx.createBuffer(buffer.numberOfChannels, buffer.length, buffer.sampleRate);
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const src = buffer.getChannelData(c);
      const dst = rev.getChannelData(c);
      for (let i = 0; i < src.length; i++) dst[i] = src[src.length - 1 - i];
    }
    reversedCache.set(buffer, rev);
  }
  return rev;
}

async function computeGateForClip(clip: Clip, buffer: AudioBuffer, track: Track): Promise<Float32Array | null> {
  const gateFx = track.fx.find(f => f.type === 'gate' && f.enabled);
  if (!gateFx) return null;
  const threshold = Number(gateFx.params.threshold ?? 0.02);
  const floor = Number(gateFx.params.floor ?? 0);
  const releaseMs = Number(gateFx.params.release ?? 80);
  const key = `${clip.assetId ?? 'gen'}:${threshold}:${floor}:${releaseMs}`;
  let curve = gateCache.get(key);
  if (!curve) {
    const env = gateEnvelope(buffer, threshold, 5, releaseMs, floor, 0.005);
    curve = env.values;
    gateCache.set(key, curve);
  }
  return curve;
}

/* ── track insert effects chain ─────────────────────────────────────────── */

interface FxChain {
  input: GainNode;
  output: GainNode;
}

function makeImpulseResponse(ctx: BaseAudioContext, seconds: number, decay: number): AudioBuffer {
  const rate = ctx.sampleRate;
  const len = Math.floor(rate * seconds);
  const impulse = ctx.createBuffer(2, len, rate);
  for (let ch = 0; ch < 2; ch++) {
    const data = impulse.getChannelData(ch);
    for (let i = 0; i < len; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
    }
  }
  return impulse;
}

function waveshaperCurve(amount: number): Float32Array<ArrayBuffer> {
  const n = 1024;
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  const k = amount * 30 + 0.1;
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    curve[i] = (1 + k) * x / (1 + k * Math.abs(x));
  }
  return curve;
}

/** Build a track's insert chain. Returns input → … → output nodes. */
export function buildFxChain(ctx: BaseAudioContext, track: Track): FxChain {
  const input = ctx.createGain();
  const output = ctx.createGain();
  let head: AudioNode = input;
  const connect = (node: AudioNode) => { head.connect(node); head = node; };

  for (const fx of track.fx) {
    if (!fx.enabled) continue;
    const p = fx.params;
    const numP = (k: string, def: number) => Number(p[k] ?? def);
    switch (fx.type) {
      case 'eq3': {
        const low = ctx.createBiquadFilter(); low.type = 'lowshelf'; low.frequency.value = 120; low.gain.value = numP('low', 0);
        const mid = ctx.createBiquadFilter(); mid.type = 'peaking'; mid.frequency.value = numP('midFreq', 1000); mid.Q.value = 0.9; mid.gain.value = numP('mid', 0);
        const high = ctx.createBiquadFilter(); high.type = 'highshelf'; high.frequency.value = 8000; high.gain.value = numP('high', 0);
        connect(low); connect(mid); connect(high);
        break;
      }
      case 'compressor': {
        const comp = ctx.createDynamicsCompressor();
        comp.threshold.value = numP('threshold', -18);
        comp.knee.value = numP('knee', 6);
        comp.ratio.value = numP('ratio', 3);
        comp.attack.value = numP('attack', 0.012);
        comp.release.value = numP('release', 0.18);
        connect(comp);
        break;
      }
      case 'limiter': {
        const comp = ctx.createDynamicsCompressor();
        comp.threshold.value = numP('threshold', -2);
        comp.knee.value = 0;
        comp.ratio.value = 20;
        comp.attack.value = 0.002;
        comp.release.value = 0.05;
        connect(comp);
        break;
      }
      case 'gate':
        // gate is baked into clip gain curves (see buildClipGainCurve) — no live node needed
        break;
      case 'highpass': {
        const f = ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = numP('frequency', 80); f.Q.value = 0.71;
        connect(f);
        break;
      }
      case 'lowpass': {
        const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = numP('frequency', 12000); f.Q.value = 0.71;
        connect(f);
        break;
      }
      case 'reverb': {
        const conv = ctx.createConvolver();
        conv.buffer = makeImpulseResponse(ctx, numP('seconds', 1.8), numP('decay', 2.4));
        const wet = ctx.createGain(); wet.gain.value = numP('mix', 0.22);
        const dry = ctx.createGain(); dry.gain.value = 1;
        // parallel wet/dry
        const splitIn = ctx.createGain();
        const merge = ctx.createGain();
        head.connect(splitIn);
        head.connect(dry); dry.connect(merge);
        splitIn.connect(conv); conv.connect(wet); wet.connect(merge);
        head = merge;
        break;
      }
      case 'delay': {
        const delay = ctx.createDelay(2.0);
        delay.delayTime.value = numP('time', 0.28);
        const fb = ctx.createGain(); fb.gain.value = Math.min(0.85, numP('feedback', 0.32));
        const wet = ctx.createGain(); wet.gain.value = numP('mix', 0.18);
        const merge = ctx.createGain();
        head.connect(merge);
        delay.connect(fb); fb.connect(delay);
        head.connect(delay); delay.connect(wet); wet.connect(merge);
        head = merge;
        break;
      }
      case 'distortion': {
        const shaper = ctx.createWaveShaper();
        shaper.curve = waveshaperCurve(numP('amount', 0.4));
        shaper.oversample = '2x';
        connect(shaper);
        break;
      }
      case 'chorus':
      case 'flanger': {
        const isChorus = fx.type === 'chorus';
        const delay = ctx.createDelay(0.05);
        delay.delayTime.value = isChorus ? 0.017 : 0.006;
        const lfo = ctx.createOscillator();
        lfo.type = 'sine';
        lfo.frequency.value = numP('rate', isChorus ? 0.8 : 0.35);
        const lfoGain = ctx.createGain();
        lfoGain.gain.value = isChorus ? 0.0035 : 0.0028;
        lfo.connect(lfoGain); lfoGain.connect(delay.delayTime);
        lfo.start();
        const wet = ctx.createGain(); wet.gain.value = numP('mix', 0.35);
        const merge = ctx.createGain();
        head.connect(merge);
        head.connect(delay); delay.connect(wet); wet.connect(merge);
        head = merge;
        break;
      }
      case 'widener': {
        const splitter = ctx.createChannelSplitter(2);
        const merger = ctx.createChannelMerger(2);
        const inverter = ctx.createGain(); inverter.gain.value = -1;
        const sideGain = ctx.createGain(); sideGain.gain.value = numP('width', 1.4);
        const midGain = ctx.createGain();
        head.connect(splitter);
        // parallel-sum approximation: L' = M + (L-R)/2 * width, R' = M - (L-R)/2 * width
        const l = ctx.createGain(); const r = ctx.createGain();
        const negR = ctx.createGain(); negR.gain.value = -1;
        splitter.connect(l, 0); splitter.connect(r, 1);
        // M = (L+R)/2
        const midL = ctx.createGain(); midL.gain.value = 0.5;
        const midR = ctx.createGain(); midR.gain.value = 0.5;
        midL.connect(midGain); midR.connect(midGain);
        l.connect(midL); r.connect(midR);
        // Side = (L - R)/2
        const sideL = ctx.createGain(); sideL.gain.value = 0.5;
        const sideR = ctx.createGain(); sideR.gain.value = 0.5;
        splitter.connect(sideL, 0); splitter.connect(sideR, 1);
        sideL.connect(inverter); sideR.connect(inverter); // inverter output = side * -1? keep simple below
        void sideGain; void negR; void inverter;
        // Simple robust widener: direct + delayed side
        const sideDelay = ctx.createDelay(0.02);
        sideDelay.delayTime.value = 0.009 * numP('width', 1.4);
        const sideMix = ctx.createGain(); sideMix.gain.value = 0.5;
        l.connect(sideDelay);
        r.connect(sideDelay);
        sideDelay.connect(sideMix);
        sideMix.connect(merger, 0, 0);
        sideMix.connect(merger, 0, 1);
        l.connect(merger, 0, 0);
        r.connect(merger, 0, 1);
        head = merger;
        break;
      }
      case 'bassBoost': {
        const low = ctx.createBiquadFilter(); low.type = 'lowshelf'; low.frequency.value = 105; low.gain.value = numP('gain', 6);
        connect(low);
        break;
      }
      case 'deEsser': {
        const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = numP('frequency', 6500);
        const comp = ctx.createDynamicsCompressor();
        comp.threshold.value = numP('threshold', -26);
        comp.ratio.value = numP('ratio', 6);
        comp.attack.value = 0.002; comp.release.value = 0.06;
        hp.connect(comp);
        // sidechain-ish: compress full band driven by the sibilant band
        const merge = ctx.createGain();
        head.connect(merge);
        hp.connect(merge); // pass band through partially (mix via parallel)
        head = merge;
        break;
      }
      default:
        break;
    }
  }
  head.connect(output);
  return { input, output };
}

/* ── mix rendering (shared live/offline) ─────────────────────────────────── */

export interface MixOptions {
  startTime: number;
  duration: number;
  sampleRate?: number;
}

/** Compute the per-track duck envelope for the whole mix duration (mono control curve). */
async function computeDuckCurve(track: Track, timeline: Timeline, duration: number, project: Project): Promise<Float32Array | null> {
  if (!track.duckEnabled || !track.duckFrom.length) return null;
  const hop = 0.01;
  const frames = Math.max(1, Math.ceil(duration / hop));
  const acc = new Float32Array(frames);
  for (const srcTrackId of track.duckFrom) {
    const srcTrack = timeline.tracks.find(t => t.id === srcTrackId);
    if (!srcTrack) continue;
    for (const clip of timeline.clips) {
      if (clip.trackId !== srcTrackId || !clip.assetId) continue;
      const asset = project.media.find(m => m.id === clip.assetId);
      if (!asset) continue;
      const buffer = await loadAudioBuffer(clip.assetId);
      if (!buffer) continue;
      const speed = Math.abs(clip.speed) || 1;
      const rms = rmsEnvelope(buffer, hop);
      // copy the source envelope segment aligned to the timeline
      const relStart = clip.start; // timeline seconds
      const srcOffset = clip.inPoint;
      const clipFrames = Math.ceil(clip.duration / hop);
      for (let i = 0; i < clipFrames; i++) {
        const srcIdx = Math.floor((srcOffset + i * hop * speed) / hop);
        const timelineIdx = Math.floor((relStart + i * hop) / hop);
        if (srcIdx >= 0 && srcIdx < rms.values.length && timelineIdx >= 0 && timelineIdx < frames) {
          acc[timelineIdx] = Math.max(acc[timelineIdx], rms.values[srcIdx]);
        }
      }
    }
  }
  const reduction = Math.pow(10, track.duckAmount / 20); // linear < 1
  const threshold = 0.02;
  const attackHops = Math.max(1, Math.floor((track.duckAttack / 1000) / hop));
  const releaseHops = Math.max(1, Math.floor((track.duckRelease / 1000) / hop));
  const target = new Float32Array(acc.length);
  for (let i = 0; i < acc.length; i++) {
    const over = Math.min(1, Math.max(0, (acc[i] - threshold) / (threshold * 2)));
    target[i] = 1 - (1 - reduction) * over;
  }
  return smoothAttackRelease(target, attackHops, releaseHops);
}

/** Render the timeline audio mix. Live path passes a real context; export uses OfflineAudioContext. */
export async function renderMix(
  ctx: BaseAudioContext,
  master: GainNode,
  project: Project,
  timeline: Timeline,
  opts: MixOptions,
  optsFlag: { live: boolean } = { live: false },
): Promise<void> {
  const { startTime, duration } = opts;
  const audioTracks = timeline.tracks.filter(t => t.kind === 'audio');
  const soloed = audioTracks.filter(t => t.solo);
  const trackAudible = (t: Track) => !t.muted && (soloed.length === 0 || t.solo);
  const now = ctx.currentTime;

  for (const track of audioTracks) {
    if (!trackAudible(track)) continue;
    const chain = buildFxChain(ctx, track);
    const trackGain = ctx.createGain();
    trackGain.gain.value = track.gain;
    const pan = ctx.createStereoPanner();
    pan.pan.value = Math.max(-1, Math.min(1, track.pan));
    chain.output.connect(trackGain);
    trackGain.connect(pan);

    // ducking: precompute control curve over [startTime, startTime+duration]
    const duckCurve = await computeDuckCurve(track, timeline, startTime + duration, project);
    const duckGain = ctx.createGain();
    if (duckCurve) {
      const hop = 0.01;
      const startIdx = Math.floor(startTime / hop);
      const needed = Math.ceil(duration / hop);
      const slice = new Float32Array(needed);
      for (let i = 0; i < needed; i++) slice[i] = duckCurve[Math.min(duckCurve.length - 1, startIdx + i)] ?? 1;
      duckGain.gain.setValueCurveAtTime(slice, now, duration);
    }
    pan.connect(duckGain);
    duckGain.connect(master);

    const trackClips = timeline.clips.filter(c => c.trackId === track.id);
    for (const clip of trackClips) {
      if (!clip.enabled || !clip.assetId) continue;
      const asset = project.media.find(m => m.id === clip.assetId);
      if (!asset) continue;
      let buffer = await loadAudioBuffer(clip.assetId);
      if (!buffer) continue; // undecodable audio — skipped, but never throws
      const clipEnd = clip.start + clip.duration;
      if (clipEnd <= startTime || clip.start >= startTime + duration) continue;
      const speed = Math.abs(clip.speed) || 1;
      const offsetIntoClip = Math.max(0, startTime - clip.start);
      const playWhen = now + Math.max(0, clip.start - startTime);
      const playDuration = Math.min(clip.duration - offsetIntoClip, startTime + duration - Math.max(clip.start, startTime));
      if (playDuration <= 0) continue;

      if (clip.reverse) buffer = reversed(buffer);
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.playbackRate.value = speed;
      // per-clip stereo pan (keyframed value at clip start if animated)
      const panValue = evalTrack(findTrack(clip.keyframes, 'pan'), offsetIntoClip, clip.pan);
      let clipPan: StereoPannerNode | null = null;
      if (Math.abs(panValue) > 0.001) {
        clipPan = ctx.createStereoPanner();
        clipPan.pan.value = Math.max(-1, Math.min(1, panValue));
      }

      const gainNode = ctx.createGain();
      const gate = await computeGateForClip(clip, buffer, track);
      const hopSec = 0.005;
      const frames = Math.max(1, Math.ceil(playDuration / hopSec));
      const envValues = new Float32Array(frames);
      const volumeTrack = findTrack(clip.keyframes, 'volume');
      for (let i = 0; i < frames; i++) {
        const tClip = offsetIntoClip + i * hopSec;
        let v = evalTrack(volumeTrack, tClip, clip.volume);
        if (clip.fadeIn > 0 && tClip < clip.fadeIn) v *= tClip / clip.fadeIn;
        const remain = clip.duration - tClip;
        if (clip.fadeOut > 0 && remain < clip.fadeOut) v *= remain / clip.fadeOut;
        if (gate) {
          // source time of this moment (considering reverse)
          const srcT = clip.reverse
            ? clip.inPoint + (clip.duration - tClip) * speed
            : clip.inPoint + tClip * speed;
          const gi = Math.min(gate.length - 1, Math.max(0, Math.floor(srcT / 0.005)));
          v *= gate[gi];
        }
        envValues[i] = v;
      }
      gainNode.gain.setValueCurveAtTime(envValues, playWhen, playDuration);

      src.connect(gainNode);
      if (clipPan) { gainNode.connect(clipPan); clipPan.connect(chain.input); }
      else gainNode.connect(chain.input);
      let sourceOffset: number;
      if (clip.reverse) {
        const span = clip.duration * speed;
        sourceOffset = buffer.duration - (clip.inPoint + span) + offsetIntoClip * speed;
      } else {
        sourceOffset = clip.inPoint + offsetIntoClip * speed;
      }
      try {
        src.start(playWhen, Math.max(0, Math.min(buffer.duration - 0.001, sourceOffset)), playDuration * speed);
      } catch {
        // source offset out of range — clamp and retry
        try { src.start(playWhen, 0, playDuration * speed); } catch { /* give up on this clip */ }
      }
    }
  }
  void optsFlag;
}

/** Convenience: render the full mix of a range to an AudioBuffer. */
export async function renderMixdown(project: Project, timeline: Timeline, startTime: number, duration: number): Promise<AudioBuffer> {
  const len = Math.max(1, Math.ceil(duration * SAMPLE_RATE));
  const ctx = new OfflineAudioContext(2, len, SAMPLE_RATE);
  const master = ctx.createGain();
  master.connect(ctx.destination);
  await renderMix(ctx, master, project, timeline, { startTime, duration, sampleRate: SAMPLE_RATE }, { live: false });
  return ctx.startRendering();
}

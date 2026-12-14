/**
 * Pure audio analysis DSP — no Web Audio dependency so it runs anywhere.
 * Used for silence gating, sidechain/duck envelopes, dialogue leveling and LUFS metering.
 */

export interface Envelope { values: Float32Array; hopSeconds: number; }

/** Mono RMS envelope of an AudioBuffer-like object. */
export function rmsEnvelope(buffer: { getChannelData(ch: number): Float32Array; sampleRate: number; duration: number; numberOfChannels: number }, hopSeconds = 0.01): Envelope {
  const sr = buffer.sampleRate;
  const hop = Math.max(1, Math.floor(hopSeconds * sr));
  const len = buffer.getChannelData(0).length;
  const frames = Math.max(1, Math.ceil(len / hop));
  const out = new Float32Array(frames);
  const chans: Float32Array[] = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) chans.push(buffer.getChannelData(c));
  for (let i = 0; i < frames; i++) {
    const start = i * hop;
    const end = Math.min(len, start + hop);
    let sum = 0;
    for (let j = start; j < end; j++) {
      let v = 0;
      for (const ch of chans) v += ch[j] * ch[j];
      sum += v / chans.length;
    }
    out[i] = Math.sqrt(sum / Math.max(1, end - start));
  }
  return { values: out, hopSeconds };
}

/** Smooth a control envelope with attack/release (in hop units). */
export function smoothAttackRelease(values: Float32Array, attackHops: number, releaseHops: number): Float32Array {
  const out = new Float32Array(values.length);
  let env = 0;
  for (let i = 0; i < values.length; i++) {
    const x = values[i];
    const rate = x > env ? 1 / Math.max(1, attackHops) : 1 / Math.max(1, releaseHops);
    env = env + (x - env) * Math.min(1, rate);
    out[i] = env;
  }
  return out;
}

/**
 * Downward gate: returns a gain curve (1 = pass, 0 = closed). `floor` is the
 * ratio applied below threshold. Hysteresis avoids chatter.
 */
export function gateEnvelope(buffer: { getChannelData(ch: number): Float32Array; sampleRate: number; duration: number; numberOfChannels: number },
  threshold: number, attackMs = 5, releaseMs = 80, floor = 0, hopSeconds = 0.005): Envelope {
  const rms = rmsEnvelope(buffer, hopSeconds);
  const sr = buffer.sampleRate;
  const attackHops = Math.max(1, Math.floor((attackMs / 1000) / hopSeconds));
  const releaseHops = Math.max(1, Math.floor((releaseMs / 1000) / hopSeconds));
  const openThresh = threshold;
  const closeThresh = threshold * 0.6; // hysteresis
  const gain = new Float32Array(rms.values.length);
  let open = false;
  for (let i = 0; i < gain.length; i++) {
    const v = rms.values[i];
    if (open) { if (v < closeThresh) open = false; }
    else if (v >= openThresh) open = true;
    gain[i] = open ? 1 : floor;
  }
  return { values: smoothAttackRelease(gain, attackHops, releaseHops), hopSeconds };
}

/** Sidechain duck: envelope in dB reduction (negative), from a source buffer. */
export function duckEnvelope(source: { getChannelData(ch: number): Float32Array; sampleRate: number; duration: number; numberOfChannels: number },
  reductionDb: number, attackMs = 15, releaseMs = 220, hopSeconds = 0.01, threshold = 0.02): Envelope {
  const rms = rmsEnvelope(source, hopSeconds);
  const reduction = Math.pow(10, reductionDb / 20); // linear < 1
  const attackHops = Math.max(1, Math.floor((attackMs / 1000) / hopSeconds));
  const releaseHops = Math.max(1, Math.floor((releaseMs / 1000) / hopSeconds));
  const target: Float32Array = new Float32Array(rms.values.length);
  for (let i = 0; i < target.length; i++) {
    // sigmoid-ish mapping: above threshold → full reduction
    const v = rms.values[i];
    const over = Math.min(1, Math.max(0, (v - threshold) / (threshold * 2)));
    target[i] = 1 - (1 - reduction) * over;
  }
  return { values: smoothAttackRelease(target, attackHops, releaseHops), hopSeconds };
}

/* ─────────────────────────── LUFS (EBU R128-ish) ─────────────────────────── */

/** RBJ biquad section. Coefficients normalized (a0 = 1). */
interface Biquad { b0: number; b1: number; b2: number; a1: number; a2: number; }
function highshelf(sr: number, f0: number, gainDb: number): Biquad {
  const A = Math.pow(10, gainDb / 40);
  const w0 = 2 * Math.PI * f0 / sr;
  const alpha = Math.sin(w0) / 2 * Math.SQRT2; // S = 1
  const cosW = Math.cos(w0);
  const sqrtA = Math.sqrt(A);
  const b0 = A * ((A + 1) + (A - 1) * cosW + 2 * sqrtA * alpha);
  const b1 = -2 * A * ((A - 1) + (A + 1) * cosW);
  const b2 = A * ((A + 1) + (A - 1) * cosW - 2 * sqrtA * alpha);
  const a0 = (A + 1) - (A - 1) * cosW + 2 * sqrtA * alpha;
  const a1 = 2 * ((A - 1) - (A + 1) * cosW);
  const a2 = (A + 1) - (A - 1) * cosW - 2 * sqrtA * alpha;
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}
function highpass(sr: number, f0: number, q = 0.5): Biquad {
  const w0 = 2 * Math.PI * f0 / sr;
  const alpha = Math.sin(w0) / (2 * q);
  const cosW = Math.cos(w0);
  const b0 = (1 + cosW) / 2;
  const b1 = -(1 + cosW);
  const b2 = (1 + cosW) / 2;
  const a0 = 1 + alpha;
  const a1 = -2 * cosW;
  const a2 = 1 - alpha;
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}
function applyBiquad(data: Float32Array, bq: Biquad): Float32Array {
  const out = new Float32Array(data.length);
  let z1 = 0, z2 = 0;
  for (let i = 0; i < data.length; i++) {
    const x = data[i];
    const y = bq.b0 * x + z1;
    z1 = bq.b1 * x - bq.a1 * y + z2;
    z2 = bq.b2 * x - bq.a2 * y;
    out[i] = y;
  }
  return out;
}

export interface LoudnessResult {
  integrated: number; // LUFS
  range: number;      // LU (approx. LRA)
  truePeak: number;   // dBTP (sample peak, conservative)
  momentaryMax: number;
}

/** Integrated loudness per EBU R128 block method (absolute −70 LUFS gate, then −10 LU relative gate). */
export function measureLoudness(buffer: { getChannelData(ch: number): Float32Array; sampleRate: number; numberOfChannels: number; duration: number }): LoudnessResult {
  const sr = buffer.sampleRate;
  const blockSec = 0.4;
  const hopSec = 0.1; // 75% overlap
  const blockLen = Math.floor(blockSec * sr);
  const hopLen = Math.floor(hopSec * sr);

  // K-weighting stages: pre-filter high shelf (+4 dB @ 1681.97 Hz), then high-pass (38.1 Hz)
  const pre = highshelf(sr, 1681.974450955533, 3.999843853973347);
  const hp = highpass(sr, 38.13547087602444, 0.5003270373238773);
  const channels: Float32Array[] = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    channels.push(applyBiquad(applyBiquad(buffer.getChannelData(c), pre), hp));
  }

  // block mean square summed across channels with weighting 1.0 each (R128 channel weights ≈ 1 for L/R)
  const weights = channels.map(() => 1);
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  const blockPowers: number[] = [];
  for (let start = 0; start + blockLen <= channels[0].length; start += hopLen) {
    let power = 0;
    for (let c = 0; c < channels.length; c++) {
      const d = channels[c];
      let sum = 0;
      for (let i = start; i < start + blockLen; i++) sum += d[i] * d[i];
      power += (sum / blockLen) * weights[c];
    }
    blockPowers.push(power / totalWeight);
  }
  const toLufs = (p: number) => -0.691 + 10 * Math.log10(Math.max(1e-12, p));
  const absGated = blockPowers.filter(p => toLufs(p) > -70);
  if (!absGated.length) return { integrated: -Infinity, range: 0, truePeak: peakDb(buffer), momentaryMax: -Infinity };
  const meanAbs = absGated.reduce((a, b) => a + b, 0) / absGated.length;
  const relThresh = -0.691 + 10 * Math.log10(meanAbs) - 10;
  const relGated = absGated.filter(p => toLufs(p) > relThresh);
  const meanRel = relGated.reduce((a, b) => a + b, 0) / relGated.length;
  const integrated = toLufs(meanRel);

  // LRA: 10th–95th percentile of gated momentary loudness (approx)
  const sorted = [...relGated.map(toLufs)].sort((a, b) => a - b);
  const q = (p: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(p * (sorted.length - 1))))];
  const range = q(0.95) - q(0.1);
  const momentaryMax = sorted.length ? sorted[sorted.length - 1] : -Infinity;

  return { integrated, range, truePeak: peakDb(buffer), momentaryMax };
}

function peakDb(buffer: { getChannelData(ch: number): Float32Array; numberOfChannels: number }): number {
  let peak = 0;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < d.length; i += 1) {
      const a = Math.abs(d[i]);
      if (a > peak) peak = a;
    }
  }
  return peak === 0 ? -Infinity : 20 * Math.log10(peak);
}

/** Recommend a gain (linear) to bring material to a target integrated LUFS. */
export function gainForTarget(currentLufs: number, targetLufs: number): number {
  if (!isFinite(currentLufs)) return 1;
  return Math.pow(10, (targetLufs - currentLufs) / 20);
}

/**
 * Playback clock — driven by the AudioContext so A/V stays in sync.
 * Schedules one 'play session' (all audible clips from the playhead onward)
 * as pre-computed buffer sources; pausing disconnects the session bus, which
 * silences everything scheduled so far.
 */
import { store } from '../core/store';
import { activeTimeline, timelineDuration } from '../core/types';
import { renderMix } from './audioEngine';

let audioCtx: AudioContext | null = null;
let masterGain: GainNode | null = null;
let analyser: AnalyserNode | null = null;
let sessionBus: GainNode | null = null;
let startedAt = 0;
let startedTime = 0;
let endTime = 0;
let raf = 0;

export function getAudioContext(): AudioContext {
  if (!audioCtx) {
    audioCtx = new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)({ sampleRate: 48000 });
    masterGain = audioCtx.createGain();
    masterGain.gain.value = 1.0;
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.35;
    masterGain.connect(analyser);
    analyser.connect(audioCtx.destination);
  }
  return audioCtx;
}
export function getMasterAnalyser(): AnalyserNode | null {
  getAudioContext();
  return analyser;
}

export function playbackEnd(): number {
  const p = store.state.project;
  if (!p) return 0;
  return timelineDuration(activeTimeline(p));
}

export async function play() {
  const p = store.state.project;
  if (!p || store.state.playing) return;
  const tl = activeTimeline(p);
  const end = timelineDuration(tl);
  let start = store.time.current;
  if (start >= end - 0.001) start = 0; // replay from top
  const ctx = getAudioContext();
  if (ctx.state === 'suspended') await ctx.resume();

  // fresh session bus; old bus (if any) is disconnected first
  if (sessionBus) { try { sessionBus.disconnect(); } catch { /* ignore */ } sessionBus = null; }
  sessionBus = ctx.createGain();
  sessionBus.connect(masterGain!);

  endTime = end;
  startedTime = start;
  startedAt = ctx.currentTime + 0.08;
  store.setPlaying(true);

  // schedule audio from the playhead; video elements drift-correct via the provider hint
  await renderMix(ctx, sessionBus, p, tl, { startTime: start, duration: Math.max(0.001, end - start) }, { live: true });

  const tick = () => {
    if (!store.state.playing) return;
    const now = ctx.currentTime;
    store.time.current = Math.min(endTime, startedTime + Math.max(0, now - startedAt));
    if (store.time.current >= endTime) {
      if (store.state.loopPlayback) {
        void seekAndRestart(0);
        return;
      }
      pause();
      return;
    }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
}

export function pause() {
  cancelAnimationFrame(raf);
  if (sessionBus) { try { sessionBus.disconnect(); } catch { /* ignore */ } sessionBus = null; }
  store.setPlaying(false);
}

export function togglePlayback() {
  if (store.state.playing) pause();
  else void play();
}

export function seek(t: number) {
  const p = store.state.project;
  if (!p) return;
  const end = playbackEnd();
  const clamped = Math.max(0, Math.min(end, t));
  if (store.state.playing) {
    void seekAndRestart(clamped);
    return;
  }
  store.time.current = clamped;
  // nudge React subscribers so the preview re-renders the paused frame
  store.bumpPreviewTick();
}

async function seekAndRestart(t: number) {
  pause();
  store.time.current = t;
  await play();
}

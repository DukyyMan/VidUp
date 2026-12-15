/**
 * VidUp — unified project data model.
 *
 * Every workspace (Media, Edit, Color, Fusion, Audio, Motion, Effects,
 * Deliver, Project, Graphics, Review) operates on ONE Project structure.
 * Media blobs are NOT stored in the project; they live in IndexedDB and
 * are referenced by asset id, so project snapshots stay small and undo is cheap.
 */

export type ID = string;

export type MediaKind = 'video' | 'audio' | 'image';
export type TrackKind = 'video' | 'audio';
export type ClipKind = 'video' | 'audio' | 'image' | 'text' | 'adjustment' | 'solid';

export type ClipBlendMode =
  | 'normal' | 'multiply' | 'screen' | 'overlay' | 'darken' | 'lighten'
  | 'color-dodge' | 'color-burn' | 'hard-light' | 'soft-light'
  | 'difference' | 'exclusion' | 'hue' | 'saturation' | 'color' | 'luminosity';

/** One keyframe on a property track. Time is seconds relative to clip start. */
export interface Keyframe {
  id: ID;
  time: number;
  value: number;
  easing: EasingType;
}
export type EasingType = 'linear' | 'easeIn' | 'easeOut' | 'easeInOut' | 'hold';

export interface KeyframeTrack {
  id: ID;
  property: string; // e.g. 'transform.x', 'effects.<effectId>.<param>', 'volume'
  keyframes: Keyframe[];
}

export interface Transform {
  x: number;      // pixels from frame center
  y: number;
  scaleX: number; // 1 = 100%
  scaleY: number;
  rotation: number; // degrees
  anchorX: number;  // 0..1 relative to layer box
  anchorY: number;
}
export const DEFAULT_TRANSFORM: Transform = { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, anchorX: 0.5, anchorY: 0.5 };

export interface TextProps {
  text: string;
  fontFamily: string;
  fontSize: number;
  fontWeight: number;
  color: string;
  strokeColor: string;
  strokeWidth: number;
  shadow: boolean;
  shadowBlur: number;
  align: 'left' | 'center' | 'right';
  letterSpacing: number;
  lineHeight: number;
  backgroundColor: string;
  backgroundEnabled: boolean;
}
export const DEFAULT_TEXT: TextProps = {
  text: 'TITLE', fontFamily: 'Inter, Helvetica, Arial, sans-serif', fontSize: 96, fontWeight: 700,
  color: '#ffffff', strokeColor: '#000000', strokeWidth: 0, shadow: true, shadowBlur: 18,
  align: 'center', letterSpacing: 0, lineHeight: 1.15, backgroundColor: '#000000', backgroundEnabled: false,
};

export interface EffectInstance {
  id: ID;
  type: string;               // matches EFFECT_DEFS entry
  enabled: boolean;
  params: Record<string, number | string | boolean>;
}

export type MaskKind = 'rect' | 'ellipse' | 'polygon';
export interface MaskInstance {
  id: ID;
  kind: MaskKind;
  enabled: boolean;
  /** normalized 0..1 coordinates relative to the frame; polygon points are [x,y] pairs */
  points: number[][]; // rect/ellipse use points[0]=top-left, points[1]=bottom-right; polygon = 3+ points
  feather: number;    // px
  invert: boolean;
  opacity: number;    // 0..1 mask strength
}

export interface ClipTransition {
  type: string;     // matches TRANSITION_DEFS entry
  duration: number; // seconds
  params: Record<string, number>;
}

export interface Clip {
  id: ID;
  kind: ClipKind;
  /** Track that owns this clip. */
  trackId: ID;
  name: string;
  assetId: ID | null;       // null for text/adjustment/solid clips
  start: number;            // timeline position, seconds
  duration: number;         // seconds on the timeline
  inPoint: number;          // source offset, seconds (ignored for text/adjustment/solid)
  speed: number;            // 1 = normal, negative = reverse, 0.25 = quarter speed
  reverse: boolean;
  volume: number;           // 0..2 (1 = 100%)
  pan: number;              // -1..1
  fadeIn: number;           // seconds
  fadeOut: number;          // seconds
  opacity: number;          // 0..1
  blendMode: ClipBlendMode;
  transform: Transform;
  effects: EffectInstance[];
  masks: MaskInstance[];
  keyframes: KeyframeTrack[];
  text?: TextProps;
  solidColor?: string;
  transitionIn?: ClipTransition;
  enabled: boolean;         // clip enabled/disabled (eye toggle)
  linkedClipId?: ID | null; // linked AV pair
  fusionGraphId?: ID | null;
}

export interface TrackFxInstance {
  id: ID;
  type: string;   // 'eq3' | 'compressor' | 'gate' | 'reverb' | 'delay' | 'distortion' | 'highpass' | 'lowpass' | 'widener' | 'bassBoost' | 'limiter' | 'deEsser' | 'chorus' | 'flanger'
  enabled: boolean;
  params: Record<string, number | string | boolean>;
}

export interface Track {
  id: ID;
  kind: TrackKind;
  name: string;
  locked: boolean;
  hidden: boolean;   // video: not rendered
  muted: boolean;    // audio: silent
  solo: boolean;
  colorLabel: string;
  height: number;    // px in timeline
  opacity: number;   // 0..1 — compositing opacity of everything on the track
  blendMode: ClipBlendMode;
  gain: number;      // linear channel gain, 1 = unity
  pan: number;       // -1..1
  fx: TrackFxInstance[];
  duckEnabled: boolean;
  duckFrom: ID[];    // source track ids to listen to
  duckAmount: number; // reduction in dB (e.g. -9)
  duckAttack: number;  // ms
  duckRelease: number; // ms
}

export interface Marker {
  id: ID;
  time: number;
  name: string;
  color: string;
}

export interface ReviewComment {
  id: ID;
  time: number;
  author: string;
  text: string;
  createdAt: number;
  resolved: boolean;
}

export interface Timeline {
  id: ID;
  name: string;
  tracks: Track[];
  clips: Clip[];
  markers: Marker[];
  comments: ReviewComment[];
  exportRangeIn: number | null;
  exportRangeOut: number | null;
}

export interface Bin {
  id: ID;
  name: string;
  parentId: ID | null;
}

/** A media asset. Blob lives in IndexedDB keyed by id. */
export interface MediaAsset {
  id: ID;
  kind: MediaKind;
  name: string;
  mimeType: string;
  duration: number;       // seconds (0 for images)
  width: number;
  height: number;
  fps: number;            // detected or 0 if unknown
  sampleRate: number;     // audio sample rate, 0 if n/a
  channels: number;       // audio channels, 0 if n/a
  size: number;           // bytes
  addedAt: number;
  binId: ID | null;
  favorite: boolean;
  colorLabel: string;
  tags: string[];
  proxyAssetId: ID | null;
  hash: string | null;    // content hash for duplicate detection
  missing?: boolean;      // set at load-time if blob is absent from storage
}

export interface FusionNode {
  id: ID;
  type: string; // matches FUSION_NODE_DEFS
  name: string;
  x: number;
  y: number;
  params: Record<string, number | string | boolean>;
  bypassed: boolean;
}

export interface FusionEdge {
  id: ID;
  fromNode: ID;
  fromPort: string;
  toNode: ID;
  toPort: string;
}

export interface FusionGraph {
  id: ID;
  name: string;
  nodes: FusionNode[];
  edges: FusionEdge[];
}

export interface NamedVersion {
  id: ID;
  name: string;
  createdAt: number;
  /** Deep-cloned project snapshot (without media blobs). */
  snapshot: ProjectSnapshot;
}

/** Project without recursive namedVersions payloads (versions hold snapshots). */
export type ProjectSnapshot = Omit<Project, 'namedVersions'>;

export interface ProjectSettings {
  width: number;
  height: number;
  fps: number;
  sampleRate: number;
  background: string;
  autosaveMinutes: number;   // 0 = disabled
  frameRateMode: 'constant' | 'variable';
}

export interface Project {
  id: ID;
  name: string;
  createdAt: number;
  modifiedAt: number;
  settings: ProjectSettings;
  media: MediaAsset[];
  bins: Bin[];
  timelines: Timeline[];
  activeTimelineId: ID;
  namedVersions: NamedVersion[];
  fusionGraphs: FusionGraph[];
}

export interface ExportSettings {
  preset: string;
  container: 'mp4' | 'webm';
  videoCodec: 'avc' | 'vp9' | 'av1';
  width: number;
  height: number;
  fps: number;
  bitrateMode: 'cbr' | 'vbr';
  videoBitrate: number;      // bits per second
  crf: number;               // quality for vbr-ish targets
  audioCodec: 'aac' | 'opus';
  audioBitrate: number;
  audioSampleRate: number;
  keyframeInterval: number;  // seconds
  range: 'entire' | 'range';
  fileName: string;
}

/* ---------- helpers ---------- */

export function timelineDuration(tl: Timeline): number {
  let end = 0;
  for (const c of tl.clips) end = Math.max(end, c.start + c.duration);
  if (tl.markers.length) for (const m of tl.markers) end = Math.max(end, m.time);
  return end;
}

export function projectSnapshot(p: Project): ProjectSnapshot {
  const clone = JSON.parse(JSON.stringify(p)) as Project;
  const { namedVersions: _drop, ...snap } = clone;
  void _drop;
  return snap;
}

export function newTimeline(name: string): Timeline {
  const vid = () => crypto.randomUUID();
  const tracks: Track[] = [];
  for (let i = 2; i >= 1; i--) {
    tracks.push({ id: vid(), kind: 'video', name: `V${i}`, locked: false, hidden: false, muted: false, solo: false, colorLabel: '', height: 64, opacity: 1, blendMode: 'normal', gain: 1, pan: 0, fx: [], duckEnabled: false, duckFrom: [], duckAmount: -9, duckAttack: 15, duckRelease: 220 });
  }
  for (let i = 1; i <= 2; i++) {
    tracks.push({ id: vid(), kind: 'audio', name: `A${i}`, locked: false, hidden: false, muted: false, solo: false, colorLabel: '', height: 48, opacity: 1, blendMode: 'normal', gain: 1, pan: 0, fx: [], duckEnabled: false, duckFrom: [], duckAmount: -9, duckAttack: 15, duckRelease: 220 });
  }
  return { id: vid(), name, tracks, clips: [], markers: [], comments: [], exportRangeIn: null, exportRangeOut: null };
}

export function newProject(name: string, width = 1920, height = 1080, fps = 30): Project {
  const tl = newTimeline('Timeline 1');
  return {
    id: crypto.randomUUID(),
    name,
    createdAt: Date.now(),
    modifiedAt: Date.now(),
    settings: { width, height, fps, sampleRate: 48000, background: '#000000', autosaveMinutes: 5, frameRateMode: 'constant' },
    media: [],
    bins: [{ id: crypto.randomUUID(), name: 'Media Pool', parentId: null }],
    timelines: [tl],
    activeTimelineId: tl.id,
    namedVersions: [],
    fusionGraphs: [],
  };
}

export function activeTimeline(p: Project): Timeline {
  return p.timelines.find(t => t.id === p.activeTimelineId) ?? p.timelines[0];
}

/** Fill in defaults for tracks/projects saved by older builds (forward-compatible load). */
export function normalizeProject(p: Project): Project {
  for (const tl of p.timelines) {
    for (const t of tl.tracks as Track[]) {
      t.opacity = t.opacity ?? 1;
      t.blendMode = t.blendMode ?? 'normal';
      t.gain = t.gain ?? 1;
      t.pan = t.pan ?? 0;
      t.fx = t.fx ?? [];
      t.duckEnabled = t.duckEnabled ?? false;
      t.duckFrom = t.duckFrom ?? [];
      t.duckAmount = t.duckAmount ?? -9;
      t.duckAttack = t.duckAttack ?? 15;
      t.duckRelease = t.duckRelease ?? 220;
    }
  }
  p.fusionGraphs = p.fusionGraphs ?? [];
  return p;
}

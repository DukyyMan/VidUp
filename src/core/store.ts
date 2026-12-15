/**
 * VidUp application store.
 *
 * Two state channels:
 *  1. `state`     — low-frequency, immutable snapshots consumed by React via useSyncExternalStore
 *                   (project, selection, workspace, toasts, undo/redo depth...)
 *  2. `time`      — 60fps playhead, a plain mutable ref read directly by canvas renderers and
 *                   timecode displays inside rAF loops. Not part of the React snapshot.
 *
 * All project mutations go through `update(label, fn)` which snapshots the project for undo
 * before applying changes. Media blobs live in IndexedDB; the project JSON only references ids.
 */
import { useSyncExternalStore } from 'react';
import type { Clip, ClipKind, MediaAsset, Project, ProjectSnapshot } from './types';
import { newProject, activeTimeline, projectSnapshot, normalizeProject } from './types';
import { storage } from './storage';
import { uid } from './format';
import { probeFile, generateThumbnail, computeWaveformPeaks, quickHash, mediaKindForFile, detectImageSequences, imageSequenceToWebm } from '../media/probe';
import { removeClips, splitClipAt, rippleDeleteClips, duplicateClips, pasteClipsAt } from './timelineOps';
import { clearAudioCaches } from '../engine/audioEngine';

export type WorkspaceId =
  | 'media' | 'edit' | 'color' | 'fusion' | 'audio'
  | 'motion' | 'effects' | 'deliver' | 'project' | 'graphics' | 'review';

export interface Toast { id: string; text: string; kind: 'info' | 'error' | 'success'; }

export interface State {
  booted: boolean;
  project: Project | null;
  recentProjects: { id: string; name: string; modifiedAt: number; timelineName: string; duration: number }[];
  workspace: WorkspaceId;
  selectedClipIds: string[];
  activeTrackId: string | null;
  playing: boolean;
  dirty: boolean;
  lastSavedAt: number;
  undoDepth: number;
  redoDepth: number;
  canUndo: boolean;
  canRedo: boolean;
  toasts: Toast[];
  previewScale: number;        // 1, 0.5, 0.25
  snapEnabled: boolean;
  magneticEnabled: boolean;
  loopPlayback: boolean;
  importing: number;           // count of in-flight imports
  missingCount: number;
  effectFavorites: string[];
  /** increments on every preview invalidation (seek, scrub, project edits) */
  previewTick: number;
}

const UNDO_LIMIT = 120;

type Listener = () => void;

class Store {
  state: State = {
    booted: false,
    project: null,
    recentProjects: [],
    workspace: 'edit',
    selectedClipIds: [],
    activeTrackId: null,
    playing: false,
    dirty: false,
    lastSavedAt: 0,
    undoDepth: 0,
    redoDepth: 0,
    canUndo: false,
    canRedo: false,
    toasts: [],
    previewScale: 1,
    snapEnabled: true,
    magneticEnabled: true,
    loopPlayback: false,
    importing: 0,
    missingCount: 0,
    effectFavorites: [],
    previewTick: 0,
  };

  /** mutable 60fps playhead (seconds) — not observable from React */
  readonly time = { current: 0 };

  private undoStack: ProjectSnapshot[] = [];
  private redoStack: ProjectSnapshot[] = [];
  readonly copyBuffer = { clips: [] as Clip[] };
  private listeners = new Set<Listener>();
  private saveTimer: number | null = null;

  subscribe = (fn: Listener): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getSnapshot = (): State => this.state;

  private emit() {
    for (const fn of this.listeners) fn();
  }
  private setState(patch: Partial<State>) {
    this.state = { ...this.state, ...patch };
    this.emit();
  }
  toast(text: string, kind: Toast['kind'] = 'info') {
    const t = { id: uid(), text, kind };
    this.setState({ toasts: [...this.state.toasts, t] });
    window.setTimeout(() => this.dismissToast(t.id), 4200);
  }
  dismissToast(id: string) {
    this.setState({ toasts: this.state.toasts.filter(t => t.id !== id) });
  }

  /* ─────────────────────────── boot / open / new ─────────────────────────── */

  async boot() {
    try {
      this.state.effectFavorites = JSON.parse(localStorage.getItem('vidup.effectFavorites') ?? '[]');
    } catch { /* ignore */ }
    await this.refreshRecentProjects();
    this.setState({ booted: true });
  }

  async refreshRecentProjects() {
    try {
      const list = await storage.listProjects();
      this.setState({
        recentProjects: list.map(p => ({
          id: p.id, name: p.name, modifiedAt: p.modifiedAt,
          timelineName: p.timelines.find(t => t.id === p.activeTimelineId)?.name ?? 'Timeline 1',
          duration: Math.max(0, ...p.timelines.map(t => (t.clips ?? []).reduce((m, c) => Math.max(m, c.start + c.duration), 0))),
        })),
      });
    } catch (err) {
      this.toast(`Could not list projects: ${errMsg(err)}`, 'error');
    }
  }

  private async openLoaded(project: Project) {
    normalizeProject(project);
    // verify media blobs exist
    let missing = 0;
    for (const asset of project.media) {
      const blob = await storage.loadMedia(asset.id).catch(() => undefined);
      asset.missing = !blob;
      if (!blob) missing++;
    }
    this.undoStack = [];
    this.redoStack = [];
    this.time.current = 0;
    this.setState({
      project,
      workspace: 'edit',
      selectedClipIds: [],
      playing: false,
      dirty: false,
      lastSavedAt: Date.now(),
      undoDepth: 0,
      redoDepth: 0,
      canUndo: false,
      canRedo: false,
      missingCount: missing,
    });
    if (missing > 0) this.toast(`${missing} media file(s) are missing — use Media → Relink to restore them.`, 'error');
  }

  async newProject(name = 'Untitled Project', width = 1920, height = 1080, fps = 30) {
    const p = newProject(name, width, height, fps);
    await storage.saveProject(p);
    await this.openLoaded(p);
    this.toast(`Project "${name}" created`, 'success');
  }

  async openProject(id: string) {
    try {
      const p = await storage.loadProject(id);
      if (!p) { this.toast('Project not found in local storage', 'error'); return; }
      await this.openLoaded(p);
    } catch (err) {
      this.toast(`Failed to open project: ${errMsg(err)}`, 'error');
    }
  }

  async closeToHome() {
    await this.saveNow();
    this.setState({ project: null, playing: false, selectedClipIds: [] });
    this.time.current = 0;
    await this.refreshRecentProjects();
  }

  async deleteProject(id: string) {
    const p = this.state.project;
    await storage.deleteProject(id);
    if (p?.id === id) this.setState({ project: null });
    await this.refreshRecentProjects();
    this.toast('Project deleted', 'success');
  }

  async duplicateProject(id: string) {
    const p = await storage.loadProject(id);
    if (!p) return;
    const copy: Project = JSON.parse(JSON.stringify(p));
    copy.id = uid();
    copy.name = `${p.name} (copy)`;
    copy.createdAt = Date.now();
    copy.modifiedAt = Date.now();
    // media blobs are shared by id — duplicating the project reuses the same
    // assets, so duplicates share storage. (Copying blobs would double usage.)
    await storage.saveProject(copy);
    await this.refreshRecentProjects();
    this.toast('Project duplicated', 'success');
  }

  /* ─────────────────────────── undo / redo ──────────────────────────── */

  private pushUndo(snapshot: ProjectSnapshot) {
    this.undoStack.push(snapshot);
    if (this.undoStack.length > UNDO_LIMIT) this.undoStack.shift();
    this.redoStack = [];
  }

  /**
   * All project mutations funnel through here.
   * `fn` receives a deep clone and mutates it; the clone becomes the new project.
   */
  update(label: string, fn: (p: Project) => void, opts: { undo?: boolean } = {}) {
    void label;
    const current = this.state.project;
    if (!current) return;
    const snapshot = projectSnapshot(current);
    const clone: Project = JSON.parse(JSON.stringify(current));
    // keep media flags consistent (missing is transient)
    try {
      fn(clone);
    } catch (err) {
      this.toast(`Edit failed: ${errMsg(err)}`, 'error');
      return;
    }
    clone.modifiedAt = Date.now();
    if (opts.undo !== false) this.pushUndo(snapshot);
    this.setState({
      project: clone,
      dirty: true,
      canUndo: this.undoStack.length > 0,
      canRedo: false,
      undoDepth: this.undoStack.length,
      redoDepth: 0,
      previewTick: this.state.previewTick + 1,
    });
    this.scheduleSave();
  }

  undo() {
    const current = this.state.project;
    if (!current || !this.undoStack.length) return;
    const snap = this.undoStack.pop()!;
    this.redoStack.push(projectSnapshot(current));
    const restored: Project = { ...JSON.parse(JSON.stringify(snap)), namedVersions: current.namedVersions };
    this.applySnapshot(restored);
    this.toast('Undo', 'info');
  }

  redo() {
    const current = this.state.project;
    if (!current || !this.redoStack.length) return;
    const snap = this.redoStack.pop()!;
    this.undoStack.push(projectSnapshot(current));
    const restored: Project = { ...JSON.parse(JSON.stringify(snap)), namedVersions: current.namedVersions };
    this.applySnapshot(restored);
    this.toast('Redo', 'info');
  }

  private applySnapshot(project: Project) {
    project.modifiedAt = Date.now();
    const liveIds = new Set(project.timelines.flatMap(t => t.clips.map(c => c.id)));
    const selected = this.state.selectedClipIds.filter(id => liveIds.has(id));
    this.setState({
      project,
      selectedClipIds: selected,
      dirty: true,
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
      undoDepth: this.undoStack.length,
      redoDepth: this.redoStack.length,
    });
    this.scheduleSave();
  }

  /* ─────────────────────────── persistence ───────────────────────────── */

  private scheduleSave() {
    if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => { void this.saveNow(); }, 1200);
  }

  async saveNow() {
    const p = this.state.project;
    if (!p) return;
    try {
      await storage.saveProject(p);
      this.setState({ dirty: false, lastSavedAt: Date.now() });
    } catch (err) {
      this.toast(`Autosave failed: ${errMsg(err)}`, 'error');
    }
  }

  async autosaveTick(force = false) {
    const p = this.state.project;
    if (!p) return;
    const minutes = p.settings.autosaveMinutes;
    if (!force && minutes <= 0) return;
    if (!this.state.dirty) return;
    const since = Date.now() - this.state.lastSavedAt;
    if (force || since >= minutes * 60_000) {
      await this.saveNow();
      this.toast('Autosaved', 'success');
    }
  }

  /* ─────────────────────────── media import ──────────────────────────── */

  async importFiles(files: File[] | FileList, binId: string | null = null) {
    const p = this.state.project;
    if (!p) return;
    let list = Array.from(files);
    if (!list.length) return;

    // ── image sequences: group numbered image runs and convert to one WebM clip
    const { sequences, singles } = detectImageSequences(list.filter(f => mediaKindForFile(f) === 'image'));
    const nonImages = list.filter(f => mediaKindForFile(f) !== 'image');
    list = [...singles, ...nonImages];
    if (sequences.length) {
      for (const seq of sequences) {
        const fps = p.settings.fps;
        this.toast(`Converting image sequence (${seq.length} frames) to video…`, 'info');
        try {
          const blob = await imageSequenceToWebm(seq, fps);
          if (blob) {
            const name = seq[0].name.replace(/(\d{2,6})(\.[^.]+)$/, `_sequence.webm`);
            const assetId = uid();
            await storage.saveMedia(assetId, blob);
            const baseName = seq[0].name.replace(/\.[^.]+$/, '');
            const fwd = new File([blob], name || `${baseName}.webm`, { type: blob.type });
            const asset: MediaAsset = {
              id: assetId, kind: 'video', name: name || `${baseName}.webm`, mimeType: blob.type,
              duration: seq.length / fps, width: 0, height: 0, fps,
              sampleRate: 0, channels: 0, size: blob.size, addedAt: Date.now(),
              binId, favorite: false, colorLabel: '', tags: ['image-sequence'], proxyAssetId: null, hash: null,
            };
            // probe dimensions
            try { const meta = await probeFile(fwd, 'video', assetId); asset.width = meta.width; asset.height = meta.height; asset.duration = meta.duration; } catch { /* keep estimates */ }
            this.update('Import image sequence', proj => { proj.media.push(asset); });
            void generateThumbnail(fwd, 'video', assetId).then(t => { if (t) void storage.saveThumb(assetId, t); });
            continue;
          }
          this.toast('Image-sequence conversion unavailable in this browser — importing frames individually', 'info');
        } catch (err) {
          this.toast(`Image sequence conversion failed: ${errMsg(err)}`, 'error');
        }
        // fallback: import frames as individual images
        list = [...list, ...seq];
      }
    }

    this.setState({ importing: this.state.importing + list.length });
    let imported = 0;
    for (const file of list) {
      try {
        const kind = mediaKindForFile(file);
        if (!kind) { this.toast(`"${file.name}": unsupported file type`, 'error'); continue; }
        const hash = await quickHash(file);
        const dupe = this.state.project?.media.find(m => m.hash && m.hash === hash);
        if (dupe) { this.toast(`"${file.name}" is a duplicate of "${dupe.name}" — skipped`, 'info'); continue; }
        const assetId = uid();
        await storage.saveMedia(assetId, file);
        const meta = await probeFile(file, kind, assetId);
        const asset: MediaAsset = {
          id: assetId, kind, name: file.name, mimeType: file.type || guessMime(kind),
          duration: meta.duration, width: meta.width, height: meta.height, fps: meta.fps,
          sampleRate: meta.sampleRate, channels: meta.channels,
          size: file.size, addedAt: Date.now(), binId, favorite: false, colorLabel: '',
          tags: [], proxyAssetId: null, hash,
        };
        this.update('Import media', proj => { proj.media.push(asset); });
        imported++;
        // thumbnails + waveforms in the background (never block the import)
        void generateThumbnail(file, kind, assetId).then(t => { if (t) void storage.saveThumb(assetId, t); });
        if (kind !== 'image') {
          void computeWaveformPeaks(file).then(pk => { if (pk) void storage.savePeaks(assetId, pk); });
        }
      } catch (err) {
        this.toast(`"${file.name}": ${errMsg(err)}`, 'error');
      } finally {
        this.setState({ importing: Math.max(0, this.state.importing - 1) });
      }
    }
    if (imported) this.toast(`Imported ${imported} file${imported > 1 ? 's' : ''}`, 'success');
  }

  async relinkAsset(assetId: string, file: File) {
    try {
      await storage.saveMedia(assetId, file);
      clearAudioCaches();
      this.update('Relink media', p => {
        const a = p.media.find(m => m.id === assetId);
        if (a) { a.missing = false; a.size = file.size; a.name = a.name || file.name; }
      });
      this.setState({ missingCount: Math.max(0, this.state.missingCount - 1) });
      this.toast('Media relinked', 'success');
    } catch (err) {
      this.toast(`Relink failed: ${errMsg(err)}`, 'error');
    }
  }

  async removeAsset(assetId: string) {
    this.update('Remove media', p => { p.media = p.media.filter(m => m.id !== assetId); });
    await storage.deleteMedia(assetId);
    this.toast('Removed from pool (file deleted from local storage)', 'success');
  }

  /* ─────────────────────────── clipboard / ops ───────────────────────────── */

  setSelection(ids: string[], trackId?: string | null) {
    this.setState({ selectedClipIds: ids, activeTrackId: trackId ?? this.state.activeTrackId });
  }

  copySelection() {
    const p = this.state.project;
    if (!p) return;
    const tl = activeTimeline(p);
    const clips = tl.clips.filter(c => this.state.selectedClipIds.includes(c.id));
    if (!clips.length) return;
    this.copyBuffer.clips = JSON.parse(JSON.stringify(clips));
    this.toast(`Copied ${clips.length} clip${clips.length > 1 ? 's' : ''}`, 'info');
  }

  cutSelection() {
    this.copySelection();
    this.deleteSelection();
  }

  paste() {
    const p = this.state.project;
    if (!p || !this.copyBuffer.clips.length) return;
    this.update('Paste', proj => {
      const tl = activeTimeline(proj);
      const ids = pasteClipsAt(tl, this.copyBuffer.clips, this.time.current);
      if (ids.length) this.setState({ selectedClipIds: ids });
    });
  }

  deleteSelection(ripple = false) {
    const ids = this.state.selectedClipIds;
    if (!ids.length) return;
    this.update(ripple ? 'Ripple delete' : 'Delete', proj => {
      const tl = activeTimeline(proj);
      if (ripple) rippleDeleteClips(tl, ids); else removeClips(tl, ids);
    });
    this.setState({ selectedClipIds: [] });
  }

  duplicateSelection() {
    const ids = this.state.selectedClipIds;
    if (!ids.length) return;
    this.update('Duplicate', proj => {
      const tl = activeTimeline(proj);
      const newIds = duplicateClips(tl, ids);
      if (newIds.length) this.setState({ selectedClipIds: newIds });
    });
  }

  splitAtPlayhead() {
    const p = this.state.project;
    if (!p) return;
    const t = this.time.current;
    const ids = this.state.selectedClipIds.length
      ? [...this.state.selectedClipIds]
      : activeTimeline(p).clips.filter(c => c.start < t && c.start + c.duration > t).map(c => c.id);
    if (!ids.length) { this.toast('Nothing under the playhead to split', 'info'); return; }
    this.update('Split', proj => {
      const tl = activeTimeline(proj);
      for (const id of ids) splitClipAt(tl, id, t);
    });
  }

  setPlaying(playing: boolean) {
    if (!this.state.project) return;
    this.setState({ playing });
  }

  /** Cheap preview invalidation without touching dirty/undo state. */
  bumpPreviewTick() {
    this.setState({ previewTick: this.state.previewTick + 1 });
  }

  setWorkspace(ws: WorkspaceId) { this.setState({ workspace: ws }); }
  setPreviewScale(s: number) { this.setState({ previewScale: s }); }
  setSnapEnabled(v: boolean) { this.setState({ snapEnabled: v }); }
  setMagneticEnabled(v: boolean) { this.setState({ magneticEnabled: v }); }
  setLoopPlayback(v: boolean) { this.setState({ loopPlayback: v }); }

  toggleEffectFavorite(type: string) {
    const favs = this.state.effectFavorites.includes(type)
      ? this.state.effectFavorites.filter(f => f !== type)
      : [...this.state.effectFavorites, type];
    localStorage.setItem('vidup.effectFavorites', JSON.stringify(favs));
    this.setState({ effectFavorites: favs });
  }
}

export function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
function guessMime(kind: ClipKind | string): string {
  if (kind === 'video') return 'video/mp4';
  if (kind === 'audio') return 'audio/mpeg';
  return 'image/png';
}

export const store = new Store();

export function useApp(): State {
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}

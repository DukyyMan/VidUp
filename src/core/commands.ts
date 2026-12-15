/**
 * Command registry — powers the Ctrl+K palette and the shortcut system.
 * Commands reference the store; they never touch the DOM directly.
 */
import { store, type WorkspaceId } from './store';
import { activeTimeline, newTimeline, projectSnapshot, activeTimeline as at } from './types';
import { togglePlayback, seek } from '../engine/playback';
import { addTrack as tlAddTrack } from './timelineOps';
import { effectDefaults as defaultParams } from './effects';
import { EFFECT_DEFS } from './effects';
import { uid } from './format';

export interface Command {
  id: string;
  title: string;
  category: string;
  shortcut?: string;
  keywords?: string;
  run: () => void;
}

export const WORKSPACE_NAMES: Record<WorkspaceId, string> = {
  media: 'Media', edit: 'Edit', color: 'Color', fusion: 'Fusion', audio: 'Audio',
  motion: 'Motion', effects: 'Effects', deliver: 'Deliver', project: 'Project',
  graphics: 'Graphics', review: 'Review',
};

export function buildCommands(): Command[] {
  const cmds: Command[] = [];
  const add = (id: string, title: string, category: string, run: () => void, shortcut?: string, keywords = '') =>
    cmds.push({ id, title, category, run, shortcut, keywords });

  // ── workspaces
  for (const [id, name] of Object.entries(WORKSPACE_NAMES)) {
    add(`ws.${id}`, `Open ${name} Workspace`, 'Workspace', () => store.setWorkspace(id as WorkspaceId), undefined, name.toLowerCase());
  }
  // ── transport
  add('play-toggle', 'Play / Pause', 'Transport', () => togglePlayback(), 'Space');
  add('play-start', 'Go to Start', 'Transport', () => seek(0), 'Home');
  add('play-end', 'Go to End', 'Transport', () => {
    const p = store.state.project;
    if (!p) return;
    let end = 0;
    for (const c of at(p).clips) end = Math.max(end, c.start + c.duration);
    seek(end);
  }, 'End');
  add('frame-back', 'Step Back One Frame', 'Transport', () => seek(store.time.current - frameStep()), '←');
  add('frame-fwd', 'Step Forward One Frame', 'Transport', () => seek(store.time.current + frameStep()), '→');
  add('loop-toggle', 'Toggle Loop Playback', 'Transport', () => store.setLoopPlayback(!store.state.loopPlayback), 'L');

  // ── timeline / editing
  add('split', 'Split Clip at Playhead', 'Edit', () => store.splitAtPlayhead(), 'S');
  add('delete', 'Delete Selected Clips', 'Edit', () => store.deleteSelection(false), 'Del');
  add('ripple-delete', 'Ripple Delete Selected Clips', 'Edit', () => store.deleteSelection(true), 'Shift+Del');
  add('duplicate', 'Duplicate Selected Clips', 'Edit', () => store.duplicateSelection(), 'Ctrl+D');
  add('copy', 'Copy Selected Clips', 'Edit', () => store.copySelection(), 'Ctrl+C');
  add('cut', 'Cut Selected Clips', 'Edit', () => store.cutSelection(), 'Ctrl+X');
  add('paste', 'Paste at Playhead', 'Edit', () => store.paste(), 'Ctrl+V');
  add('select-all', 'Select All Clips', 'Edit', () => {
    const p = store.state.project;
    if (p) store.setSelection(activeTimeline(p).clips.map(c => c.id));
  }, 'Ctrl+A');
  add('deselect', 'Deselect All', 'Edit', () => store.setSelection([]), 'Escape');
  add('add-video-track', 'Add Video Track', 'Tracks', () => {
    store.update('Add video track', p => {
      const tl = activeTimeline(p);
      tlAddTrack(tl, 'video');
    });
  });
  add('add-audio-track', 'Add Audio Track', 'Tracks', () => {
    store.update('Add audio track', p => {
      const tl = activeTimeline(p);
      tlAddTrack(tl, 'audio');
    });
  });
  add('new-timeline', 'Create Timeline', 'Project', () => {
    store.update('New timeline', p => {
      const tl = newTimeline(`Timeline ${p.timelines.length + 1}`);
      p.timelines.push(tl);
      p.activeTimelineId = tl.id;
    });
    store.toast('Timeline created', 'success');
  });
  add('add-adjustment', 'Add Adjustment Layer', 'Edit', () => {
    const p = store.state.project;
    if (!p) return;
    const tl = activeTimeline(p);
    const videoTracks = tl.tracks.filter(t => t.kind === 'video');
    if (!videoTracks.length) return;
    const top = videoTracks[0];
    store.update('Adjustment layer', proj => {
      const t = activeTimeline(proj);
      t.clips.push({
        id: uid(), kind: 'adjustment', trackId: top.id, name: 'Adjustment Layer',
        assetId: null, start: store.time.current, duration: 5, inPoint: 0, speed: 1, reverse: false,
        volume: 1, pan: 0, fadeIn: 0, fadeOut: 0, opacity: 1, blendMode: 'normal',
        transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, anchorX: 0.5, anchorY: 0.5 },
        effects: [], masks: [], keyframes: [], enabled: true, linkedClipId: null, fusionGraphId: null,
      });
    });
    store.toast('Adjustment layer added — add effects to it to affect everything below', 'success');
  });
  add('add-text', 'Add Text / Title', 'Edit', () => {
    const p = store.state.project;
    if (!p) return;
    store.update('Add text', proj => {
      const t = activeTimeline(proj);
      const top = t.tracks.find(tr => tr.kind === 'video') ?? t.tracks[0];
      t.clips.push({
        id: uid(), kind: 'text', trackId: top.id, name: 'Title',
        assetId: null, start: store.time.current, duration: 4, inPoint: 0, speed: 1, reverse: false,
        volume: 1, pan: 0, fadeIn: 0.2, fadeOut: 0.2, opacity: 1, blendMode: 'normal',
        transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, anchorX: 0.5, anchorY: 0.5 },
        effects: [], masks: [], keyframes: [],
        text: {
          text: 'TITLE', fontFamily: 'Inter, Helvetica, Arial, sans-serif', fontSize: 96, fontWeight: 800,
          color: '#ffffff', strokeColor: '#000000', strokeWidth: 0, shadow: true, shadowBlur: 18,
          align: 'center', letterSpacing: 0, lineHeight: 1.15, backgroundColor: '#000000', backgroundEnabled: false,
        },
        enabled: true, linkedClipId: null, fusionGraphId: null,
      });
    });
  });
  add('add-solid', 'Add Solid Background', 'Edit', () => {
    store.update('Add solid', proj => {
      const t = activeTimeline(proj);
      const bottom = [...t.tracks.filter(tr => tr.kind === 'video')].pop() ?? t.tracks[0];
      t.clips.push({
        id: uid(), kind: 'solid', trackId: bottom.id, name: 'Solid',
        assetId: null, start: store.time.current, duration: 5, inPoint: 0, speed: 1, reverse: false,
        volume: 1, pan: 0, fadeIn: 0, fadeOut: 0, opacity: 1, blendMode: 'normal',
        transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, anchorX: 0.5, anchorY: 0.5 },
        effects: [], masks: [], keyframes: [], solidColor: '#101418', enabled: true, linkedClipId: null, fusionGraphId: null,
      });
    });
  });
  add('add-marker', 'Add Marker at Playhead', 'Edit', () => {
    store.update('Add marker', proj => {
      const t = activeTimeline(proj);
      t.markers.push({ id: uid(), time: store.time.current, name: `Marker ${t.markers.length + 1}`, color: '#e8b13c' });
    });
  }, 'M');
  add('set-in', 'Set Range In', 'Edit', () => {
    store.update('Set range in', proj => { activeTimeline(proj).exportRangeIn = store.time.current; });
  }, 'I');
  add('set-out', 'Set Range Out', 'Edit', () => {
    store.update('Set range out', proj => { activeTimeline(proj).exportRangeOut = store.time.current; });
  }, 'O');
  add('clear-range', 'Clear Export Range', 'Edit', () => {
    store.update('Clear range', proj => { const t = activeTimeline(proj); t.exportRangeIn = null; t.exportRangeOut = null; });
  });

  // ── project
  add('save', 'Save Project', 'Project', () => { void store.saveNow(); }, 'Ctrl+S');
  add('undo', 'Undo', 'Edit', () => store.undo(), 'Ctrl+Z');
  add('redo', 'Redo', 'Edit', () => store.redo(), 'Ctrl+Shift+Z');
  add('export', 'Export Video…', 'Project', () => store.setWorkspace('deliver'), 'Ctrl+E');
  add('toggle-snap', 'Toggle Snapping', 'Edit', () => store.setSnapEnabled(!store.state.snapEnabled), 'N');
  add('toggle-magnet', 'Toggle Magnetic Timeline', 'Edit', () => store.setMagneticEnabled(!store.state.magneticEnabled));

  // ── apply effects to selection (auto-generated)
  for (const def of EFFECT_DEFS) {
    add(`fx.${def.type}`, `Add Effect: ${def.name}`, 'Effects', () => {
      const sel = store.state.selectedClipIds;
      if (!sel.length) { store.toast('Select a clip first — then apply the effect', 'info'); return; }
      store.update('Add effect', proj => {
        const t = activeTimeline(proj);
        for (const clip of t.clips) {
          if (!sel.includes(clip.id)) continue;
          clip.effects.push({ id: uid(), type: def.type, enabled: true, params: defaultParams(def.type) });
        }
      });
      store.toast(`${def.name} added to ${sel.length} clip(s)`, 'success');
    }, undefined, def.category.toLowerCase());
  }

  // ── snapshot-related commands
  add('snapshot', 'Create Named Version Snapshot', 'Project', () => {
    store.update('Snapshot', proj => {
      proj.namedVersions.push({
        id: uid(),
        name: `Version ${proj.namedVersions.length + 1} — ${new Date().toLocaleString()}`,
        createdAt: Date.now(),
        snapshot: projectSnapshot(proj),
      });
    }, { undo: false });
    store.toast('Snapshot saved — see Project workspace', 'success');
  });

  return cmds;
}

function frameStep(): number {
  const p = store.state.project;
  return p ? 1 / (p.settings.fps || 30) : 1 / 30;
}

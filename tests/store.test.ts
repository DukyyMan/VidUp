import { describe, it, expect } from 'vitest';
import { store } from '../src/core/store';
import { activeTimeline } from '../src/core/types';

// The store is a singleton; tests run sequentially in one file.
// It exercises the same update → snapshot → undo/redo pipeline the UI uses.

describe('store project pipeline', () => {
  it('creates a project and exposes it in state', async () => {
    await store.newProject('StoreTest', 1280, 720, 30);
    expect(store.state.project?.name).toBe('StoreTest');
    expect(store.state.project?.settings.fps).toBe(30);
  });

  it('update() mutates the project and pushes undo', () => {
    store.update('rename', p => { p.name = 'Renamed'; });
    expect(store.state.project?.name).toBe('Renamed');
    expect(store.state.canUndo).toBe(true);
    expect(store.state.dirty).toBe(true);
  });

  it('undo restores the previous name; redo reapplies it', () => {
    store.undo();
    expect(store.state.project?.name).toBe('StoreTest');
    store.redo();
    expect(store.state.project?.name).toBe('Renamed');
  });

  it('a failing update does not corrupt state or push undo', () => {
    const before = store.state.project!.name;
    const depth = store.state.undoDepth;
    store.update('boom', () => { throw new Error('kaboom'); });
    expect(store.state.project!.name).toBe(before);
    expect(store.state.undoDepth).toBe(depth);
  });

  it('timeline ops through update() produce real structural edits', () => {
    store.update('add marker', p => {
      const tl = activeTimeline(p);
      tl.markers.push({ id: crypto.randomUUID(), time: 1, name: 'Hit', color: '#ff0' });
    });
    expect(activeTimeline(store.state.project!)!.markers.some(m => m.name === 'Hit')).toBe(true);
    store.undo();
    expect(activeTimeline(store.state.project!)!.markers.some(m => m.name === 'Hit')).toBe(false);
  });

  it('saveNow persists to storage', async () => {
    await store.saveNow();
    const { storage } = await import('../src/core/storage');
    const loaded = await storage.loadProject(store.state.project!.id);
    expect(loaded).toBeDefined();
    expect(loaded!.id).toBe(store.state.project!.id);
  });
});

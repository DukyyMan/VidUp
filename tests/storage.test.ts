import { describe, it, expect } from 'vitest';
import { storage } from '../src/core/storage';
import { newProject } from '../src/core/types';

// vitest isolates test files in separate processes, so IndexedDB state here
// is fresh for this file. Tests use unique project ids, never global counts.

describe('projects', () => {
  it('round-trips a project through IndexedDB', async () => {
    const p = newProject('Roundtrip', 1280, 720, 30);
    await storage.saveProject(p);
    const loaded = await storage.loadProject(p.id);
    expect(loaded).toBeDefined();
    expect(loaded!.name).toBe('Roundtrip');
    expect(loaded!.settings.width).toBe(1280);
    expect(loaded!.timelines).toHaveLength(1);
  });

  it('listProjects sorts by modifiedAt desc', async () => {
    const a = newProject('ListA'); a.modifiedAt = 1000;
    const b = newProject('ListB'); b.modifiedAt = 3000;
    const c = newProject('ListC'); c.modifiedAt = 2000;
    await storage.saveProject(a); await storage.saveProject(b); await storage.saveProject(c);
    const list = await storage.listProjects();
    const idx = (id: string) => list.findIndex(p => p.id === id);
    expect(idx(b.id)).toBeGreaterThanOrEqual(0);
    expect(idx(b.id)).toBeLessThan(idx(c.id));
    expect(idx(c.id)).toBeLessThan(idx(a.id));
  });

  it('deleteProject removes the project', async () => {
    const p = newProject('Gone');
    await storage.saveProject(p);
    await storage.deleteProject(p.id);
    expect(await storage.loadProject(p.id)).toBeUndefined();
  });
});

describe('media blobs', () => {
  it('round-trips a blob', async () => {
    const blob = new Blob([new Uint8Array([1, 2, 3, 250])], { type: 'application/octet-stream' });
    await storage.saveMedia('asset-1', blob);
    const loaded = await storage.loadMedia('asset-1');
    expect(loaded).toBeDefined();
    expect(new Uint8Array(await loaded!.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 250]));
  });

  it('deleteMedia removes blob, thumb and peaks', async () => {
    await storage.saveMedia('a2', new Blob(['x']));
    await storage.saveThumb('a2', 'data:image/png;base64,xx');
    await storage.savePeaks('a2', new Float32Array([0.1, 0.2]));
    await storage.deleteMedia('a2');
    expect(await storage.loadMedia('a2')).toBeUndefined();
    expect(await storage.loadThumb('a2')).toBeUndefined();
    expect(await storage.loadPeaks('a2')).toBeUndefined();
  });

  it('peaks round-trip preserves values', async () => {
    const peaks = new Float32Array([0.25, 0.5, 0.75, 1.0]);
    await storage.savePeaks('p1', peaks);
    const loaded = await storage.loadPeaks('p1');
    expect([...loaded!]).toEqual([0.25, 0.5, 0.75, 1.0]);
  });
});

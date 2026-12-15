import { describe, it, expect } from 'vitest';
import { serializeProject, deserializeProject } from '../src/core/projectFile';
import { newProject } from '../src/core/types';
import { storage } from '../src/core/storage';
import type { MediaAsset } from '../src/core/types';

function fakeAsset(id: string, name: string): MediaAsset {
  return {
    id, name, kind: 'audio', mimeType: 'audio/wav', size: 4,
    duration: 1, width: 0, height: 0, fps: 0, sampleRate: 48000, channels: 1,
    addedAt: Date.now(), missing: false, thumbnail: null, binId: null,
    favorite: false, colorLabel: '', tags: [], proxyAssetId: null, hash: null,
  } as MediaAsset;
}

describe('.vidup project files', () => {
  it('round-trips a manifest-only file', async () => {
    const p = newProject('Portable');
    const { json, warned } = await serializeProject(p, false);
    expect(warned).toBe(false);
    const { project, restoredAssets, missingAssets } = await deserializeProject(json);
    expect(project.name).toBe('Portable');
    expect(project.settings.width).toBe(1920);
    expect(restoredAssets).toBe(0);
    expect(missingAssets).toEqual([]);
  });

  it('embeds and restores media blobs', async () => {
    const p = newProject('Embedded');
    const assetId = crypto.randomUUID();
    p.media.push(fakeAsset(assetId, 'tone.wav'));
    await storage.saveMedia(assetId, new Blob([new Uint8Array([9, 8, 7, 6])], { type: 'audio/wav' }));
    const { json } = await serializeProject(p, true);
    await storage.deleteMedia(assetId); // simulate a fresh machine
    const { project, restoredAssets } = await deserializeProject(json);
    expect(restoredAssets).toBe(1);
    expect(project.media[0].missing).toBe(false);
    const blob = await storage.loadMedia(assetId);
    expect(new Uint8Array(await blob!.arrayBuffer())).toEqual(new Uint8Array([9, 8, 7, 6]));
  });

  it('marks missing media on manifest-only restore', async () => {
    const p = newProject('MissingMedia');
    const assetId = crypto.randomUUID();
    p.media.push(fakeAsset(assetId, 'gone.wav'));
    const { json } = await serializeProject(p, false);
    const { missingAssets, project } = await deserializeProject(json);
    expect(missingAssets).toEqual(['gone.wav']);
    expect(project.media[0].missing).toBe(true);
  });

  it('rejects invalid files with useful errors', async () => {
    await expect(deserializeProject('{not json')).rejects.toThrow(/JSON parse/i);
    await expect(deserializeProject('{"foo": 1}')).rejects.toThrow(/Not a VidUp/i);
    await expect(deserializeProject(JSON.stringify({ format: 'vidup', version: 9999, project: {}, embeddedMedia: [] }))).rejects.toThrow(/newer VidUp/i);
  });
});

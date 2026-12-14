/**
 * Portable .vidup project file: JSON manifest + (optionally) embedded media.
 * Embedded media is base64 — every export warns when the payload is large.
 * Manifest-only files require relinking media on the target machine
 * (the Review/Project workspaces can resolve missing media by name+size).
 */
import type { Project } from './types';
import { normalizeProject } from './types';
import { storage } from './storage';

export const PROJECT_FILE_VERSION = 1;
const WARN_EMBED_BYTES = 120 * 1024 * 1024; // 120 MB

export interface VidupFileEmbeddedMedia {
  assetId: string;
  name: string;
  mimeType: string;
  base64: string;
}
export interface VidupFile {
  format: 'vidup';
  version: number;
  exportedAt: number;
  project: Project;
  embeddedMedia: VidupFileEmbeddedMedia[];
}

export async function serializeProject(p: Project, embedMedia: boolean): Promise<{ json: string; embeddedBytes: number; warned: boolean }> {
  const embedded: VidupFileEmbeddedMedia[] = [];
  let embeddedBytes = 0;
  if (embedMedia) {
    for (const asset of p.media) {
      const blob = await storage.loadMedia(asset.id);
      if (!blob) continue;
      embeddedBytes += blob.size;
      const base64 = await blobToBase64(blob);
      embedded.push({ assetId: asset.id, name: asset.name, mimeType: blob.type || asset.mimeType, base64 });
    }
  }
  const file: VidupFile = {
    format: 'vidup',
    version: PROJECT_FILE_VERSION,
    exportedAt: Date.now(),
    project: JSON.parse(JSON.stringify(p)),
    embeddedMedia: embedded,
  };
  return { json: JSON.stringify(file), embeddedBytes, warned: embedMedia && embeddedBytes > WARN_EMBED_BYTES };
}

export async function deserializeProject(json: string): Promise<{ project: Project; restoredAssets: number; missingAssets: string[] }> {
  let parsed: VidupFile;
  try {
    parsed = JSON.parse(json) as VidupFile;
  } catch {
    throw new Error('Not a valid .vidup file (JSON parse failed).');
  }
  if (parsed.format !== 'vidup' || typeof parsed.version !== 'number') {
    throw new Error('Not a VidUp project file.');
  }
  if (parsed.version > PROJECT_FILE_VERSION) {
    throw new Error(`This project file was made by a newer VidUp (format v${parsed.version}). Please update VidUp.`);
  }
  const project = normalizeProject(parsed.project);
  const restoredAssets: number[] = [];
  for (const m of parsed.embeddedMedia ?? []) {
    const blob = base64ToBlob(m.base64, m.mimeType);
    await storage.saveMedia(m.assetId, blob);
    restoredAssets.push(1);
  }
  // mark assets missing if no blob is present (manifest-only export)
  const missing: string[] = [];
  for (const asset of project.media) {
    const has = await storage.loadMedia(asset.id);
    if (!has) { asset.missing = true; missing.push(asset.name); }
  }
  project.modifiedAt = Date.now();
  return { project, restoredAssets: restoredAssets.length, missingAssets: missing };
}

async function blobToBase64(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

function base64ToBlob(base64: string, mimeType: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mimeType });
}

export function formatTimecode(seconds: number, fps: number): string {
  if (!isFinite(seconds)) seconds = 0;
  const neg = seconds < 0;
  const s = Math.abs(seconds);
  const ff = Math.floor((s % 1) * fps);
  const total = Math.floor(s);
  const ss = total % 60;
  const mm = Math.floor(total / 60) % 60;
  const hh = Math.floor(total / 3600);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${neg ? '-' : ''}${pad(hh)}:${pad(mm)}:${pad(ss)}:${pad(ff)}`;
}

export function parseTimecode(tc: string, fps: number): number | null {
  const m = tc.trim().match(/^(\d{1,3}):(\d{1,2}):(\d{1,2})(?::(\d{1,3}))?$/);
  if (!m) return null;
  const [, h, min, s, f] = m;
  return +h * 3600 + +min * 60 + +s + (f ? +f / fps : 0);
}

export function formatBytes(bytes: number): string {
  if (!isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = bytes;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}

export function formatDuration(seconds: number): string {
  if (!isFinite(seconds)) return '0:00';
  const s = Math.floor(seconds);
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m % 60)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

export function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

export function uid(): string {
  return crypto.randomUUID();
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { store, useApp } from '../core/store';
import { activeTimeline, type MediaAsset } from '../core/types';
import { storage } from '../core/storage';
import { formatBytes, formatDuration, uid, clamp } from '../core/format';
import { openContextMenu } from '../core/contextMenu';
import { DEFAULT_TRANSFORM } from '../core/types';

type SmartBin = 'all' | 'favorites' | 'video' | 'audio' | 'image' | 'missing';
const SMART_BINS: [SmartBin, string][] = [
  ['all', 'All Media'], ['favorites', '★ Favorites'], ['video', 'Video'], ['audio', 'Audio'], ['image', 'Images'], ['missing', '⚠ Missing'],
];
type SortKey = 'addedAt' | 'name' | 'duration' | 'size';

export function MediaWorkspace() {
  const state = useApp();
  const p = state.project;
  const [binId, setBinId] = useState<string | null>(null);      // null = root pool
  const [smart, setSmart] = useState<SmartBin>('all');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortKey>('addedAt');
  const [selected, setSelected] = useState<string[]>([]);
  const [thumbs, setThumbs] = useState<Record<string, string | null>>({});
  const [dropHover, setDropHover] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const relinkRef = useRef<HTMLInputElement>(null);
  const relinkTarget = useRef<string | null>(null);

  // ── virtualized grid: only visible rows are in the DOM ───────────────
  const scrollRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, height: 800, width: 1000 });
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const update = () => setView(v => {
      const next = { top: el.scrollTop, height: el.clientHeight, width: el.clientWidth };
      return (v.top === next.top && v.height === next.height && v.width === next.width) ? v : next;
    });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    el.addEventListener('scroll', update, { passive: true });
    return () => { ro.disconnect(); el.removeEventListener('scroll', update); };
  }, []);

  // load thumbnails for visible assets
  const assets = useMemo(() => {
    if (!p) return [] as MediaAsset[];
    let list = p.media.filter(a => {
      if (smart === 'favorites' && !a.favorite) return false;
      if (smart === 'video' && a.kind !== 'video') return false;
      if (smart === 'audio' && a.kind !== 'audio') return false;
      if (smart === 'image' && a.kind !== 'image') return false;
      if (smart === 'missing' && !a.missing) return false;
      if (smart === 'all' && binId && a.binId !== binId) return false;
      const q = query.trim().toLowerCase();
      if (q && !a.name.toLowerCase().includes(q) && !(a.tags ?? []).some(t => t.toLowerCase().includes(q))) return false;
      return true;
    });
    list = [...list].sort((x, y) => sort === 'name' ? x.name.localeCompare(y.name) : sort === 'duration' ? y.duration - x.duration : sort === 'size' ? y.size - x.size : y.addedAt - x.addedAt);
    return list;
  }, [p, binId, smart, query, sort]);

  useEffect(() => {
    let cancelled = false;
    const missing = assets.filter(a => !(a.id in thumbs));
    for (const a of missing) {
      void storage.loadThumb(a.id).then(t => {
        if (cancelled) return;
        setThumbs(prev => ({ ...prev, [a.id]: t ?? null }));
      }).catch(() => { if (!cancelled) setThumbs(prev => ({ ...prev, [a.id]: null })); });
    }
    return () => { cancelled = true; };
  }, [assets, thumbs]);

  const importFiles = useCallback((files: FileList | File[] | null) => {
    if (!files || !Array.from(files as FileList).length) return;
    void store.importFiles(files, smart === 'all' ? binId : null);
  }, [binId, smart]);

  // global drop target
  const onDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault(); setDropHover(false);
    const files = Array.from(e.dataTransfer.files ?? []);
    if (files.length) importFiles(files);
  }, [importFiles]);

  const addAssetToTimeline = useCallback((asset: MediaAsset) => {
    store.update('Add to timeline', proj => {
      const tl = activeTimeline(proj);
      const kind = asset.kind === 'audio' ? 'audio' : 'video';
      const tracks = tl.tracks.filter(t => t.kind === kind);
      const track = tracks[kind === 'video' ? 0 : tracks.length - 1] ?? tl.tracks[0];
      const duration = asset.kind === 'image' ? 5 : Math.max(0.1, asset.duration || 5);
      tl.clips.push({
        id: uid(), kind: asset.kind === 'audio' ? 'audio' : asset.kind === 'image' ? 'image' : 'video',
        trackId: track.id, name: asset.name.replace(/\.[^.]+$/, ''),
        assetId: asset.id, start: store.time.current, duration, inPoint: 0, speed: 1, reverse: false,
        volume: 1, pan: 0, fadeIn: 0, fadeOut: 0, opacity: 1, blendMode: 'normal',
        transform: { ...DEFAULT_TRANSFORM },
        effects: [], masks: [], keyframes: [],
        enabled: true, linkedClipId: null, fusionGraphId: null,
      });
    });
    store.toast('Added to timeline at playhead', 'success');
  }, []);

  const assetMenu = (a: MediaAsset) => [
    { label: 'Add to Timeline at Playhead', shortcut: 'Double-click', onClick: () => addAssetToTimeline(a) },
    { label: a.favorite ? 'Remove from Favorites' : 'Add to Favorites', onClick: () => store.update('Favorite', proj => { const x = proj.media.find(m => m.id === a.id); if (x) x.favorite = !x.favorite; }) },
    { separator: true },
    ...(a.missing ? [{ label: 'Relink Media…', onClick: () => { relinkTarget.current = a.id; relinkRef.current?.click(); } }] : []),
    { label: 'Remove from Pool', danger: true, onClick: () => { if (window.confirm(`Remove "${a.name}" from the pool? This deletes the local file too. Timeline clips referencing it will break.`)) void store.removeAsset(a.id); } },
  ];

  // ── virtual grid window ─────────────────────────────────────────────
  const GAP = 10, MIN_CARD = 150, SCROLL_PAD = 24;
  const inner = Math.max(MIN_CARD, view.width - SCROLL_PAD);
  const cols = Math.max(1, Math.floor((inner + GAP) / (MIN_CARD + GAP)));
  const colW = (inner - (cols - 1) * GAP) / cols;
  const rowH = Math.round(colW * 9 / 16) + 52;
  const stride = rowH + GAP;
  const rowCount = Math.max(1, Math.ceil(assets.length / cols));
  const firstRow = Math.max(0, Math.floor(view.top / stride) - 1);
  const lastRow = Math.min(rowCount - 1, Math.floor((view.top + view.height) / stride) + 1);
  const gridStart = firstRow * cols;
  const gridEnd = Math.min(assets.length, (lastRow + 1) * cols);
  const visibleAssets = assets.slice(gridStart, gridEnd);
  const gridPadTop = firstRow * stride;
  const gridPadBottom = Math.max(0, rowCount - 1 - lastRow) * stride;

  if (!p) return null;
  const bins = p.bins;

  return (
    <div className="media-root" onDragOver={e => { e.preventDefault(); setDropHover(true); }} onDragLeave={() => setDropHover(false)} onDrop={onDrop}>
      {/* ── bin sidebar ── */}
      <div className="media-bins">
        <div className="panel-header" style={{ justifyContent: 'space-between' }}>
          <span>Bins</span>
          <button className="tl-mini-btn" title="New bin" onClick={() => {
            const name = window.prompt('Bin name', `Bin ${bins.length}`);
            if (name) store.update('New bin', proj => { proj.bins.push({ id: uid(), name, parentId: null }); });
          }}>＋</button>
        </div>
        {SMART_BINS.map(([id, label]) => (
          <button key={id} className={`media-bin${smart === id ? ' active' : ''}`} onClick={() => setSmart(id)}>{label}</button>
        ))}
        <div className="ctx-label" style={{ padding: '8px 10px 2px' }}>Project Bins</div>
        <button className={`media-bin${smart === 'all' && !binId ? ' active' : ''}`} onClick={() => { setSmart('all'); setBinId(null); }}>▤ Media Pool</button>
        {bins.map(b => (
          <div key={b.id} style={{ display: 'flex', alignItems: 'center' }}>
            <button className={`media-bin${smart === 'all' && binId === b.id ? ' active' : ''}`} style={{ flex: 1 }} onClick={() => { setSmart('all'); setBinId(b.id); }}>▸ {b.name}</button>
            <button className="tl-mini-btn" title="Rename bin" onClick={() => { const name = window.prompt('Rename bin', b.name); if (name) store.update('Rename bin', proj => { const x = proj.bins.find(y => y.id === b.id); if (x) x.name = name; }); }}>✎</button>
            <button className="tl-mini-btn" title="Delete bin (assets move to pool root)" onClick={() => { if (window.confirm(`Delete bin "${b.name}"? Assets stay in the pool.`)) store.update('Delete bin', proj => { proj.bins = proj.bins.filter(x => x.id !== b.id); for (const a of proj.media) if (a.binId === b.id) a.binId = null; }); if (binId === b.id) setBinId(null); }}>✕</button>
          </div>
        ))}
      </div>

      {/* ── main area ── */}
      <div className="media-main">
        <div className="panel-header" style={{ gap: 8 }}>
          <input className="input" style={{ maxWidth: 260 }} placeholder="Search media…" value={query} onChange={e => setQuery(e.target.value)} />
          <select className="input" style={{ width: 130 }} value={sort} onChange={e => setSort(e.target.value as SortKey)}>
            <option value="addedAt">Sort: Newest</option>
            <option value="name">Sort: Name</option>
            <option value="duration">Sort: Duration</option>
            <option value="size">Sort: Size</option>
          </select>
          <span style={{ marginLeft: 'auto', fontSize: 10, color: 'var(--text-2)' }}>{state.importing > 0 ? `Importing… (${state.importing})` : `${assets.length} asset(s)`}</span>
          <button className="btn btn-accent btn-sm" onClick={() => fileRef.current?.click()}>Import Media…</button>
          <input ref={fileRef} type="file" multiple accept="video/*,audio/*,image/*,.wav,.mp3,.m4a,.flac,.ogg,.mkv,.mov,.webm,.mp4,.png,.jpg,.jpeg,.webp,.gif,.tif,.tiff,.bmp" style={{ display: 'none' }} onChange={e => { importFiles(e.target.files); e.target.value = ''; }} />
          <input ref={relinkRef} type="file" style={{ display: 'none' }} onChange={e => { const f = e.target.files?.[0]; if (f && relinkTarget.current) void store.relinkAsset(relinkTarget.current, f); relinkTarget.current = null; e.target.value = ''; }} />
        </div>

        <div ref={scrollRef} className={`media-scroll${dropHover ? ' drop-hover' : ''}`}>
          {assets.length === 0 ? (
            <div className="empty-state" style={{ paddingTop: 60 }}>
              {p.media.length === 0 ? <>Drop video, audio and images anywhere in this window to import.<br /><span style={{ fontSize: 11 }}>Thumbnails and waveforms are generated locally.</span></> : 'Nothing matches this filter.'}
            </div>
          ) : (
            <div className="media-grid-virtual" style={{ paddingTop: gridPadTop, paddingBottom: gridPadBottom }}>
              {visibleAssets.map(a => {
                const thumb = thumbs[a.id];
                const isSel = selected.includes(a.id);
                return (
                  <div
                    key={a.id}
                    className={`media-card${isSel ? ' selected' : ''}${a.missing ? ' missing' : ''}`}
                    draggable
                    onDragStart={e => { e.dataTransfer.setData('application/x-vidup-asset', a.id); e.dataTransfer.effectAllowed = 'copy'; }}
                    onClick={e => {
                      if (e.shiftKey) setSelected(prev => [...new Set([...prev, a.id])]);
                      else if (e.metaKey || e.ctrlKey) setSelected(prev => prev.includes(a.id) ? prev.filter(x => x !== a.id) : [...prev, a.id]);
                      else setSelected([a.id]);
                    }}
                    onDoubleClick={() => addAssetToTimeline(a)}
                    onContextMenu={e => openContextMenu(e, assetMenu(a))}
                    title={a.name}
                  >
                    <div className="media-thumb">
                      {thumb ? <img loading="lazy" src={thumb} alt="" draggable={false} /> : <div className="media-thumb-fallback">{a.kind === 'audio' ? '♪' : a.kind === 'image' ? '▧' : '▶'}</div>}
                      {a.favorite && <span className="media-fav">★</span>}
                      {a.missing && <span className="media-missing">MISSING</span>}
                      <span className="media-kind">{a.kind.toUpperCase()}</span>
                    </div>
                    <div className="media-card-name">{a.name}</div>
                    <div className="media-meta">{a.duration > 0 ? formatDuration(a.duration) : 'still'} · {formatBytes(a.size)}{a.fps > 0 ? ` · ${a.fps}fps` : ''}</div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
        <div className="media-status">
          <span>{p.media.length} asset(s) in pool · {bins.length + 1} bin(s){state.missingCount > 0 ? ` · ⚠ ${state.missingCount} missing` : ''}</span>
          {selected.length > 0 && <button className="btn btn-sm" onClick={() => selected.map(id => p.media.find(a => a.id === id)).filter(Boolean).forEach(a => addAssetToTimeline(a!))}>Add {selected.length} to Timeline</button>}
        </div>
      </div>
    </div>
  );
}

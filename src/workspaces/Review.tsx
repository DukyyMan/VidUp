import { useMemo, useState } from 'react';
import { store, useApp } from '../core/store';
import { activeTimeline } from '../core/types';
import { formatTimecode, uid } from '../core/format';
import { seek } from '../engine/playback';

export function ReviewWorkspace() {
  const state = useApp();
  const p = state.project;
  const [author, setAuthor] = useState(() => localStorage.getItem('vidup.reviewAuthor') ?? 'You');
  const [text, setText] = useState('');
  const [unresolvedOnly, setUnresolvedOnly] = useState(false);

  const tl = p ? activeTimeline(p) : null;
  const fps = p?.settings.fps ?? 30;
  const comments = useMemo(() => {
    const list = tl?.comments ?? [];
    return [...list].sort((a, b) => a.time - b.time).filter(c => !unresolvedOnly || !c.resolved);
  }, [tl?.comments, unresolvedOnly]);

  if (!p || !tl) return null;
  const openCount = tl.comments.filter(c => !c.resolved).length;

  const add = () => {
    const trimmed = text.trim();
    if (!trimmed) return;
    localStorage.setItem('vidup.reviewAuthor', author);
    store.update('Add comment', proj => {
      const t = activeTimeline(proj);
      t.comments.push({ id: uid(), time: store.time.current, author: author.trim() || 'You', text: trimmed, createdAt: Date.now(), resolved: false });
    });
    setText('');
    store.toast('Comment added at playhead', 'success');
  };

  const exportReport = (format: 'md' | 'json') => {
    const lines = tl.comments.slice().sort((a, b) => a.time - b.time);
    let blob: Blob;
    if (format === 'json') {
      blob = new Blob([JSON.stringify({ project: p.name, timeline: tl.name, fps, exportedAt: new Date().toISOString(), comments: lines }, null, 2)], { type: 'application/json' });
    } else {
      const md = [
        `# Review Notes — ${p.name}`,
        ``,
        `Timeline: **${tl.name}** · ${fps} fps · exported ${new Date().toLocaleString()}`,
        ``,
        ...lines.map(c => `- **[${formatTimecode(c.time, fps)}]** ${c.resolved ? '✅' : '⬜'} _${c.author}_ — ${c.text}`),
        ``,
        `${openCount} open · ${lines.length - openCount} resolved`,
      ].join('\n');
      blob = new Blob([md], { type: 'text/markdown' });
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${p.name.replace(/[^\w.-]+/g, '_')}_review.${format}`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div className="review-root">
      <div className="panel-header" style={{ justifyContent: 'space-between' }}>
        <span>Review — {tl.name}</span>
        <span style={{ fontSize: 10, color: 'var(--text-2)' }}>{openCount} open · {tl.comments.length - openCount} resolved</span>
      </div>

      {/* composer */}
      <div className="review-composer">
        <input className="input" style={{ maxWidth: 140 }} placeholder="Your name" value={author} onChange={e => setAuthor(e.target.value)} />
        <input className="input" style={{ flex: 1 }} placeholder="Add a comment at the playhead…" value={text}
          onChange={e => setText(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') add(); }} />
        <button className="btn btn-accent btn-sm" onClick={add}>Add @ {formatTimecode(store.time.current, fps)}</button>
      </div>

      {/* filters + export */}
      <div style={{ display: 'flex', gap: 8, padding: '6px 12px', alignItems: 'center' }}>
        <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 10.5, cursor: 'pointer' }}>
          <input type="checkbox" checked={unresolvedOnly} onChange={e => setUnresolvedOnly(e.target.checked)} /> Show unresolved only
        </label>
        <span style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
          <button className="btn btn-sm" onClick={() => exportReport('md')}>Export Notes (.md)</button>
          <button className="btn btn-sm" onClick={() => exportReport('json')}>Export JSON</button>
        </span>
      </div>

      {/* comment list */}
      <div className="review-list">
        {comments.length === 0 && <div className="empty-state" style={{ padding: 40 }}>{tl.comments.length === 0 ? 'No comments yet — scrub the timeline and leave feedback at exact timecodes.' : 'Nothing matches this filter.'}</div>}
        {comments.map(c => (
          <div key={c.id} className={`review-item${c.resolved ? ' resolved' : ''}`}>
            <button className="review-time" title="Seek to this timecode" onClick={() => seek(c.time)}>
              {formatTimecode(c.time, fps)}
            </button>
            <div className="review-body">
              <div className="review-meta"><strong>{c.author}</strong> · {new Date(c.createdAt).toLocaleString()}</div>
              <div className="review-text">{c.text}</div>
            </div>
            <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
              <button className="tl-mini-btn" title="Jump to timecode" onClick={() => seek(c.time)}>→</button>
              <button className={`tl-mini-btn${c.resolved ? ' on' : ''}`} title={c.resolved ? 'Mark unresolved' : 'Mark resolved'} onClick={() => store.update('Resolve comment', proj => { const t = activeTimeline(proj); const m = t.comments.find(x => x.id === c.id); if (m) m.resolved = !m.resolved; })}>✓</button>
              <button className="tl-mini-btn" title="Delete comment" onClick={() => store.update('Delete comment', proj => { const t = activeTimeline(proj); t.comments = t.comments.filter(x => x.id !== c.id); })}>✕</button>
            </div>
          </div>
        ))}
      </div>

      <div className="mixer-foot">
        <span style={{ fontSize: 10, color: 'var(--text-2)' }}>Click a timecode or → to jump there. Comments are stored inside the project file and travel with .vidup exports.</span>
      </div>
    </div>
  );
}


import { useEffect, useMemo, useState } from 'react';
import { buildCommands, type Command } from '../core/commands';

/** Subsequence fuzzy match with light scoring. Returns null when no match. */
function fuzzyScore(query: string, text: string): number | null {
  const q = query.toLowerCase(), t = text.toLowerCase();
  if (!q) return 0;
  let qi = 0, score = 0, lastIdx = -1;
  for (let ti = 0; ti < t.length && qi < q.length; ti++) {
    if (t[ti] === q[qi]) {
      score += lastIdx === ti - 1 ? 3 : 1; // consecutive bonus
      if (ti === 0 || t[ti - 1] === ' ') score += 4; // word-boundary bonus
      lastIdx = ti;
      qi++;
    }
  }
  return qi === q.length ? score : null;
}

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const commands = useMemo(() => buildCommands(), []);
  const results = useMemo(() => {
    if (!query.trim()) return commands;
    return commands
      .map(c => ({ c, s: fuzzyScore(query, `${c.title} ${c.keywords ?? ''} ${c.category}`) }))
      .filter((x): x is { c: Command; s: number } => x.s !== null)
      .sort((a, b) => b.s - a.s)
      .map(x => x.c)
      .slice(0, 60);
  }, [query, commands]);

  useEffect(() => { setQuery(''); setIndex(0); }, [open]);
  useEffect(() => { setIndex(0); }, [query]);

  if (!open) return null;
  const run = (cmd: Command) => { onClose(); cmd.run(); };

  return (
    <div className="palette-backdrop" onMouseDown={onClose}>
      <div className="palette" onMouseDown={e => e.stopPropagation()}>
        <input
          autoFocus
          placeholder="Type a command — e.g. “export”, “gaussian”, “color”…"
          value={query}
          onChange={e => setQuery(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setIndex(i => Math.min(results.length - 1, i + 1)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setIndex(i => Math.max(0, i - 1)); }
            else if (e.key === 'Enter') { e.preventDefault(); const cmd = results[index]; if (cmd) run(cmd); }
            else if (e.key === 'Escape') { onClose(); }
          }}
        />
        <div className="palette-list">
          {results.length === 0 && <div className="palette-empty">No commands match “{query}”.</div>}
          {results.slice(0, 40).map((cmd, i) => (
            <div
              key={cmd.id}
              className={`palette-item${i === index ? ' selected' : ''}`}
              onMouseEnter={() => setIndex(i)}
              onClick={() => run(cmd)}
            >
              <span>{cmd.title}</span>
              {cmd.shortcut && <kbd className="kbd">{cmd.shortcut}</kbd>}
              <span className="cat">{cmd.category}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

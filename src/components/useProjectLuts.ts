import { useEffect, useState } from 'react';
import type { Project } from '../core/types';
import { storage } from '../core/storage';
import type { ParsedLut } from '../core/lut';

/** Loads every LUT referenced anywhere in the project (cached in a Map keyed by id). */
export function useProjectLuts(p: Project | null): Map<string, ParsedLut> {
  const [luts, setLuts] = useState<Map<string, ParsedLut>>(new Map());
  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!p) { setLuts(new Map()); return; }
      const ids = new Set<string>();
      for (const t of p.timelines) for (const clip of t.clips) for (const ef of clip.effects) {
        if (ef.type === 'lut' && typeof ef.params.lutId === 'string' && ef.params.lutId) ids.add(ef.params.lutId);
      }
      const map = new Map<string, ParsedLut>();
      await Promise.all([...ids].map(async id => { const lut = await storage.loadLut(id).catch(() => undefined); if (lut) map.set(id, lut); }));
      if (!cancelled) setLuts(map);
    })();
    return () => { cancelled = true; };
  }, [p]);
  return luts;
}

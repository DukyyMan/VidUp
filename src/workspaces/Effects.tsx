import { useEffect, useMemo, useState } from 'react';
import { store, useApp } from '../core/store';
import { activeTimeline, type EffectInstance } from '../core/types';
import { EFFECT_DEFS, EFFECT_CATEGORIES, EFFECT_DEF_MAP, effectDefaults, searchEffects } from '../core/effects';
import { TRANSITION_DEFS, TRANSITION_CATEGORIES } from '../core/transitions';
import { uid } from '../core/format';

interface EffectPreset { id: string; name: string; effects: Array<Pick<EffectInstance, 'type' | 'enabled' | 'params'>> }
const PRESETS_KEY = 'vidup.effectPresets';
const loadPresets = (): EffectPreset[] => { try { return JSON.parse(localStorage.getItem(PRESETS_KEY) ?? '[]'); } catch { return []; } };
const savePresets = (p: EffectPreset[]) => localStorage.setItem(PRESETS_KEY, JSON.stringify(p));

export function EffectsWorkspace() {
  const state = useApp();
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<string>('All');
  const [favOnly, setFavOnly] = useState(false);
  const [presets, setPresets] = useState<EffectPreset[]>(() => loadPresets());
  const [tab, setTab] = useState<'effects' | 'transitions'>('effects');

  const favorites = state.effectFavorites;
  const filtered = useMemo(() => {
    let list = searchEffects(query);
    if (category !== 'All') list = list.filter(d => d.category === category);
    if (favOnly) list = list.filter(d => favorites.includes(d.type));
    return list;
  }, [query, category, favOnly, favorites]);

  const selectedIds = state.selectedClipIds;
  const applyEffect = (type: string) => {
    if (!selectedIds.length) { store.toast('Select one or more clips first, then click an effect', 'info'); return; }
    store.update('Apply effect', proj => {
      const tl = activeTimeline(proj);
      for (const c of tl.clips) {
        if (!selectedIds.includes(c.id)) continue;
        c.effects.push({ id: uid(), type, enabled: true, params: effectDefaults(type) });
      }
    });
    store.toast(`${EFFECT_DEF_MAP[type]?.name ?? type} applied to ${selectedIds.length} clip(s)`, 'success');
  };
  const applyTransition = (type: string) => {
    if (!selectedIds.length) { store.toast('Select the clip that should transition IN first', 'info'); return; }
    const def = TRANSITION_DEFS.find(t => t.type === type);
    store.update('Apply transition', proj => {
      const tl = activeTimeline(proj);
      for (const c of tl.clips) if (selectedIds.includes(c.id)) c.transitionIn = { type, duration: def?.defaultDuration ?? 1, params: {} };
    });
    store.toast(`${def?.name ?? type} applied — duration editable in the Inspector`, 'success');
  };
  const applyPreset = (preset: EffectPreset) => {
    if (!selectedIds.length) { store.toast('Select clips first', 'info'); return; }
    store.update('Apply preset', proj => {
      const tl = activeTimeline(proj);
      for (const c of tl.clips) {
        if (!selectedIds.includes(c.id)) continue;
        for (const e of preset.effects) c.effects.push({ id: uid(), type: e.type, enabled: e.enabled, params: JSON.parse(JSON.stringify(e.params)) });
      }
    });
    store.toast(`Preset "${preset.name}" applied`, 'success');
  };
  const savePreset = () => {
    const p = store.state.project;
    if (!p) return;
    const sel = activeTimeline(p).clips.find(c => c.id === selectedIds[0]);
    if (!sel) { store.toast('Select the clip whose effect stack you want to save', 'info'); return; }
    if (!sel.effects.length) { store.toast('That clip has no effects to save', 'info'); return; }
    const name = window.prompt('Preset name', `${sel.name} look`);
    if (!name) return;
    const preset: EffectPreset = { id: uid(), name, effects: sel.effects.map(e => ({ type: e.type, enabled: e.enabled, params: JSON.parse(JSON.stringify(e.params)) })) };
    const next = [...presets, preset];
    setPresets(next);
    savePresets(next);
    store.toast('Preset saved locally', 'success');
  };

  return (
    <div className="effects-root">
      <div className="panel-header" style={{ justifyContent: 'space-between' }}>
        <span>Effects Library</span>
        <span style={{ fontSize: 10, color: 'var(--text-2)' }}>{selectedIds.length ? `${selectedIds.length} clip(s) selected — click to apply` : 'Select clips in the timeline first'}</span>
      </div>
      <div className="ws-tabs" style={{ borderBottom: '1px solid var(--border)' }}>
        <button className={`ws-tab${tab === 'effects' ? ' active' : ''}`} onClick={() => setTab('effects')}>Effects</button>
        <button className={`ws-tab${tab === 'transitions' ? ' active' : ''}`} onClick={() => setTab('transitions')}>Transitions</button>
        <button className={`ws-tab${tab === 'effects' && favOnly ? ' active' : ''}`} onClick={() => { setTab('effects'); setFavOnly(v => !v); }}>★ Favorites</button>
      </div>

      {tab === 'effects' && (
        <>
          <div style={{ display: 'flex', gap: 8, padding: '8px 12px', alignItems: 'center' }}>
            <input autoFocus className="input" style={{ maxWidth: 280 }} placeholder="Search effects… (name, category, description)" value={query} onChange={e => setQuery(e.target.value)} />
            <select className="input" style={{ width: 180 }} value={category} onChange={e => setCategory(e.target.value)}>
              <option value="All">All categories</option>
              {EFFECT_CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
            <span style={{ fontSize: 10, color: 'var(--text-2)', marginLeft: 'auto' }}>{filtered.length} effect(s)</span>
          </div>
          <div className="effects-scroll">
            <div className="effects-grid">
              {filtered.map(def => (
                <div key={def.type} className="effect-card">
                  <div className="effect-card-top">
                    <button className={`fav-btn${favorites.includes(def.type) ? ' on' : ''}`} title="Toggle favorite" onClick={() => store.toggleEffectFavorite(def.type)}>★</button>
                    <button className="btn btn-sm" onClick={() => applyEffect(def.type)}>Apply</button>
                  </div>
                  <div className="effect-card-name">{def.name}</div>
                  <div className="effect-card-cat">{def.category}{def.timeBased ? ' · animated' : ''}</div>
                  <div className="effect-card-desc">{def.description}</div>
                </div>
              ))}
              {filtered.length === 0 && <div className="empty-state" style={{ gridColumn: '1 / -1' }}>No effects match “{query}”.</div>}
            </div>

            {/* presets */}
            <div className="ctx-label" style={{ padding: '10px 12px 4px' }}>Your Presets (saved locally)</div>
            <div style={{ display: 'flex', gap: 6, padding: '0 12px 8px', flexWrap: 'wrap', alignItems: 'center' }}>
              <button className="btn btn-sm" onClick={savePreset}>＋ Save selected clip’s stack as Preset</button>
              {presets.length === 0 && <span style={{ fontSize: 10, color: 'var(--text-2)' }}>No presets yet.</span>}
              {presets.map(preset => (
                <span key={preset.id} className="chip preset-chip" title={`${preset.effects.length} effect(s)`}>
                  <button className="preset-apply" onClick={() => applyPreset(preset)}>{preset.name}</button>
                  <button className="preset-delete" title="Delete preset" onClick={() => { const next = presets.filter(p => p.id !== preset.id); setPresets(next); savePresets(next); }}>✕</button>
                </span>
              ))}
            </div>
          </div>
        </>
      )}

      {tab === 'transitions' && (
        <div className="effects-scroll" style={{ paddingTop: 8 }}>
          <div style={{ padding: '0 12px 8px', fontSize: 10.5, color: 'var(--text-2)' }}>Click to apply as an “incoming” transition on the selected clip(s). Adjust duration in the Inspector → Transition In.</div>
          {TRANSITION_CATEGORIES.map(cat => {
            const list = TRANSITION_DEFS.filter(t => t.category === cat);
            if (!list.length) return null;
            return (
              <div key={cat}>
                <div className="ctx-label" style={{ padding: '6px 12px 4px' }}>{cat}</div>
                <div className="effects-grid" style={{ marginBottom: 4 }}>
                  {list.map(t => (
                    <div key={t.type} className="effect-card">
                      <div className="effect-card-top">
                        <span className="effect-card-cat">{t.defaultDuration.toFixed(1)}s default</span>
                        <button className="btn btn-sm" onClick={() => applyTransition(t.type)}>Apply</button>
                      </div>
                      <div className="effect-card-name">{t.name}</div>
                      <div className="effect-card-desc">{t.description}</div>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

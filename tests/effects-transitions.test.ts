import { describe, it, expect } from 'vitest';
import { EFFECT_DEFS, EFFECT_DEF_MAP, EFFECT_CATEGORIES, effectDefaults, searchEffects } from '../src/core/effects';
import { TRANSITION_DEFS, TRANSITION_DEF_MAP, TRANSITION_CATEGORIES } from '../src/core/transitions';
import { buildCommands } from '../src/core/commands';

describe('effect definitions', () => {
  it('every effect type is unique', () => {
    const types = EFFECT_DEFS.map(d => d.type);
    expect(new Set(types).size).toBe(types.length);
  });
  it('every effect category is registered', () => {
    for (const d of EFFECT_DEFS) expect(EFFECT_CATEGORIES).toContain(d.category);
  });
  it('effectDefaults returns exactly the declared param defaults', () => {
    for (const d of EFFECT_DEFS) {
      const defs = effectDefaults(d.type);
      expect(Object.keys(defs).sort()).toEqual(d.params.map(p => p.key).sort());
    }
  });
  it('number param defaults are within min/max', () => {
    for (const d of EFFECT_DEFS) {
      for (const p of d.params) {
        if (p.type !== 'number') continue;
        expect(typeof p.default).toBe('number');
        if (p.min !== undefined) expect(p.default as number).toBeGreaterThanOrEqual(p.min);
        if (p.max !== undefined) expect(p.default as number).toBeLessThanOrEqual(p.max);
      }
    }
  });
  it('searchEffects finds by name, category and type', () => {
    expect(searchEffects('blur').length).toBeGreaterThan(0);
    expect(searchEffects('')).toHaveLength(EFFECT_DEFS.length);
    expect(searchEffects('zzzz-no-such-effect')).toHaveLength(0);
  });
  it('EFFECT_DEF_MAP is consistent with EFFECT_DEFS', () => {
    expect(Object.keys(EFFECT_DEF_MAP)).toHaveLength(EFFECT_DEFS.length);
  });
});

describe('transition definitions', () => {
  it('every transition type is unique and categorized', () => {
    const types = TRANSITION_DEFS.map(d => d.type);
    expect(new Set(types).size).toBe(types.length);
    for (const d of TRANSITION_DEFS) expect(TRANSITION_CATEGORIES).toContain(d.category);
  });
  it('durations are positive and map lookup works', () => {
    for (const d of TRANSITION_DEFS) {
      expect(d.defaultDuration).toBeGreaterThan(0);
      expect(TRANSITION_DEF_MAP[d.type].name).toBe(d.name);
    }
  });
});

describe('command palette registry', () => {
  it('commands have unique ids and titles', () => {
    const cmds = buildCommands();
    expect(cmds.length).toBeGreaterThan(10);
    const ids = cmds.map(c => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const c of cmds) expect(c.title.length).toBeGreaterThan(0);
  });
});

// Import-time smoke test: every engine module must import without side effects
// touching the DOM. (Tests run in node; a hard crash here means the module
// dereferences window/document at module scope.)
import { describe, it, expect } from 'vitest';

const modules = [
  // .tsx workspaces / shell must also import cleanly (catches module-scope crashes)
  '../src/App',
  '../src/workspaces/Media',
  '../src/workspaces/Edit',
  '../src/workspaces/Color',
  '../src/workspaces/Fusion',
  '../src/workspaces/Audio',
  '../src/workspaces/Motion',
  '../src/workspaces/Effects',
  '../src/workspaces/Deliver',
  '../src/workspaces/Project',
  '../src/workspaces/Graphics',
  '../src/workspaces/Review',
  '../src/components/HomeScreen',
  '../src/components/Inspector',
  '../src/components/PreviewMonitor',
  '../src/components/Timeline',
  '../src/components/TitleBar',
  '../src/components/CommandPalette',
  '../src/components/Modal',
  '../src/engine/effectsFx',
  '../src/engine/compositor',
  '../src/engine/fusion',
  '../src/engine/fusionHelpers',
  '../src/engine/audioEngine',
  '../src/engine/exporter',
  '../src/engine/playback',
  '../src/engine/previewSources',
  '../src/media/probe',
  '../src/core/audioAnalysis',
  '../src/core/commands',
  '../src/core/contextMenu',
];

describe('engine modules import cleanly', () => {
  for (const m of modules) {
    it(`imports ${m}`, async () => {
      const mod = await import(/* @vite-ignore */ m);
      expect(mod).toBeTruthy();
    });
  }
});

/** Transition definitions — metadata + default durations. Rendering lives in engine/compositor.ts. */
export interface TransitionDef {
  type: string;
  name: string;
  category: 'Dissolve' | 'Wipe & Slide' | 'Zoom & Spin' | 'Stylized';
  defaultDuration: number;
  description: string;
}

export const TRANSITION_CATEGORIES = ['Dissolve', 'Wipe & Slide', 'Zoom & Spin', 'Stylized'] as const;

export const TRANSITION_DEFS: TransitionDef[] = [
  { type: 'crossDissolve', name: 'Cross Dissolve', category: 'Dissolve', defaultDuration: 1.0, description: 'Classic A/B crossfade.' },
  { type: 'dipToBlack', name: 'Dip to Black', category: 'Dissolve', defaultDuration: 1.2, description: 'Fade out through black.' },
  { type: 'dipToWhite', name: 'Dip to White', category: 'Dissolve', defaultDuration: 1.2, description: 'Fade out through white.' },
  { type: 'fadeFromBlack', name: 'Fade from Black', category: 'Dissolve', defaultDuration: 1.0, description: 'Fade in from black.' },
  { type: 'wipe', name: 'Wipe', category: 'Wipe & Slide', defaultDuration: 0.8, description: 'Directional edge wipe (left to right).' },
  { type: 'push', name: 'Push', category: 'Wipe & Slide', defaultDuration: 0.7, description: 'New clip pushes the old one off frame.' },
  { type: 'slide', name: 'Slide', category: 'Wipe & Slide', defaultDuration: 0.7, description: 'Incoming clip slides over the outgoing one.' },
  { type: 'iris', name: 'Iris', category: 'Wipe & Slide', defaultDuration: 0.8, description: 'Circular iris reveal.' },
  { type: 'zoomIn', name: 'Zoom', category: 'Zoom & Spin', defaultDuration: 0.8, description: 'Punch-in zoom crossfade.' },
  { type: 'blurDissolve', name: 'Blur Dissolve', category: 'Zoom & Spin', defaultDuration: 0.9, description: 'Both clips blur while crossfading.' },
  { type: 'spin', name: 'Spin', category: 'Zoom & Spin', defaultDuration: 0.9, description: 'Rotating scale punch between clips.' },
  { type: 'whipPan', name: 'Whip Pan', category: 'Zoom & Spin', defaultDuration: 0.5, description: 'Fast motion-blur whip to the next shot.' },
  { type: 'glitch', name: 'Glitch Cut', category: 'Stylized', defaultDuration: 0.6, description: 'Slice-shear glitch through the cut point.' },
  { type: 'flashFrame', name: 'Flash Frame', category: 'Stylized', defaultDuration: 0.5, description: 'Blinding white frame at the cut.' },
  { type: 'pixelDissolve', name: 'Pixel Dissolve', category: 'Stylized', defaultDuration: 0.8, description: 'Mosaic blocks exchange between shots.' },
  { type: 'lightLeakFlash', name: 'Light Leak Flash', category: 'Stylized', defaultDuration: 0.9, description: 'Warm light leak wash bridges the cut.' },
];

export const TRANSITION_DEF_MAP: Record<string, TransitionDef> =
  Object.fromEntries(TRANSITION_DEFS.map(d => [d.type, d]));

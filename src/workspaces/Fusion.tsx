import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { store, useApp } from '../core/store';
import { activeTimeline, type FusionGraph, type FusionNode, type FusionEdge } from '../core/types';
import { FUSION_NODE_DEFS, evaluateFusionGraph } from '../engine/fusion';
import { previewProvider } from '../engine/previewSources';
import { renderScene } from '../engine/compositor';
import { useProjectLuts } from '../components/useProjectLuts';
import { uid, clamp } from '../core/format';
import { openContextMenu } from '../core/contextMenu';

const NODE_W = 160;
const HEADER_H = 26;
const PORT_H = 17;
const BODY_PAD = 8;

const CATEGORY_COLORS: Record<string, string> = {
  Input: '#3fa7ff', Color: '#e8b13c', Blur: '#b084f5', Keying: '#4cc26b',
  Transform: '#f070c0', Generator: '#ff5d5d', Output: '#e8e4da', Utility: '#8a919c',
};

function portY(node: FusionNode, portIndex: number) {
  return node.y + HEADER_H + BODY_PAD + portIndex * PORT_H;
}
function nodeHeight(node: FusionNode) {
  const def = FUSION_NODE_DEFS[node.type];
  const ports = Math.max(def?.inputs.length ?? 0, def?.outputs.length ?? 0, 1);
  return HEADER_H + BODY_PAD * 2 + ports * PORT_H;
}
export function FusionWorkspace() {
  const state = useApp();
  const p = state.project;
  const luts = useProjectLuts(p);
  const [graphId, setGraphId] = useState<string | null>(null);
  const [selectedNode, setSelectedNode] = useState<string | null>(null);
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null);
  const [view, setView] = useState({ x: 40, y: 30, zoom: 1 });
  const [wire, setWire] = useState<{ fx: number; fy: number; tx: number; ty: number } | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const previewRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ mode: 'node'; id: string; dx: number; dy: number } | { mode: 'pan'; sx: number; sy: number; vx: number; vy: number } | null>(null);
  const connect = useRef<{ fromNode: string; fromPort: string } | null>(null);
  const frameSig = useRef('');

  const graphs = p?.fusionGraphs ?? [];
  const graph = graphs.find(g => g.id === graphId) ?? graphs[0] ?? null;
  useEffect(() => { if (!graphId && graphs.length) setGraphId(graphs[0].id); }, [graphs, graphId]);

  const selected = graph?.nodes.find(n => n.id === selectedNode) ?? null;

  /* ── graph CRUD ─────────────────────────────────────────── */
  const newGraph = () => {
    store.update('New fusion graph', proj => {
      const g: FusionGraph = { id: uid(), name: `Fusion ${proj.fusionGraphs.length + 1}`, nodes: [], edges: [] };
      const mi: FusionNode = { id: uid(), type: 'mediaInput', name: 'Source', x: 40, y: 120, params: { assetId: '', fit: 'cover' }, bypassed: false };
      const out: FusionNode = { id: uid(), type: 'output', name: 'Output', x: 520, y: 120, params: {}, bypassed: false };
      g.nodes.push(mi, out);
      g.edges.push({ id: uid(), fromNode: mi.id, fromPort: 'out', toNode: out.id, toPort: 'in' });
      proj.fusionGraphs.push(g);
      setGraphId(g.id);
    });
  };
  const deleteGraph = () => {
    if (!graph) return;
    if (!window.confirm(`Delete fusion graph "${graph.name}"? Clips using it keep rendering without the graph.`)) return;
    store.update('Delete fusion graph', proj => {
      proj.fusionGraphs = proj.fusionGraphs.filter(g => g.id !== graph.id);
      for (const tl of proj.timelines) for (const c of tl.clips) if (c.fusionGraphId === graph.id) c.fusionGraphId = null;
    });
    setGraphId(null);
  };
  const patchGraph = useCallback((label: string, fn: (g: FusionGraph) => void) => {
    const gid = graph?.id;
    if (!gid) return;
    store.update(label, proj => {
      const g = proj.fusionGraphs.find(g => g.id === gid);
      if (g) fn(g);
    });
  }, [graph?.id]);

  /* ── canvas rendering ───────────────────────────────────── */
  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d')!;
    const W = canvas.width, H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#0d0f12';
    ctx.fillRect(0, 0, W, H);
    // dot grid
    const step = 28 * view.zoom;
    ctx.fillStyle = 'rgba(255,255,255,0.05)';
    const ox = view.x % step, oy = view.y % step;
    for (let x = ox; x < W; x += step) for (let y = oy; y < H; y += step) ctx.fillRect(x, y, 1.4, 1.4);
    if (!graph) return;
    const sx = (x: number) => x * view.zoom + view.x;
    const sy = (y: number) => y * view.zoom + view.y;

    // edges
    for (const e of graph.edges) {
      const from = graph.nodes.find(n => n.id === e.fromNode);
      const to = graph.nodes.find(n => n.id === e.toNode);
      if (!from || !to) continue;
      const def = FUSION_NODE_DEFS[from.type];
      const fIdx = Math.max(0, def?.outputs.indexOf(e.fromPort) ?? 0);
      const tDef = FUSION_NODE_DEFS[to.type];
      const tIdx = Math.max(0, tDef?.inputs.indexOf(e.toPort) ?? 0);
      const x1 = sx(from.x + NODE_W), y1 = sy(portY(from, fIdx));
      const x2 = sx(to.x), y2 = sy(portY(to, tIdx));
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.bezierCurveTo(x1 + 60 * view.zoom, y1, x2 - 60 * view.zoom, y2, x2, y2);
      ctx.lineWidth = selectedEdge === e.id ? 3 : 2;
      ctx.strokeStyle = selectedEdge === e.id ? '#e8b13c' : 'rgba(232,228,218,0.5)';
      ctx.stroke();
    }
    // wire being dragged
    if (wire) {
      ctx.beginPath();
      ctx.moveTo(sx(wire.fx), sy(wire.fy));
      const mx = (sx(wire.fx) + wire.tx) / 2;
      ctx.bezierCurveTo(mx, sy(wire.fy), mx, wire.ty, wire.tx, wire.ty);
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = '#e8b13c';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.setLineDash([]);
    }
    // nodes
    for (const node of graph.nodes) {
      const def = FUSION_NODE_DEFS[node.type];
      const color = CATEGORY_COLORS[def?.category ?? 'Utility'] ?? '#8a919c';
      const h = nodeHeight(node) * view.zoom;
      const w = NODE_W * view.zoom;
      const x = sx(node.x), y = sy(node.y);
      ctx.save();
      ctx.globalAlpha = node.bypassed ? 0.45 : 1;
      // body
      ctx.beginPath();
      const r = 6 * view.zoom;
      ctx.roundRect(x, y, w, h, r);
      ctx.fillStyle = selectedNode === node.id ? '#23262d' : '#181b20';
      ctx.fill();
      ctx.strokeStyle = selectedNode === node.id ? '#e8b13c' : 'rgba(255,255,255,0.12)';
      ctx.lineWidth = selectedNode === node.id ? 2 : 1;
      ctx.stroke();
      // header
      ctx.save();
      ctx.clip();
      ctx.fillStyle = color + '33';
      ctx.fillRect(x, y, w, HEADER_H * view.zoom);
      ctx.fillStyle = color;
      ctx.fillRect(x, y, 3 * view.zoom, h);
      ctx.restore();
      ctx.fillStyle = '#e8e4da';
      ctx.font = `600 ${10.5 * view.zoom}px Inter, sans-serif`;
      ctx.textBaseline = 'middle';
      ctx.fillText(node.name, x + 8 * view.zoom, y + (HEADER_H / 2) * view.zoom);
      if (node.bypassed) { ctx.fillStyle = '#8a919c'; ctx.font = `${8.5 * view.zoom}px Inter, sans-serif`; ctx.fillText('BYPASSED', x + w - 48 * view.zoom, y + (HEADER_H / 2) * view.zoom); }
      // ports
      const ports = def?.inputs.length ?? 0, outs = def?.outputs.length ?? 0;
      ctx.font = `${8.5 * view.zoom}px Inter, sans-serif`;
      for (let i = 0; i < ports; i++) {
        const py = sy(portY(node, i));
        ctx.beginPath(); ctx.arc(x, py, 5 * view.zoom, 0, Math.PI * 2);
        ctx.fillStyle = '#3fa7ff'; ctx.fill();
        ctx.fillStyle = '#aab3bd';
        ctx.fillText(def!.inputs[i], x + 9 * view.zoom, py);
      }
      for (let i = 0; i < outs; i++) {
        const py = sy(portY(node, i));
        ctx.beginPath(); ctx.arc(x + w, py, 5 * view.zoom, 0, Math.PI * 2);
        ctx.fillStyle = '#e8b13c'; ctx.fill();
        const label = def!.outputs[i];
        const tw = ctx.measureText(label).width;
        ctx.fillStyle = '#aab3bd';
        ctx.fillText(label, x + w - 9 * view.zoom - tw, py);
      }
      ctx.restore();
    }
  }, [graph, view, selectedNode, selectedEdge, wire]);

  useEffect(() => { draw(); }, [draw]);

  // resize canvas to wrapper
  useEffect(() => {
    const wrap = wrapRef.current, canvas = canvasRef.current;
    if (!wrap || !canvas) return;
    const ro = new ResizeObserver(() => {
      canvas.width = Math.max(50, wrap.clientWidth);
      canvas.height = Math.max(50, wrap.clientHeight);
      draw();
    });
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [draw]);

  /* ── pointer interactions ───────────────────────────────── */
  const toWorld = (e: { clientX: number; clientY: number }): [number, number] => {
    const r = canvasRef.current!.getBoundingClientRect();
    const cx = (('clientX' in e ? e.clientX : 0) - r.left);
    const cy = (('clientY' in e ? e.clientY : 0) - r.top);
    return [(cx - view.x) / view.zoom, (cy - view.y) / view.zoom];
  };
  const hitPort = (wx: number, wy: number): { nodeId: string; port: string; kind: 'in' | 'out' } | null => {
    if (!graph) return null;
    for (const node of graph.nodes) {
      const def = FUSION_NODE_DEFS[node.type]; if (!def) continue;
      const h = nodeHeight(node);
      for (let i = 0; i < def.inputs.length; i++) {
        if (Math.hypot(wx - node.x, wy - portY(node, i)) < 9) return { nodeId: node.id, port: def.inputs[i], kind: 'in' };
      }
      for (let i = 0; i < def.outputs.length; i++) {
        if (Math.hypot(wx - (node.x + NODE_W), wy - portY(node, i)) < 9) return { nodeId: node.id, port: def.outputs[i], kind: 'out' };
      }
      void h;
    }
    return null;
  };
  const hitNode = (wx: number, wy: number): FusionNode | null => {
    if (!graph) return null;
    for (let i = graph.nodes.length - 1; i >= 0; i--) {
      const n = graph.nodes[i];
      if (wx >= n.x && wx <= n.x + NODE_W && wy >= n.y && wy <= n.y + nodeHeight(n)) return n;
    }
    return null;
  };
  const hitEdge = (wx: number, wy: number): string | null => {
    if (!graph) return null;
    for (const e of graph.edges) {
      const from = graph.nodes.find(n => n.id === e.fromNode), to = graph.nodes.find(n => n.id === e.toNode);
      if (!from || !to) continue;
      const fd = FUSION_NODE_DEFS[from.type], td = FUSION_NODE_DEFS[to.type];
      const fIdx = Math.max(0, fd?.outputs.indexOf(e.fromPort) ?? 0), tIdx = Math.max(0, td?.inputs.indexOf(e.toPort) ?? 0);
      const x1 = from.x + NODE_W, y1 = portY(from, fIdx), x2 = to.x, y2 = portY(to, tIdx);
      for (let i = 0; i <= 32; i++) {
        const t = i / 32, mt = 1 - t;
        const cx1 = x1 + 60, cx2 = x2 - 60;
        const bx = mt * mt * mt * x1 + 3 * mt * mt * t * cx1 + 3 * mt * t * t * cx2 + t * t * t * x2;
        const by = mt * mt * mt * y1 + 3 * mt * mt * t * y1 + 3 * mt * t * t * y2 + t * t * t * y2;
        if (Math.hypot(wx - bx, wy - by) < 7) return e.id;
      }
    }
    return null;
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!graph) return;
    const [wx, wy] = toWorld(e);
    (e.target as HTMLCanvasElement).setPointerCapture(e.pointerId);
    const port = hitPort(wx, wy);
    if (port && port.kind === 'out') {
      connect.current = { fromNode: port.nodeId, fromPort: port.port };
      setWire({ fx: wx, fy: wy, tx: e.clientX, ty: e.clientY });
      return;
    }
    const node = hitNode(wx, wy);
    if (node) {
      setSelectedNode(node.id);
      setSelectedEdge(null);
      drag.current = { mode: 'node', id: node.id, dx: wx - node.x, dy: wy - node.y };
      return;
    }
    const edgeId = hitEdge(wx, wy);
    if (edgeId) { setSelectedEdge(edgeId); setSelectedNode(null); return; }
    setSelectedNode(null);
    setSelectedEdge(null);
    drag.current = { mode: 'pan', sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y };
  };
  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const [wx, wy] = toWorld(e);
    if (connect.current) {
      setWire({ fx: wx, fy: wy, tx: (e.clientX - (canvasRef.current?.getBoundingClientRect().left ?? 0)), ty: (e.clientY - (canvasRef.current?.getBoundingClientRect().top ?? 0)) });
      return;
    }
    const d = drag.current;
    if (!d) return;
    if (d.mode === 'node') {
      const nodeId = d.id;
      patchGraph('Move node', g => { const n = g.nodes.find(n => n.id === nodeId); if (n) { n.x = Math.round((wx - d.dx) / 4) * 4; n.y = Math.round((wy - d.dy) / 4) * 4; } });
    } else {
      setView(v => ({ ...v, x: d.vx + e.clientX - d.sx, y: d.vy + e.clientY - d.sy }));
    }
  };
  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (connect.current) {
      const [wx, wy] = toWorld(e);
      const port = hitPort(wx, wy);
      if (port && port.kind === 'in' && port.nodeId !== connect.current.fromNode) {
        const from = connect.current;
        patchGraph('Connect nodes', g => {
          g.edges = g.edges.filter(ed => !(ed.toNode === port.nodeId && ed.toPort === port.port)); // one edge per input
          g.edges.push({ id: uid(), fromNode: from.fromNode, fromPort: from.fromPort, toNode: port.nodeId, toPort: port.port });
        });
      }
      connect.current = null;
      setWire(null);
    }
    drag.current = null;
  };
  const onWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const r = canvasRef.current!.getBoundingClientRect();
    const mx = e.clientX - r.left, my = e.clientY - r.top;
    const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
    setView(v => {
      const zoom = clamp(v.zoom * factor, 0.35, 2.5);
      const k = zoom / v.zoom;
      return { zoom, x: mx - (mx - v.x) * k, y: my - (my - v.y) * k };
    });
  };

  // keyboard: delete / bypass
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedNode) { patchGraph('Delete node', g => { g.nodes = g.nodes.filter(n => n.id !== selectedNode); g.edges = g.edges.filter(ed => ed.fromNode !== selectedNode && ed.toNode !== selectedNode); }); setSelectedNode(null); e.preventDefault(); }
        else if (selectedEdge) { patchGraph('Delete edge', g => { g.edges = g.edges.filter(ed => ed.id !== selectedEdge); }); setSelectedEdge(null); e.preventDefault(); }
      } else if ((e.key === 'b' || e.key === 'B') && selectedNode) {
        patchGraph('Toggle bypass', g => { const n = g.nodes.find(n => n.id === selectedNode); if (n) n.bypassed = !n.bypassed; });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedNode, selectedEdge, patchGraph]);

  /* ── live preview ───────────────────────────────────────── */
  useEffect(() => {
    let raf = 0;
    let last = 0;
    const loop = (ts: number) => {
      raf = requestAnimationFrame(loop);
      if (!graph) return;
      if (ts - last < (state.playing ? 200 : 350)) return;
      const sig = `${state.previewTick}:${graph.id}:${JSON.stringify(graph.nodes.map(n => [n.id, n.x, n.y, n.params, n.bypassed]))}:${JSON.stringify(graph.edges)}`;
      if (!state.playing && sig === frameSig.current) return;
      last = ts;
      frameSig.current = sig;
      void renderPreview();
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph, state.playing, state.previewTick, p]);

  const renderPreview = useCallback(async () => {
    const proj = store.state.project;
    const canvas = previewRef.current;
    if (!proj || !canvas || !graph) return;
    const w = 360, h = Math.max(2, Math.round(360 * (proj.settings.height / proj.settings.width)));
    canvas.width = w; canvas.height = h;
    const tl = activeTimeline(proj);
    try {
      const ok = await evaluateFusionGraph(graph, canvas, {
        width: w, height: h,
        time: store.time.current,
        frameIndex: Math.floor(store.time.current * (proj.settings.fps || 30)),
        clipId: 'fusion-preview',
        resolveMedia: async (assetId, time) => {
          if (!assetId) {
            // empty assetId = use the first clip under the playhead as the source layer
            const src = tl.clips.find(c => c.start <= store.time.current && c.start + c.duration > store.time.current);
            if (src?.assetId) return previewProvider.getFrame(src.assetId, time, src.id);
            const tmp = document.createElement('canvas');
            tmp.width = w; tmp.height = h;
            await renderScene(tmp, proj, tl, { width: w, height: h, time: store.time.current, frameRate: proj.settings.fps || 30, frameIndex: Math.floor(store.time.current * (proj.settings.fps || 30)), lutProvider: id => luts.get(id), fusionGraphs: new Map() }, previewProvider);
            return tmp;
          }
          return previewProvider.getFrame(assetId, time, `fusion-${assetId}`);
        },
      });
      setPreviewError(ok ? null : 'Graph has no Output node — nothing to render.');
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : String(err));
    }
  }, [graph, luts]);

  if (!p) return null;

  const categories = useMemo(() => {
    const byCat = new Map<string, [string, typeof FUSION_NODE_DEFS[string]][]>();
    for (const [type, def] of Object.entries(FUSION_NODE_DEFS)) {
      if (!byCat.has(def.category)) byCat.set(def.category, []);
      byCat.get(def.category)!.push([type, def]);
    }
    return [...byCat.entries()];
  }, []);

  return (
    <div className="fusion-root">
      {/* graph list + palette */}
      <div className="fusion-side">
        <div className="panel-header" style={{ justifyContent: 'space-between' }}>
          <span>Graphs</span>
          <button className="tl-mini-btn" title="New graph" onClick={newGraph}>＋</button>
        </div>
        <div className="fusion-graphs">
          {graphs.length === 0 && <div className="empty-state" style={{ padding: 16, fontSize: 11 }}>No fusion graphs yet.</div>}
          {graphs.map(g => (
            <div key={g.id} className={`fusion-graph-item${graph?.id === g.id ? ' active' : ''}`} onClick={() => { setGraphId(g.id); setSelectedNode(null); setSelectedEdge(null); }}>
              <span className="fusion-graph-name" onDoubleClick={() => { const name = window.prompt('Rename graph', g.name); if (name) store.update('Rename graph', proj => { const x = proj.fusionGraphs.find(x => x.id === g.id); if (x) x.name = name; }); }}>{g.name}</span>
              <button className="tl-mini-btn" title="Delete graph" onClick={deleteGraph}>✕</button>
            </div>
          ))}
        </div>
        <div className="panel-header">Add Node</div>
        <div className="fusion-palette">
          {categories.map(([cat, defs]) => (
            <div key={cat}>
              <div className="ctx-label" style={{ padding: '4px 8px 2px' }}>{cat}</div>
              {defs.map(([type, def]) => (
                <button
                  key={type}
                  className="media-bin"
                  onClick={() => patchGraph('Add node', g => {
                    g.nodes.push({ id: uid(), type, name: def.name, x: 200 + Math.random() * 120, y: 60 + Math.random() * 160, params: Object.fromEntries(def.params.map(pr => [pr.key, pr.default])), bypassed: false });
                  })}
                >
                  <span style={{ color: CATEGORY_COLORS[cat] ?? '#8a919c' }}>●</span> {def.name}
                </button>
              ))}
            </div>
          ))}
        </div>
      </div>

      {/* node canvas */}
      <div className="fusion-canvas-wrap" ref={wrapRef}>
        {!graph ? (
          <div className="empty-state" style={{ margin: 'auto' }}>Create a graph to start compositing — drag from an output port to an input port to connect.</div>
        ) : (
          <canvas
            ref={canvasRef}
            className="fusion-canvas"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onWheel={onWheel}
            onContextMenu={e => {
              e.preventDefault();
              const [wx, wy] = toWorld(e);
              const node = hitNode(wx, wy);
              if (node) openContextMenu(e, [
                { label: node.bypassed ? 'Enable Node' : 'Bypass Node', shortcut: 'B', onClick: () => patchGraph('Toggle bypass', g => { const n = g.nodes.find(n => n.id === node.id); if (n) n.bypassed = !n.bypassed; }) },
                { label: 'Duplicate Node', onClick: () => patchGraph('Duplicate node', g => { const src = g.nodes.find(n => n.id === node.id); if (src) g.nodes.push({ ...JSON.parse(JSON.stringify(src)), id: uid(), x: src.x + 40, y: src.y + 40 }); }) },
                { separator: true },
                { label: 'Delete Node', danger: true, shortcut: 'Del', onClick: () => { patchGraph('Delete node', g => { g.nodes = g.nodes.filter(n => n.id !== node.id); g.edges = g.edges.filter(ed => ed.fromNode !== node.id && ed.toNode !== node.id); }); } },
              ]);
            }}
          />
        )}
        <div className="fusion-hint">Wheel: zoom · Drag empty: pan · Del: remove selected · B: bypass node</div>
      </div>

      {/* params + preview + assign */}
      <div className="fusion-inspector">
        <div className="panel-header">Preview</div>
        <div className="fusion-preview-wrap">
          <canvas ref={previewRef} className="fusion-preview" />
          {previewError && <div className="fusion-preview-error">{previewError}</div>}
        </div>
        <div className="panel-header" style={{ justifyContent: 'space-between' }}>
          <span>{selected ? `Node — ${selected.name}` : 'Node'}</span>
          {selected && <button className="tl-mini-btn" title={selected.bypassed ? 'Enable' : 'Bypass'} onClick={() => patchGraph('Toggle bypass', g => { const n = g.nodes.find(n => n.id === selected.id); if (n) n.bypassed = !n.bypassed; })}>{selected.bypassed ? '▶' : '⏸'}</button>}
        </div>
        <div className="fusion-params">
          {!selected && <div className="empty-state" style={{ padding: 14, fontSize: 11 }}>Select a node to edit its parameters.</div>}
          {selected && (FUSION_NODE_DEFS[selected.type]?.params ?? []).map(param => (
            <NodeParam
              key={param.key}
              label={param.label}
              type={param.type}
              value={selected.params[param.key]}
              min={param.min} max={param.max} step={param.step}
              options={param.options}
              assets={p.media}
              isAssetParam={selected.type === 'mediaInput' && param.key === 'assetId'}
              onChange={v => patchGraph('Edit node param', g => { const n = g.nodes.find(n => n.id === selected.id); if (n) n.params[param.key] = v; })}
            />
          ))}
        </div>
        <div className="divider" />
        <div className="panel-header">Use in Timeline</div>
        <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <button
            className="btn btn-accent"
            disabled={state.selectedClipIds.length !== 1 || !graph}
            onClick={() => {
              const clipId = state.selectedClipIds[0];
              if (!clipId || !graph) return;
              store.update('Assign fusion graph', proj => {
                const t = activeTimeline(proj);
                const c = t.clips.find(c => c.id === clipId);
                if (c) c.fusionGraphId = graph.id;
              });
              store.toast('Fusion graph assigned — it processes the clip in preview and export', 'success');
            }}
          >
            Assign to Selected Clip
          </button>
          <button
            className="btn"
            disabled={state.selectedClipIds.length !== 1}
            onClick={() => {
              const clipId = state.selectedClipIds[0];
              store.update('Detach fusion graph', proj => {
                const t = activeTimeline(proj);
                const c = t.clips.find(c => c.id === clipId);
                if (c) c.fusionGraphId = null;
              });
            }}
          >
            Detach from Selected Clip
          </button>
          <div style={{ fontSize: 9.5, color: 'var(--text-2)', lineHeight: 1.5 }}>
            The graph renders on every frame between the clip's effects and its masks — drag from Media Input to Output with processing nodes in between to composite.
          </div>
        </div>
      </div>
    </div>
  );
}

function NodeParam({ label, type, value, min, max, step, options, assets, isAssetParam, onChange }: {
  label: string;
  type: 'number' | 'select' | 'boolean' | 'color' | 'string';
  value: number | string | boolean | undefined;
  min?: number; max?: number; step?: number;
  options?: { value: string; label: string }[];
  assets: { id: string; name: string }[];
  isAssetParam: boolean;
  onChange: (v: number | string | boolean) => void;
}) {
  if (isAssetParam) {
    return (
      <label className="field" style={{ padding: '2px 10px' }}>{label}
        <select className="input" value={String(value ?? '')} onChange={e => onChange(e.target.value)}>
          <option value="">(Clip source — the layer this clip renders)</option>
          {assets.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      </label>
    );
  }
  switch (type) {
    case 'number': {
      const num = Number(value ?? 0);
      return (
        <div className="slider-row" style={{ gridTemplateColumns: '82px 1fr 48px', padding: '1px 10px' }}>
          <span className="lbl" title={label}>{label}</span>
          <input type="range" className="ux" min={min ?? 0} max={max ?? 100} step={step ?? 1} value={num} onChange={e => onChange(Number(e.target.value))} />
          <input className="input" type="number" min={min} max={max} step={step} style={{ height: 20, fontSize: 10, textAlign: 'right' }} value={num} onChange={e => onChange(Number(e.target.value) || 0)} />
        </div>
      );
    }
    case 'boolean':
      return <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 11, padding: '2px 10px' }}><input type="checkbox" checked={Boolean(value)} onChange={e => onChange(e.target.checked)} />{label}</label>;
    case 'select':
      return (
        <label className="field" style={{ padding: '1px 10px' }}>{label}
          <select className="input" value={String(value ?? '')} onChange={e => onChange(e.target.value)}>
            {options?.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </label>
      );
    case 'color':
      return (
        <label className="field" style={{ padding: '1px 10px' }}>{label}
          <input type="color" className="input" style={{ height: 24, padding: 2 }} value={String(value ?? '#ffffff')} onChange={e => onChange(e.target.value)} />
        </label>
      );
    case 'string':
      return (
        <label className="field" style={{ padding: '1px 10px' }}>{label}
          <input className="input" value={String(value ?? '')} onChange={e => onChange(e.target.value)} />
        </label>
      );
    default:
      return null;
  }
}

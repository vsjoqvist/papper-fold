// ─────────────────────────────────────────────────────────────────────────────
// Paper Fold & Cut — interactive editor
// All coordinates are in millimetres (mm). The SVG viewport group is
// transformed so that 1 SVG user-unit = 1 mm, scaled/translated for zoom+pan.
// ─────────────────────────────────────────────────────────────────────────────

const NS = 'http://www.w3.org/2000/svg';

// ─── Paper sizes (portrait: [width mm, height mm]) ───────────────────────────
const PAPER = {
  a4:     [210,   297],
  a3:     [297,   420],
  a5:     [148,   210],
  letter: [215.9, 279.4],
  legal:  [215.9, 355.6],
};

// ─── State ───────────────────────────────────────────────────────────────────
const state = {
  tool:        'draw',      // 'select' | 'draw'
  paperSize:   'a4',        // key into PAPER
  orientation: 'portrait',  // 'portrait' | 'landscape'

  zoom: 1,
  panX: 0,
  panY: 0,

  showGrid:    true,
  snapToGrid:  true,
  gridSize:    5,           // mm — snap granularity

  polygons: [],             // [{ id, name, vertices:[{x,y}], closed }]
  nextId:   1,

  drawing: {
    active:   false,
    vertices: [],           // placed vertices of in-progress polygon
  },

  hover: null,              // { polyIdx, vertexIdx } | null
  selection: null,          // { polyIdx, vertexIdx } | null
  drag: null,               // { polyIdx, vertexIdx, origX, origY } | null
  panDrag: null,            // { startX, startY, startPanX, startPanY } | null

  mouse: { x: 0, y: 0 },   // current mouse in mm
  snap:  { x: 0, y: 0 },   // current snap point in mm
  snapActive: false,

  crossings: [],            // [[polyI, edgeI, polyJ, edgeJ], …]
  foldLines: [],            // [{x1,y1,x2,y2,kind}]

  history: [],
  histIndex: -1,

  wasm: null,
};

// ─── WASM loading ─────────────────────────────────────────────────────────────
async function loadWasm() {
  try {
    const mod = await import('./pkg/papper_fold.js');
    await mod.default();
    state.wasm = mod;
    console.info('WASM loaded');
  } catch {
    console.warn('WASM not available — using JS geometry fallback');
    state.wasm = null;
  }
}

// ─── Geometry — JS fallback (mirrors Rust) ────────────────────────────────────
function jsSegmentsCross(a1x, a1y, a2x, a2y, b1x, b1y, b2x, b2y) {
  const EPS = 1e-10;
  const d2 = (ax, ay, bx, by) => (ax-bx)**2+(ay-by)**2;
  if (d2(a1x,a1y,b1x,b1y)<EPS || d2(a1x,a1y,b2x,b2y)<EPS ||
      d2(a2x,a2y,b1x,b1y)<EPS || d2(a2x,a2y,b2x,b2y)<EPS) return false;
  const cross = (ox,oy,ax,ay,bx,by) => (ax-ox)*(by-oy)-(ay-oy)*(bx-ox);
  const d1 = cross(b1x,b1y,b2x,b2y,a1x,a1y);
  const d2_ = cross(b1x,b1y,b2x,b2y,a2x,a2y);
  const d3 = cross(a1x,a1y,a2x,a2y,b1x,b1y);
  const d4 = cross(a1x,a1y,a2x,a2y,b2x,b2y);
  return ((d1>0&&d2_<0)||(d1<0&&d2_>0)) && ((d3>0&&d4<0)||(d3<0&&d4>0));
}

function segmentsCross(a1x, a1y, a2x, a2y, b1x, b1y, b2x, b2y) {
  if (state.wasm) {
    return state.wasm.segments_cross(a1x, a1y, a2x, a2y, b1x, b1y, b2x, b2y);
  }
  return jsSegmentsCross(a1x, a1y, a2x, a2y, b1x, b1y, b2x, b2y);
}

function validateAll() {
  const polys = state.polygons.filter(p => p.closed && p.vertices.length >= 3);
  if (polys.length === 0) { state.crossings = []; return; }

  if (state.wasm) {
    // Build flat arrays for WASM
    const pts = [];
    const sizes = [];
    for (const p of polys) {
      for (const v of p.vertices) { pts.push(v.x, v.y); }
      sizes.push(p.vertices.length);
    }
    const flat = new Float64Array(pts);
    const szArr = new Uint32Array(sizes);
    const result = JSON.parse(state.wasm.validate_polygons(flat, szArr));
    state.crossings = result.crossings ?? [];
  } else {
    // JS fallback
    state.crossings = jsFindCrossings(polys);
  }
}

function jsFindCrossings(polys) {
  // Collect all edges with poly index and edge index
  const edges = [];
  polys.forEach((poly, pi) => {
    const n = poly.vertices.length;
    for (let ei = 0; ei < n; ei++) {
      const a = poly.vertices[ei];
      const b = poly.vertices[(ei+1) % n];
      edges.push({ pi, ei, ax: a.x, ay: a.y, bx: b.x, by: b.y });
    }
  });
  const crossings = [];
  for (let i = 0; i < edges.length; i++) {
    for (let j = i+1; j < edges.length; j++) {
      const e1 = edges[i], e2 = edges[j];
      // Skip adjacent edges in the same polygon
      if (e1.pi === e2.pi) {
        const n = polys[e1.pi].vertices.length;
        const diff = Math.abs(e1.ei - e2.ei);
        if (diff === 1 || diff === n-1) continue;
      }
      if (jsSegmentsCross(e1.ax, e1.ay, e1.bx, e1.by,
                          e2.ax, e2.ay, e2.bx, e2.by)) {
        crossings.push([e1.pi, e1.ei, e2.pi, e2.ei]);
      }
    }
  }
  return crossings;
}

// ─── Snap ─────────────────────────────────────────────────────────────────────
function snapPoint(x, y) {
  if (!state.snapToGrid) return { x, y };
  const g = state.gridSize;
  return { x: Math.round(x / g) * g, y: Math.round(y / g) * g };
}

function nearestVertex(x, y, excludePolyIdx = -1, excludeVtxIdx = -1) {
  const SNAP_PX = 12; // screen pixels
  const threshMm = SNAP_PX / state.zoom;
  let best = null, bestD = Infinity;
  state.polygons.forEach((poly, pi) => {
    poly.vertices.forEach((v, vi) => {
      if (pi === excludePolyIdx && vi === excludeVtxIdx) return;
      const d = Math.hypot(v.x - x, v.y - y);
      if (d < threshMm && d < bestD) { best = { x: v.x, y: v.y, pi, vi }; bestD = d; }
    });
  });
  return best;
}

function resolveSnap(x, y) {
  // First try snapping to an existing vertex, then to grid
  const vtx = nearestVertex(x, y);
  if (vtx) return { x: vtx.x, y: vtx.y };
  return snapPoint(x, y);
}

// ─── History ──────────────────────────────────────────────────────────────────
function saveHistory() {
  const snapshot = JSON.stringify(state.polygons);
  // Truncate redo history
  state.history = state.history.slice(0, state.histIndex + 1);
  state.history.push(snapshot);
  if (state.history.length > 60) state.history.shift();
  state.histIndex = state.history.length - 1;
  updateUndoRedo();
}

function undo() {
  if (state.histIndex <= 0) return;
  state.histIndex--;
  state.polygons = JSON.parse(state.history[state.histIndex]);
  validateAll();
  render();
  updateUndoRedo();
  updateStatusBar();
  updateShapesPanel();
}

function redo() {
  if (state.histIndex >= state.history.length - 1) return;
  state.histIndex++;
  state.polygons = JSON.parse(state.history[state.histIndex]);
  validateAll();
  render();
  updateUndoRedo();
  updateStatusBar();
  updateShapesPanel();
}

// ─── Paper helpers ────────────────────────────────────────────────────────────
function getPaperDims() {
  const [w, h] = PAPER[state.paperSize];
  return state.orientation === 'portrait' ? [w, h] : [h, w];
}

function fitToView() {
  const cvs = document.getElementById('canvas');
  const rect = cvs.getBoundingClientRect();
  const [pw, ph] = getPaperDims();
  const MARGIN = 48;
  const zoom = Math.min((rect.width - 2*MARGIN) / pw, (rect.height - 2*MARGIN) / ph);
  state.zoom = Math.round(zoom * 20) / 20; // snap to nearest 0.05
  state.panX = (rect.width  - pw * state.zoom) / 2;
  state.panY = (rect.height - ph * state.zoom) / 2;
}

// ─── Viewport ─────────────────────────────────────────────────────────────────
function updateViewport() {
  const vp = document.getElementById('viewport');
  vp.setAttribute('transform', `translate(${state.panX},${state.panY}) scale(${state.zoom})`);
  document.getElementById('zoom-label').textContent =
    Math.round(state.zoom * 100) + '%';
}

function updatePaperDom() {
  const [pw, ph] = getPaperDims();
  ['paper-bg', 'paper-grid'].forEach(id => {
    const el = document.getElementById(id);
    el.setAttribute('width',  pw);
    el.setAttribute('height', ph);
  });
  const clip = document.getElementById('paper-clip-rect');
  clip.setAttribute('width',  pw);
  clip.setAttribute('height', ph);
  // Update grid pattern offset when paper changes
}

// ─── Coordinate transform ─────────────────────────────────────────────────────
function clientToMm(clientX, clientY) {
  const cvs = document.getElementById('canvas');
  const rect = cvs.getBoundingClientRect();
  return {
    x: (clientX - rect.left - state.panX) / state.zoom,
    y: (clientY - rect.top  - state.panY) / state.zoom,
  };
}

// ─── Rendering ────────────────────────────────────────────────────────────────

const VR = 3.5;  // vertex radius in screen-px (we scale it by 1/zoom)
function vr() { return VR / state.zoom; }

function render() {
  updateViewport();
  renderPolygons();
  renderInProgress();
  renderFoldLines();
  renderSnapIndicator();
}

// ── Polygon layer ──────────────────────────────────────────────────────────────
function renderPolygons() {
  const layer = document.getElementById('polygons-layer');
  layer.innerHTML = '';

  state.polygons.forEach((poly, pi) => {
    if (poly.vertices.length === 0) return;

    const hasCrossing = state.crossings.some(c => c[0]===pi || c[2]===pi);
    const isSel = state.selection?.polyIdx === pi && state.selection?.vertexIdx == null;

    const g = svgEl('g');
    g.dataset.polyIdx = pi;

    // ── Filled area (closed polygon) ──
    if (poly.closed && poly.vertices.length >= 3) {
      const d = poly.vertices.map((v,i) => `${i===0?'M':'L'}${v.x},${v.y}`).join(' ') + ' Z';
      const path = svgEl('path');
      path.setAttribute('d', d);
      path.setAttribute('fill', hasCrossing ? 'rgba(184,64,64,0.08)' : 'rgba(196,97,42,0.07)');
      path.setAttribute('stroke', hasCrossing ? '#B84040' : (isSel ? '#C4612A' : '#8B7B6B'));
      path.setAttribute('stroke-width', (isSel ? 1.4 : 1) / state.zoom);
      path.setAttribute('stroke-linejoin', 'round');
      path.style.cursor = 'pointer';
      path.dataset.polyIdx = pi;
      path.classList.add('poly-body');
      g.appendChild(path);
    }

    // ── Edges (open or drawing a non-closed polygon) ──
    if (!poly.closed || poly.vertices.length < 3) {
      for (let i = 0; i < poly.vertices.length - 1; i++) {
        const a = poly.vertices[i], b = poly.vertices[i+1];
        const edgeHasCrossing = state.crossings.some(
          c => (c[0]===pi&&c[1]===i) || (c[2]===pi&&c[3]===i)
        );
        const line = svgEl('line');
        line.setAttribute('x1', a.x); line.setAttribute('y1', a.y);
        line.setAttribute('x2', b.x); line.setAttribute('y2', b.y);
        line.setAttribute('stroke', edgeHasCrossing ? '#B84040' : '#8B7B6B');
        line.setAttribute('stroke-width', 1 / state.zoom);
        line.setAttribute('stroke-linecap', 'round');
        g.appendChild(line);
      }
    } else {
      // Highlight individual crossing edges
      state.crossings.forEach(([cpi, cei]) => {
        if (cpi !== pi) return;
        const a = poly.vertices[cei];
        const b = poly.vertices[(cei+1) % poly.vertices.length];
        const line = svgEl('line');
        line.setAttribute('x1', a.x); line.setAttribute('y1', a.y);
        line.setAttribute('x2', b.x); line.setAttribute('y2', b.y);
        line.setAttribute('stroke', '#B84040');
        line.setAttribute('stroke-width', 1.6 / state.zoom);
        line.setAttribute('stroke-linecap', 'round');
        g.appendChild(line);
      });
    }

    // ── Vertices ──
    poly.vertices.forEach((v, vi) => {
      const isSv = state.selection?.polyIdx===pi && state.selection?.vertexIdx===vi;
      const isHv = state.hover?.polyIdx===pi && state.hover?.vertexIdx===vi;

      const r = (isSv || isHv ? VR + 1.5 : VR) / state.zoom;

      const circle = svgEl('circle');
      circle.setAttribute('cx', v.x);
      circle.setAttribute('cy', v.y);
      circle.setAttribute('r', r);
      circle.setAttribute('fill', isSv ? '#C4612A' : '#fff');
      circle.setAttribute('stroke', isSv ? '#8B3A1A' : '#C4612A');
      circle.setAttribute('stroke-width', (isSv ? 2 : 1.5) / state.zoom);
      circle.style.cursor = 'move';
      circle.dataset.polyIdx = pi;
      circle.dataset.vtxIdx  = vi;
      circle.classList.add('vertex');
      g.appendChild(circle);
    });

    layer.appendChild(g);
  });
}

// ── In-progress drawing layer ─────────────────────────────────────────────────
function renderInProgress() {
  const layer = document.getElementById('in-progress-layer');
  layer.innerHTML = '';
  if (!state.drawing.active) return;

  const verts = state.drawing.vertices;
  const snap  = state.snap;
  const CLOSE_THRESH = 8 / state.zoom;

  // Distance to first vertex (check if we're about to close)
  const nearFirst = verts.length >= 3 &&
    Math.hypot(snap.x - verts[0].x, snap.y - verts[0].y) < CLOSE_THRESH;

  // Edges between placed vertices
  for (let i = 0; i < verts.length - 1; i++) {
    const a = verts[i], b = verts[i+1];
    const line = svgEl('line');
    line.setAttribute('x1', a.x); line.setAttribute('y1', a.y);
    line.setAttribute('x2', b.x); line.setAttribute('y2', b.y);
    line.setAttribute('stroke', '#C4612A');
    line.setAttribute('stroke-width', 1.4 / state.zoom);
    line.setAttribute('stroke-linecap', 'round');
    layer.appendChild(line);
  }

  // Ghost edge from last vertex to cursor
  if (verts.length > 0) {
    const last = verts[verts.length - 1];
    const tx = nearFirst ? verts[0].x : snap.x;
    const ty = nearFirst ? verts[0].y : snap.y;

    // Check if ghost edge would cross any existing edge
    const wouldCross = ghostWouldCross(last.x, last.y, snap.x, snap.y) ||
                       (nearFirst && verts.length >= 3 &&
                        ghostWouldCross(snap.x, snap.y, verts[0].x, verts[0].y));

    const line = svgEl('line');
    line.setAttribute('x1', last.x); line.setAttribute('y1', last.y);
    line.setAttribute('x2', tx);     line.setAttribute('y2', ty);
    line.setAttribute('stroke', wouldCross ? '#B84040' : (nearFirst ? '#C4612A' : '#C4612A'));
    line.setAttribute('stroke-width', (nearFirst ? 1.4 : 1) / state.zoom);
    line.setAttribute('stroke-dasharray', nearFirst ? 'none' : `${3/state.zoom},${2/state.zoom}`);
    line.setAttribute('stroke-linecap', 'round');
    line.setAttribute('opacity', nearFirst ? '1' : '0.6');
    layer.appendChild(line);
  }

  // Closing hint: ghost fill
  if (nearFirst && verts.length >= 3) {
    const d = verts.map((v,i) => `${i===0?'M':'L'}${v.x},${v.y}`).join(' ') + ' Z';
    const fill = svgEl('path');
    fill.setAttribute('d', d);
    fill.setAttribute('fill', 'rgba(196,97,42,0.06)');
    fill.setAttribute('stroke', 'none');
    layer.insertBefore(fill, layer.firstChild);
  }

  // Placed vertices
  verts.forEach((v, vi) => {
    const isFirst = vi === 0;
    const r = vr();

    if (isFirst && verts.length >= 3) {
      // Animated ring for "click to close" hint
      const ring = svgEl('circle');
      ring.setAttribute('cx', v.x); ring.setAttribute('cy', v.y);
      ring.setAttribute('r', r * 1.8);
      ring.setAttribute('fill', 'none');
      ring.setAttribute('stroke', '#C4612A');
      ring.setAttribute('stroke-width', 0.8 / state.zoom);
      ring.setAttribute('opacity', nearFirst ? '0.9' : '0.35');
      layer.appendChild(ring);
    }

    const circle = svgEl('circle');
    circle.setAttribute('cx', v.x); circle.setAttribute('cy', v.y);
    circle.setAttribute('r', r);
    circle.setAttribute('fill', '#C4612A');
    circle.setAttribute('stroke', '#8B3A1A');
    circle.setAttribute('stroke-width', 1.5 / state.zoom);
    layer.appendChild(circle);
  });
}

function ghostWouldCross(x1, y1, x2, y2) {
  const verts = state.drawing.vertices;
  // Check against existing closed polygons
  for (const poly of state.polygons.filter(p => p.closed)) {
    const n = poly.vertices.length;
    for (let i = 0; i < n; i++) {
      const a = poly.vertices[i], b = poly.vertices[(i+1)%n];
      if (jsSegmentsCross(x1, y1, x2, y2, a.x, a.y, b.x, b.y)) return true;
    }
  }
  // Check against already-drawn edges of this in-progress polygon
  // (skip the last edge that shares the start point)
  for (let i = 0; i < verts.length - 2; i++) {
    const a = verts[i], b = verts[i+1];
    if (jsSegmentsCross(x1, y1, x2, y2, a.x, a.y, b.x, b.y)) return true;
  }
  return false;
}

// ── Fold lines layer ──────────────────────────────────────────────────────────
function renderFoldLines() {
  const layer = document.getElementById('folds-layer');
  layer.innerHTML = '';
  for (const fl of state.foldLines) {
    const line = svgEl('line');
    line.setAttribute('x1', fl.x1); line.setAttribute('y1', fl.y1);
    line.setAttribute('x2', fl.x2); line.setAttribute('y2', fl.y2);
    line.classList.add(fl.kind === 'mountain' ? 'fold-mountain' : 'fold-valley');
    layer.appendChild(line);
  }
}

// ── Snap indicator ────────────────────────────────────────────────────────────
function renderSnapIndicator() {
  const el = document.getElementById('snap-indicator');
  if (!state.snapActive || !state.drawing.active) {
    el.setAttribute('display', 'none');
    return;
  }
  el.setAttribute('display', '');
  el.setAttribute('transform', `translate(${state.snap.x},${state.snap.y})`);
  // Scale the indicator lines so they stay 4 screen-pixels
  const s = 4 / state.zoom;
  document.getElementById('snap-h').setAttribute('x1', -s);
  document.getElementById('snap-h').setAttribute('x2',  s);
  document.getElementById('snap-v').setAttribute('y1', -s);
  document.getElementById('snap-v').setAttribute('y2',  s);
}

// ─── SVG helper ───────────────────────────────────────────────────────────────
function svgEl(tag) { return document.createElementNS(NS, tag); }

// ─── Tools ───────────────────────────────────────────────────────────────────

function setTool(tool) {
  if (state.tool === 'draw' && tool !== 'draw') cancelDraw();
  state.tool = tool;
  document.getElementById('tool-select').classList.toggle('active', tool==='select');
  document.getElementById('tool-draw').classList.toggle('active',   tool==='draw');
  const cvs = document.getElementById('canvas');
  cvs.className = tool === 'draw' ? 'cursor-draw' : 'cursor-select';
  updateHint();
}

function cancelDraw() {
  state.drawing.active   = false;
  state.drawing.vertices = [];
  renderInProgress();
}

function closeDraw() {
  const verts = state.drawing.vertices;
  if (verts.length < 3) { cancelDraw(); return; }
  saveHistory();
  const id = state.nextId++;
  state.polygons.push({
    id,
    name: `Shape ${id}`,
    vertices: verts.map(v => ({...v})),
    closed: true,
  });
  cancelDraw();
  validateAll();
  render();
  updateShapesPanel();
  updateStatusBar();
}

// ─── Mouse Events ─────────────────────────────────────────────────────────────

function handlePointerMove(e) {
  const mm = clientToMm(e.clientX, e.clientY);
  state.mouse = mm;

  // ── Pan drag ──
  if (state.panDrag) {
    const dx = e.clientX - state.panDrag.startX;
    const dy = e.clientY - state.panDrag.startY;
    state.panX = state.panDrag.startPanX + dx;
    state.panY = state.panDrag.startPanY + dy;
    updateViewport();
    return;
  }

  // ── Vertex drag (select mode) ──
  if (state.drag) {
    const { polyIdx, vtxIdx } = state.drag;
    const snapped = resolveSnap(mm.x, mm.y);
    state.polygons[polyIdx].vertices[vtxIdx] = { x: snapped.x, y: snapped.y };
    state.snap = snapped;
    state.snapActive = true;
    validateAll();
    render();
    updateStatusBar();
    return;
  }

  // Compute snap point
  const snapped = resolveSnap(mm.x, mm.y);
  state.snap = snapped;
  state.snapActive = true;
  updateCoords();

  if (state.tool === 'draw') {
    // Hover for first vertex close-hint
    renderInProgress();
    renderSnapIndicator();
  } else {
    // Vertex hover
    const hit = hitTestVertex(mm.x, mm.y);
    state.hover = hit;
    renderPolygons();
    renderSnapIndicator();
  }
}

function handlePointerDown(e) {
  // Middle mouse or space+left: begin pan
  if (e.button === 1 || (e.button === 0 && e.getModifierState?.('Meta') && false)) {
    e.preventDefault();
    beginPan(e);
    return;
  }

  if (e.button !== 0) return;

  const mm = clientToMm(e.clientX, e.clientY);

  // ── Select tool ──
  if (state.tool === 'select') {
    const vtxHit = hitTestVertex(mm.x, mm.y);
    if (vtxHit) {
      state.selection = { ...vtxHit };
      state.drag = {
        polyIdx: vtxHit.polyIdx,
        vtxIdx: vtxHit.vertexIdx,
        origX: state.polygons[vtxHit.polyIdx].vertices[vtxHit.vertexIdx].x,
        origY: state.polygons[vtxHit.polyIdx].vertices[vtxHit.vertexIdx].y,
      };
      renderPolygons();
      return;
    }
    const polyHit = hitTestPoly(mm.x, mm.y);
    if (polyHit != null) {
      state.selection = { polyIdx: polyHit, vertexIdx: null };
    } else {
      state.selection = null;
    }
    renderPolygons();
    return;
  }

  // ── Draw tool ──
  if (state.tool === 'draw') {
    const [pw, ph] = getPaperDims();
    // Only allow drawing on the paper
    if (mm.x < 0 || mm.y < 0 || mm.x > pw || mm.y > ph) return;

    const snapped = resolveSnap(mm.x, mm.y);
    const verts   = state.drawing.vertices;

    if (!state.drawing.active) {
      state.drawing.active = true;
      state.drawing.vertices = [{ x: snapped.x, y: snapped.y }];
    } else {
      // Check if clicking near first vertex → close polygon
      if (verts.length >= 3) {
        const CLOSE = 8 / state.zoom;
        if (Math.hypot(snapped.x - verts[0].x, snapped.y - verts[0].y) < CLOSE) {
          closeDraw();
          return;
        }
      }
      // Add vertex
      verts.push({ x: snapped.x, y: snapped.y });
    }
    renderInProgress();
  }
}

function handlePointerUp(e) {
  if (state.drag) {
    saveHistory();
    state.drag = null;
    validateAll();
    render();
    updateStatusBar();
  }
  if (state.panDrag) { state.panDrag = null; }
}

function handleDblClick(e) {
  if (state.tool === 'draw' && state.drawing.active && state.drawing.vertices.length >= 3) {
    closeDraw();
  }
}

function handleKeyDown(e) {
  const ctrl = e.metaKey || e.ctrlKey;
  if (ctrl && e.key === 'z' && !e.shiftKey) { e.preventDefault(); undo(); return; }
  if (ctrl && (e.key === 'y' || (e.key === 'z' && e.shiftKey))) { e.preventDefault(); redo(); return; }
  if (ctrl && e.key === 'p') { e.preventDefault(); doPrint(); return; }

  switch (e.key) {
    case 'Escape':
      if (state.drawing.active) cancelDraw();
      else state.selection = null;
      renderInProgress();
      renderPolygons();
      break;
    case 'Delete':
    case 'Backspace':
      if (state.selection) deleteSelection();
      break;
    case 'v': case 'V': setTool('select'); break;
    case 'd': case 'D': setTool('draw');   break;
    case 'g': case 'G': toggleGrid(); break;
    case '+': case '=': adjustZoom(1.25); break;
    case '-': case '_': adjustZoom(0.8);  break;
    case '0': fitToView(); updateViewport(); break;
  }
}

function handleWheel(e) {
  e.preventDefault();
  const factor = e.deltaY < 0 ? 1.1 : 0.9;
  const cvs = document.getElementById('canvas');
  const rect = cvs.getBoundingClientRect();
  const mx = e.clientX - rect.left;
  const my = e.clientY - rect.top;
  // Zoom around cursor
  const newZoom = Math.min(8, Math.max(0.1, state.zoom * factor));
  state.panX = mx - (mx - state.panX) * (newZoom / state.zoom);
  state.panY = my - (my - state.panY) * (newZoom / state.zoom);
  state.zoom = newZoom;
  updateViewport();
}

// Space + drag for panning
let spaceDown = false;
function handleKeyDownGlobal(e) {
  if (e.code === 'Space') {
    spaceDown = true;
    e.preventDefault();
    document.getElementById('canvas').classList.add('cursor-grab');
  }
}
function handleKeyUpGlobal(e) {
  if (e.code === 'Space') {
    spaceDown = false;
    document.getElementById('canvas').classList.remove('cursor-grab');
    document.getElementById('canvas').classList.remove('cursor-grabbing');
    if (!state.panDrag) {
      document.getElementById('canvas').className =
        state.tool === 'draw' ? 'cursor-draw' : 'cursor-select';
    }
  }
}

function beginPan(e) {
  state.panDrag = {
    startX:    e.clientX,
    startY:    e.clientY,
    startPanX: state.panX,
    startPanY: state.panY,
  };
  document.getElementById('canvas').classList.add('cursor-grabbing');
}

// Intercept pointer-down on canvas for space-pan
function handleCanvasPointerDown(e) {
  if (spaceDown && e.button === 0) { beginPan(e); return; }
  handlePointerDown(e);
}

// ─── Hit testing ──────────────────────────────────────────────────────────────
function hitTestVertex(mx, my) {
  const thresh = (VR + 3) / state.zoom;
  for (let pi = state.polygons.length - 1; pi >= 0; pi--) {
    const poly = state.polygons[pi];
    for (let vi = 0; vi < poly.vertices.length; vi++) {
      const v = poly.vertices[vi];
      if (Math.hypot(v.x - mx, v.y - my) < thresh) {
        return { polyIdx: pi, vertexIdx: vi };
      }
    }
  }
  return null;
}

function hitTestPoly(mx, my) {
  for (let pi = state.polygons.length - 1; pi >= 0; pi--) {
    const poly = state.polygons[pi];
    if (poly.closed && poly.vertices.length >= 3 && pointInPolygon(mx, my, poly.vertices)) {
      return pi;
    }
  }
  return null;
}

function pointInPolygon(x, y, verts) {
  let inside = false;
  const n = verts.length;
  for (let i = 0, j = n-1; i < n; j = i++) {
    const xi = verts[i].x, yi = verts[i].y;
    const xj = verts[j].x, yj = verts[j].y;
    if (((yi > y) !== (yj > y)) && (x < (xj-xi)*(y-yi)/(yj-yi)+xi)) {
      inside = !inside;
    }
  }
  return inside;
}

// ─── Deletion ────────────────────────────────────────────────────────────────
function deleteSelection() {
  const sel = state.selection;
  if (!sel) return;
  saveHistory();

  if (sel.vertexIdx != null) {
    const poly = state.polygons[sel.polyIdx];
    poly.vertices.splice(sel.vertexIdx, 1);
    if (poly.vertices.length < 3) {
      state.polygons.splice(sel.polyIdx, 1);
    }
  } else {
    state.polygons.splice(sel.polyIdx, 1);
  }
  state.selection = null;
  validateAll();
  render();
  updateShapesPanel();
  updateStatusBar();
}

function deletePolygon(pi) {
  saveHistory();
  state.polygons.splice(pi, 1);
  if (state.selection?.polyIdx === pi) state.selection = null;
  validateAll();
  render();
  updateShapesPanel();
  updateStatusBar();
}

// ─── Grid / snap toggles ──────────────────────────────────────────────────────
function toggleGrid() {
  state.showGrid = !state.showGrid;
  document.getElementById('grid-layer').style.opacity = state.showGrid ? '1' : '0';
  document.getElementById('btn-grid').classList.toggle('active', state.showGrid);
}

function toggleSnap() {
  state.snapToGrid = !state.snapToGrid;
  document.getElementById('btn-snap').classList.toggle('active', state.snapToGrid);
}

// ─── Zoom ─────────────────────────────────────────────────────────────────────
function adjustZoom(factor) {
  const cvs = document.getElementById('canvas');
  const rect = cvs.getBoundingClientRect();
  const cx = rect.width  / 2;
  const cy = rect.height / 2;
  const newZoom = Math.min(8, Math.max(0.1, state.zoom * factor));
  state.panX = cx - (cx - state.panX) * (newZoom / state.zoom);
  state.panY = cy - (cy - state.panY) * (newZoom / state.zoom);
  state.zoom = newZoom;
  updateViewport();
}

// ─── UI updates ───────────────────────────────────────────────────────────────
function updateUndoRedo() {
  document.getElementById('btn-undo').disabled = state.histIndex <= 0;
  document.getElementById('btn-redo').disabled = state.histIndex >= state.history.length - 1;
}

function updateStatusBar() {
  const n = state.polygons.length;
  document.getElementById('status-shapes').textContent =
    n === 0 ? 'No shapes' : n === 1 ? '1 shape' : `${n} shapes`;

  const valid   = document.getElementById('status-validity');
  const closed  = state.polygons.filter(p => p.closed);
  if (closed.length === 0) {
    valid.textContent = '— No shapes';
    valid.className   = 'status-validity empty';
  } else if (state.crossings.length === 0) {
    valid.textContent = '✓ Valid';
    valid.className   = 'status-validity valid';
  } else {
    const nc = state.crossings.length;
    valid.textContent = `✕ ${nc} crossing${nc>1?'s':''}`;
    valid.className   = 'status-validity invalid';
  }

  const compute = document.getElementById('btn-compute');
  compute.disabled = closed.length === 0 || state.crossings.length > 0;
}

function updateCoords() {
  const { x, y } = state.snap;
  const [pw, ph] = getPaperDims();
  const onPaper  = x >= 0 && x <= pw && y >= 0 && y <= ph;
  document.getElementById('status-coords').textContent =
    onPaper ? `${x.toFixed(1)}, ${y.toFixed(1)} mm` : '— mm';
}

function updateHint() {
  const hints = {
    draw:   'Click to place vertices — click first vertex or double-click to close',
    select: 'Click a vertex to select and drag, or click a shape to select it',
  };
  document.getElementById('status-hint').textContent = hints[state.tool] ?? '';
}

function updateShapesPanel() {
  const list = document.getElementById('shapes-list');
  list.innerHTML = '';
  const hint = document.getElementById('panel-hint');

  if (state.polygons.length === 0) {
    hint.textContent = 'Switch to the Draw tool and click the paper to add shapes.';
    hint.style.display = '';
    return;
  }
  hint.style.display = 'none';

  state.polygons.forEach((poly, pi) => {
    const hasCross = state.crossings.some(c => c[0]===pi || c[2]===pi);
    const isSel    = state.selection?.polyIdx === pi;

    const li = document.createElement('li');
    li.className = 'shape-item' + (isSel ? ' selected' : '');
    li.title     = poly.name;
    li.innerHTML = `
      <div class="shape-swatch ${hasCross ? 'invalid' : ''}"></div>
      <span class="shape-name">${poly.name}</span>
      <button class="shape-delete" title="Delete shape" data-pi="${pi}">
        <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5">
          <line x1="2" y1="2" x2="10" y2="10"/>
          <line x1="10" y1="2" x2="2" y2="10"/>
        </svg>
      </button>`;
    li.addEventListener('click', (e) => {
      if (e.target.closest('.shape-delete')) {
        deletePolygon(parseInt(e.target.closest('.shape-delete').dataset.pi));
        return;
      }
      state.selection = { polyIdx: pi, vertexIdx: null };
      setTool('select');
      renderPolygons();
      updateShapesPanel();
    });
    list.appendChild(li);
  });
}

// ─── Paper size & orientation ─────────────────────────────────────────────────
function applyPaperChange() {
  updatePaperDom();
  fitToView();
  updateViewport();
  render();

  const btn = document.getElementById('btn-orientation');
  btn.textContent = state.orientation === 'portrait' ? 'Portrait' : 'Landscape';
}

// ─── Print ────────────────────────────────────────────────────────────────────
function doPrint() {
  const [pw, ph] = getPaperDims();
  const frame = document.getElementById('print-frame');

  // Build a clean SVG for print
  const polygsHtml = state.polygons
    .filter(p => p.closed && p.vertices.length >= 3)
    .map(poly => {
      const d = poly.vertices.map((v,i)=>`${i===0?'M':'L'}${v.x},${v.y}`).join(' ')+' Z';
      return `<path d="${d}" fill="rgba(196,97,42,0.07)" stroke="#8B7B6B" stroke-width="0.5" stroke-linejoin="round"/>`;
    }).join('');

  const foldsHtml = state.foldLines.map(fl =>
    `<line x1="${fl.x1}" y1="${fl.y1}" x2="${fl.x2}" y2="${fl.y2}"
      stroke="#5B7CB8" stroke-width="0.3"
      ${fl.kind==='valley' ? 'stroke-dasharray="1.5 1"' : ''}/>`
  ).join('');

  const orient = state.orientation;
  const sizeLabel = `${state.paperSize.toUpperCase()} ${orient}`;

  frame.innerHTML = `
    <style>
      @page { size: ${pw}mm ${ph}mm; margin: 0; }
      #print-frame svg { width: ${pw}mm; height: ${ph}mm; display: block; }
    </style>
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${pw} ${ph}">
      <defs>
        <pattern id="pg-minor" x="0" y="0" width="5" height="5" patternUnits="userSpaceOnUse">
          <path d="M5 0H0V5" fill="none" stroke="#E4DAD0" stroke-width="0.2"/>
        </pattern>
        <pattern id="pg-major" x="0" y="0" width="10" height="10" patternUnits="userSpaceOnUse">
          <rect width="10" height="10" fill="url(#pg-minor)"/>
          <path d="M10 0H0V10" fill="none" stroke="#D4C4B4" stroke-width="0.35"/>
        </pattern>
      </defs>
      <rect width="${pw}" height="${ph}" fill="white"/>
      <rect width="${pw}" height="${ph}" fill="url(#pg-major)" opacity="0.6"/>
      ${polygsHtml}
      ${foldsHtml}
      <text x="${pw-4}" y="${ph-3}" text-anchor="end"
            font-family="system-ui,sans-serif" font-size="3" fill="#A89880">
        Paper Fold &amp; Cut — ${sizeLabel}
      </text>
    </svg>`;

  window.print();
}

// ─── Compute folds ───────────────────────────────────────────────────────────
function computeFolds() {
  const closed = state.polygons.filter(p => p.closed && p.vertices.length >= 3);
  if (closed.length === 0 || state.crossings.length > 0) return;

  let result = '[]';

  if (state.wasm) {
    const pts = [], sizes = [];
    for (const p of closed) {
      for (const v of p.vertices) pts.push(v.x, v.y);
      sizes.push(p.vertices.length);
    }
    result = state.wasm.compute_fold_lines(new Float64Array(pts), new Uint32Array(sizes));
  }

  const folds = JSON.parse(result);
  state.foldLines = folds;
  renderFoldLines();

  const toast = document.getElementById('compute-toast');
  const title = document.getElementById('toast-title');
  const msg   = document.getElementById('toast-msg');

  if (folds.length === 0) {
    title.textContent = 'Not yet implemented';
    msg.textContent   =
      'compute_fold_lines() in src/lib.rs returns an empty result. ' +
      'Implement the straight-skeleton algorithm there to see fold lines here.';
  } else {
    title.textContent = `${folds.length} fold line${folds.length>1?'s':''} computed`;
    msg.textContent   = `${folds.filter(f=>f.kind==='mountain').length} mountain, `
                      + `${folds.filter(f=>f.kind==='valley').length} valley folds`;
  }

  toast.classList.remove('hidden');
}

// ─── Event setup ─────────────────────────────────────────────────────────────
function setupEvents() {
  const cvs = document.getElementById('canvas');

  cvs.addEventListener('pointermove',  handlePointerMove);
  cvs.addEventListener('pointerdown',  handleCanvasPointerDown);
  cvs.addEventListener('pointerup',    handlePointerUp);
  cvs.addEventListener('dblclick',     handleDblClick);
  cvs.addEventListener('wheel',        handleWheel, { passive: false });
  cvs.addEventListener('contextmenu',  e => e.preventDefault());
  cvs.addEventListener('keydown',      handleKeyDown);

  window.addEventListener('keydown', handleKeyDownGlobal);
  window.addEventListener('keyup',   handleKeyUpGlobal);
  window.addEventListener('pointerup', () => {
    if (state.drag) { saveHistory(); state.drag = null; }
    state.panDrag = null;
  });

  // Toolbar
  document.getElementById('tool-select').addEventListener('click', () => setTool('select'));
  document.getElementById('tool-draw').addEventListener('click',   () => setTool('draw'));
  document.getElementById('btn-grid').addEventListener('click',    toggleGrid);
  document.getElementById('btn-snap').addEventListener('click',    toggleSnap);
  document.getElementById('btn-undo').addEventListener('click',    undo);
  document.getElementById('btn-redo').addEventListener('click',    redo);
  document.getElementById('btn-compute').addEventListener('click', computeFolds);
  document.getElementById('btn-print').addEventListener('click',   doPrint);
  document.getElementById('btn-clear').addEventListener('click', () => {
    if (state.polygons.length === 0) return;
    if (confirm('Clear all shapes?')) {
      saveHistory();
      state.polygons  = [];
      state.foldLines = [];
      state.crossings = [];
      state.selection = null;
      cancelDraw();
      render();
      updateShapesPanel();
      updateStatusBar();
    }
  });

  // Shapes panel
  document.getElementById('btn-shapes').addEventListener('click', () => {
    document.getElementById('shapes-panel').classList.toggle('hidden');
  });
  document.getElementById('btn-close-shapes').addEventListener('click', () => {
    document.getElementById('shapes-panel').classList.add('hidden');
  });

  // Toast
  document.getElementById('btn-close-toast').addEventListener('click', () => {
    document.getElementById('compute-toast').classList.add('hidden');
  });

  // Zoom
  document.getElementById('btn-zoom-in').addEventListener('click',  () => adjustZoom(1.25));
  document.getElementById('btn-zoom-out').addEventListener('click', () => adjustZoom(0.8));
  document.getElementById('btn-zoom-fit').addEventListener('click', () => {
    fitToView(); updateViewport();
  });

  // Paper size & orientation
  document.getElementById('paper-size').addEventListener('change', e => {
    state.paperSize = e.target.value;
    applyPaperChange();
  });
  document.getElementById('btn-orientation').addEventListener('click', () => {
    state.orientation = state.orientation === 'portrait' ? 'landscape' : 'portrait';
    applyPaperChange();
  });

  // Resize
  const ro = new ResizeObserver(() => { fitToView(); updateViewport(); });
  ro.observe(document.getElementById('workspace'));
}

// ─── Init ────────────────────────────────────────────────────────────────────
async function init() {
  await loadWasm();

  // Initial layout
  updatePaperDom();
  fitToView();
  updateViewport();
  render();
  updateShapesPanel();
  updateStatusBar();
  updateHint();
  updateUndoRedo();

  // Save initial empty state to history
  saveHistory();

  setupEvents();

  // Focus canvas for keyboard events
  document.getElementById('canvas').focus();
}

init();

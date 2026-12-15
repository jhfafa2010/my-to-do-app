// 필기: 도구 · 그리기 · 지우개 · 올가미 · 메모 · 실행 취소 · 자동저장
// 필기는 PDF를 고치지 않고 페이지별 벡터(PDF pt 좌표, 위쪽 원점)로 IndexedDB에 저장합니다.
import { strokeOutline, fillOutline } from './freehand.js';
import { dbAllByDoc, dbPut, dbDel } from './db.js';

export const PEN_COLORS = ['#1f2328', '#2563eb', '#dc2626', '#16a34a', '#ea580c', '#7c3aed'];
export const HL_COLORS = ['#fde047', '#86efac', '#f9a8d4', '#93c5fd', '#fdba74', '#d8b4fe'];
export const PEN_SIZES = [1.2, 2.2, 4];
export const HL_SIZES = [8, 14, 22];
const MAX_UNDO = 100;
const MAX_DPR = 2, MAX_PIXELS = 12e6;
const MEMO_MAX_W = 200, MEMO_PAD = 6, MEMO_LINE = 1.35;

const uid = () => 'i' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const r1 = (v) => Math.round(v * 10) / 10;

export class Ink {
  constructor({ viewer, settings, saveSettings, onStatus, onInkPagesChange, onUndoChange, openMemo, toast }) {
    Object.assign(this, { viewer, settings, saveSettings, onStatus, onInkPagesChange, onUndoChange, openMemo, toast });
    this.docId = null;
    this.pages = new Map();          // 페이지 번호(1부터) → 필기 목록
    this.undoStack = []; this.redoStack = [];
    this.dirty = new Set(); this.flushTimer = 0; this.flushing = false; this.lastFlush = 0;
    this.outlineCache = new WeakMap(); this.boxCache = new WeakMap();
    this.action = null; this.touches = new Set(); this.sel = null;
    this.measureCtx = document.createElement('canvas').getContext('2d');
    this._bindPointer();
    this.applyTouchAction();
  }

  get tool() { return this.settings.tool; }

  // ---------- 문서 ----------
  async load(docId) {
    await this.flushNow();
    this.docId = docId;
    this.pages.clear(); this.undoStack = []; this.redoStack = []; this.clearSelection();
    const recs = await dbAllByDoc('pages', docId);
    for (const r of recs) if (r.items?.length) this.pages.set(r.page, r.items);
    this._notifyPages(); this._notifyUndo();
  }
  async close() { await this.flushNow(); this.clearSelection(); this.docId = null; this.pages.clear(); }
  inkPages() { return [...this.pages.keys()].sort((a, b) => a - b); }

  // ---------- 도구 ----------
  setTool(t) {
    if (this.tool === t) return;
    this.clearSelection();
    this.settings.tool = t;
    this.saveSettings();
    this.applyTouchAction();
  }
  applyTouchAction() {
    const sc = this.viewer.scroller;
    // 손 도구: 브라우저 기본 스크롤 / 그리기 도구: 직접 처리(손가락 스크롤은 펜 전용 모드에서 앱이 대신 처리)
    sc.style.touchAction = this.tool === 'hand' ? '' : 'none';
    sc.classList.toggle('drawing', this.tool !== 'hand');
  }

  // ---------- 뷰어 연결 ----------
  attach(v) {
    if (!v.hl) {
      v.hl = document.createElement('canvas'); v.hl.className = 'ink-hl';
      v.pen = document.createElement('canvas'); v.pen.className = 'ink-pen';
      v.div.append(v.hl, v.pen);
    }
    this.render(v);
  }
  detach(v) {
    for (const c of [v.hl, v.pen, v.live]) if (c) { c.width = c.height = 0; c.remove(); }
    v.hl = v.pen = v.live = null;
  }
  _px(v) {
    const s = this.viewer.sizes[v.i];
    let px = this.viewer.scaleOf(v.i) * Math.min(devicePixelRatio || 1, MAX_DPR);
    if (s.w * px * s.h * px > MAX_PIXELS) px = Math.sqrt(MAX_PIXELS / (s.w * s.h));
    return px;
  }
  _size(c, v, px) {
    const s = this.viewer.sizes[v.i];
    const w = Math.round(s.w * px), h = Math.round(s.h * px);
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    const ctx = c.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.setTransform(px, 0, 0, px, 0, 0);
    return ctx;
  }
  render(v, { skip = null, offset = null } = {}) {
    if (!v.pen) return;
    const px = this._px(v);
    const pc = this._size(v.pen, v, px), hc = this._size(v.hl, v, px);
    v.inkPx = px;
    const items = this.pages.get(v.i + 1) || [];
    for (const it of items) {
      if (skip?.has(it.id)) continue;
      this._drawItem(it.tool === 'hl' ? hc : pc, it, offset);
    }
  }
  renderPage(page) { const v = this.viewer.views.get(page - 1); if (v) this.render(v); }

  _outline(it) {
    let poly = this.outlineCache.get(it);
    if (!poly) {
      poly = it.tool === 'hl'
        ? strokeOutline(it.pts, { size: it.size, thinning: 0, streamline: 0.5 })
        : strokeOutline(it.pts, { size: it.size });
      this.outlineCache.set(it, poly);
    }
    return poly;
  }
  _drawItem(ctx, it, offset = null) {
    ctx.save();
    if (offset) ctx.translate(offset[0], offset[1]);
    if (it.tool === 'text') this._drawMemo(ctx, it);
    else { ctx.fillStyle = it.color; fillOutline(ctx, this._outline(it)); }
    ctx.restore();
  }

  // ---------- 메모 ----------
  _memoLayout(it) {
    const ctx = this.measureCtx;
    ctx.font = `${it.size}px system-ui, "Noto Sans KR", sans-serif`;
    const lines = [];
    for (const para of String(it.text).split('\n')) {
      let line = '';
      for (const ch of para) {
        if (ctx.measureText(line + ch).width > MEMO_MAX_W && line) { lines.push(line); line = ch; } else line += ch;
      }
      lines.push(line);
    }
    const w = Math.max(24, ...lines.map((l) => ctx.measureText(l).width)) + MEMO_PAD * 2;
    const h = lines.length * it.size * MEMO_LINE + MEMO_PAD * 2;
    return { lines, w, h };
  }
  _drawMemo(ctx, it) {
    const { lines, w, h } = this._memoLayout(it);
    it.w = r1(w); it.h = r1(h);
    ctx.fillStyle = 'rgba(255, 241, 150, 0.95)';
    ctx.strokeStyle = '#d4b106'; ctx.lineWidth = 0.6;
    ctx.beginPath(); ctx.rect(it.x, it.y, w, h); ctx.fill(); ctx.stroke();
    ctx.fillStyle = it.color || '#1f2328';
    ctx.font = `${it.size}px system-ui, "Noto Sans KR", sans-serif`;
    ctx.textBaseline = 'top';
    lines.forEach((l, k) => ctx.fillText(l, it.x + MEMO_PAD, it.y + MEMO_PAD + k * it.size * MEMO_LINE + it.size * 0.1));
  }

  // ---------- 좌표 ----------
  _hitPage(e) {
    for (const v of this.viewer.views.values()) {
      const r = v.div.getBoundingClientRect();
      if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) return v;
    }
    return null;
  }
  _local(v, e) {
    const r = v.div.getBoundingClientRect(), s = this.viewer.sizes[v.i];
    const k = s.w / r.width;
    return [(e.clientX - r.left) * k, (e.clientY - r.top) * k, k];
  }

  // ---------- 입력 ----------
  _bindPointer() {
    const sc = this.viewer.scroller;
    sc.addEventListener('pointerdown', (e) => this._down(e));
    sc.addEventListener('pointermove', (e) => this._move(e));
    sc.addEventListener('pointerup', (e) => this._up(e, false));
    sc.addEventListener('pointercancel', (e) => this._up(e, true));
    // 그리기 도구일 때 펜 길게 누름 메뉴 방지
    sc.addEventListener('contextmenu', (e) => { if (this.tool !== 'hand') e.preventDefault(); });
  }

  _down(e) {
    if (this.tool === 'hand' || !this.docId) return;
    if (e.target.closest('.sel-box button')) return;
    if (e.pointerType === 'touch') {
      this.touches.add(e.pointerId);
      if (this.touches.size > 1) { this._abort(); return; }   // 두 손가락 = 확대/이동
      if (this.settings.penOnly) { this._startScroll(e); return; }
    }
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const v = this._hitPage(e);
    if (!v) { this.clearSelection(); return; }
    e.preventDefault();
    try { this.viewer.scroller.setPointerCapture(e.pointerId); } catch (_) {}
    const [x, y, k] = this._local(v, e);
    const page = v.i + 1;
    const t = this.tool;
    if (t === 'pen' || t === 'hl') {
      const p = e.pointerType === 'pen' ? Math.round(Math.max(0.05, e.pressure || 0.5) * 100) / 100 : 0.5;
      const color = t === 'pen' ? this.settings.penColor : this.settings.hlColor;
      const size = t === 'pen' ? PEN_SIZES[this.settings.penSize] : HL_SIZES[this.settings.hlSize];
      this.action = { kind: 'stroke', id: e.pointerId, v, page, tool: t, color, size, pts: [r1(x), r1(y), p], isPen: e.pointerType === 'pen' };
      this._liveCanvas(v);
      this._scheduleLive();
    } else if (t === 'eraser') {
      this.action = { kind: 'erase', id: e.pointerId, v, page, r: 10 * k, removed: [], added: [], last: [x, y] };
      this._eraseAt(x, y);
    } else if (t === 'lasso') {
      if (this.sel && this.sel.page === page && inBox(x, y, this.sel.box)) {
        this.action = { kind: 'move', id: e.pointerId, v, page, x0: x, y0: y, dx: 0, dy: 0 };
        this._liveCanvas(v);
        this.render(v, { skip: this.sel.ids });
        this._scheduleLive();
      } else {
        this.clearSelection();
        this.action = { kind: 'lasso', id: e.pointerId, v, page, poly: [[x, y]] };
        this._liveCanvas(v);
      }
    } else if (t === 'text') {
      this.action = { kind: 'tap', id: e.pointerId, v, page, x, y };
    }
  }

  _move(e) {
    const a = this.action;
    if (this.scroll && e.pointerId === this.scroll.id) { this._moveScroll(e); return; }
    if (!a || e.pointerId !== a.id) return;
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    for (const ev of (evs.length ? evs : [e])) {
      const [x, y] = this._local(a.v, ev);
      if (a.kind === 'stroke') {
        const n = a.pts.length;
        if (Math.hypot(x - a.pts[n - 3], y - a.pts[n - 2]) < 0.3) continue;
        const p = a.isPen ? Math.max(0.05, ev.pressure || 0.5) : 0.5;
        a.pts.push(r1(x), r1(y), Math.round(p * 100) / 100);
      } else if (a.kind === 'erase') {
        // 빠르게 움직여도 빈틈 없도록 중간 지점도 검사
        const [lx, ly] = a.last, d = Math.hypot(x - lx, y - ly), steps = Math.max(1, Math.ceil(d / (a.r / 2)));
        for (let s = 1; s <= steps; s++) this._eraseAt(lx + ((x - lx) * s) / steps, ly + ((y - ly) * s) / steps);
        a.last = [x, y];
      } else if (a.kind === 'lasso') {
        a.poly.push([x, y]);
      } else if (a.kind === 'move') {
        a.dx = x - a.x0; a.dy = y - a.y0;
      }
    }
    this._scheduleLive();
  }

  _up(e, cancelled) {
    if (e.pointerType === 'touch') this.touches.delete(e.pointerId);
    if (this.scroll && e.pointerId === this.scroll.id) { this._endScroll(cancelled); return; }
    const a = this.action;
    if (!a || e.pointerId !== a.id) return;
    this.action = null;
    if (cancelled && a.kind !== 'erase') { this._dropLive(a.v); if (a.kind === 'move') this.render(a.v); return; }
    if (a.kind === 'stroke') {
      const it = { id: uid(), tool: a.tool, color: a.color, size: a.size, pts: a.pts };
      this._commit({ page: a.page, removed: [], added: [it] });
      this._dropLive(a.v);
    } else if (a.kind === 'erase') {
      if (a.removed.length || a.added.length) this._pushUndo({ page: a.page, removed: a.removed, added: a.added });
    } else if (a.kind === 'lasso') {
      this._dropLive(a.v);
      this._select(a.v, a.page, a.poly);
    } else if (a.kind === 'move') {
      this._dropLive(a.v);
      if (Math.hypot(a.dx, a.dy) < 0.5) { this.render(a.v); return; }
      const items = this.pages.get(a.page) || [];
      const old = items.filter((it) => this.sel.ids.has(it.id));
      const moved = old.map((it) => translateItem(it, a.dx, a.dy));
      this._commit({ page: a.page, removed: old, added: moved });
      this._select(a.v, a.page, null, new Set(moved.map((m) => m.id)));
    } else if (a.kind === 'tap') {
      this._memo(a.page, a.x, a.y);
    }
  }

  _abort() {
    const a = this.action;
    if (!a) return;
    this.action = null;
    if (a.kind === 'erase' && (a.removed.length || a.added.length)) {
      this._pushUndo({ page: a.page, removed: a.removed, added: a.added });
    } else { this._dropLive(a.v); if (a.kind === 'move') this.render(a.v); }
  }

  // ---------- 그리는 중 미리보기 ----------
  _liveCanvas(v) {
    if (!v.live) { v.live = document.createElement('canvas'); v.live.className = 'ink-live'; v.div.appendChild(v.live); }
    return this._size(v.live, v, this._px(v));
  }
  _dropLive(v) { if (v?.live) { v.live.width = v.live.height = 0; v.live.remove(); v.live = null; } }
  _scheduleLive() {
    if (this._liveRaf) return;
    this._liveRaf = requestAnimationFrame(() => { this._liveRaf = 0; this._drawLive(); });
  }
  _drawLive() {
    const a = this.action;
    if (!a || !a.v.live) return;
    const ctx = this._size(a.v.live, a.v, this._px(a.v));
    if (a.kind === 'stroke') {
      ctx.globalAlpha = a.tool === 'hl' ? 0.4 : 1;
      this._drawItem(ctx, { tool: a.tool, color: a.color, size: a.size, pts: a.pts });
    } else if (a.kind === 'lasso') {
      ctx.lineWidth = 1.2 / this.viewer.scaleOf(a.v.i);
      ctx.setLineDash([4 / this.viewer.scaleOf(a.v.i), 3 / this.viewer.scaleOf(a.v.i)]);
      ctx.strokeStyle = '#2563eb'; ctx.fillStyle = 'rgba(37,99,235,0.08)';
      ctx.beginPath();
      a.poly.forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath(); ctx.fill(); ctx.stroke();
    } else if (a.kind === 'move') {
      for (const it of this.pages.get(a.page) || []) {
        if (!this.sel.ids.has(it.id)) continue;
        ctx.globalAlpha = it.tool === 'hl' ? 0.4 : 1;
        this._drawItem(ctx, it, [a.dx, a.dy]);
      }
      const k = this.viewer.scaleOf(a.v.i);
      if (this.sel.el) this.sel.el.style.transform = `translate(${a.dx * k}px, ${a.dy * k}px)`;
    }
  }

  // ---------- 지우개 ----------
  _hits(it, x, y, r) {
    if (it.tool === 'text') return x >= it.x - r && x <= it.x + (it.w || 40) + r && y >= it.y - r && y <= it.y + (it.h || 20) + r;
    const b = this._box(it);
    if (x < b[0] - r || x > b[2] + r || y < b[1] - r || y > b[3] + r) return false;
    const p = it.pts, rr = r + it.size / 2;
    if (p.length === 3) return Math.hypot(x - p[0], y - p[1]) <= rr;
    for (let k = 3; k < p.length; k += 3) if (segDist(x, y, p[k - 3], p[k - 2], p[k], p[k + 1]) <= rr) return true;
    return false;
  }
  _box(it) {
    let b = this.boxCache.get(it);
    if (!b) {
      if (it.tool === 'text') b = [it.x, it.y, it.x + (it.w || 40), it.y + (it.h || 20)];
      else {
        b = [Infinity, Infinity, -Infinity, -Infinity];
        for (let k = 0; k < it.pts.length; k += 3) {
          b[0] = Math.min(b[0], it.pts[k]); b[1] = Math.min(b[1], it.pts[k + 1]);
          b[2] = Math.max(b[2], it.pts[k]); b[3] = Math.max(b[3], it.pts[k + 1]);
        }
        const h = it.size / 2; b = [b[0] - h, b[1] - h, b[2] + h, b[3] + h];
      }
      this.boxCache.set(it, b);
    }
    return b;
  }
  _eraseAt(x, y) {
    const a = this.action, items = this.pages.get(a.page);
    if (!items?.length) return;
    const partial = this.settings.eraserMode === 'part';
    let changed = false;
    const next = [];
    for (const it of items) {
      if (!this._hits(it, x, y, a.r)) { next.push(it); continue; }
      changed = true;
      const pieces = partial && it.tool !== 'text' ? splitStroke(it, x, y, a.r) : [];
      const ai = a.added.indexOf(it);
      if (ai >= 0) a.added.splice(ai, 1); else a.removed.push(it);
      for (const pc of pieces) { next.push(pc); a.added.push(pc); }
    }
    if (!changed) return;
    this._setItems(a.page, next);
    this.render(a.v);
  }

  // ---------- 올가미 선택 ----------
  _select(v, page, poly, ids = null) {
    const items = this.pages.get(page) || [];
    if (!ids) {
      ids = new Set();
      if (!poly || poly.length < 3) return this.clearSelection();
      for (const it of items) {
        if (it.tool === 'text') { if (pointInPoly(it.x + (it.w || 0) / 2, it.y + (it.h || 0) / 2, poly)) ids.add(it.id); continue; }
        let inside = 0, total = 0;
        for (let k = 0; k < it.pts.length; k += 3) { total++; if (pointInPoly(it.pts[k], it.pts[k + 1], poly)) inside++; }
        if (inside / total >= 0.5) ids.add(it.id);
      }
    }
    this.clearSelection();
    if (!ids.size) { this.render(v); return; }
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    for (const it of items) if (ids.has(it.id)) {
      const b = this._box(it);
      box[0] = Math.min(box[0], b[0]); box[1] = Math.min(box[1], b[1]); box[2] = Math.max(box[2], b[2]); box[3] = Math.max(box[3], b[3]);
    }
    const pad = 4; box[0] -= pad; box[1] -= pad; box[2] += pad; box[3] += pad;
    const s = this.viewer.sizes[v.i];
    const el = document.createElement('div');
    el.className = 'sel-box';
    Object.assign(el.style, {
      left: (box[0] / s.w) * 100 + '%', top: (box[1] / s.h) * 100 + '%',
      width: ((box[2] - box[0]) / s.w) * 100 + '%', height: ((box[3] - box[1]) / s.h) * 100 + '%',
    });
    const del = document.createElement('button');
    del.type = 'button'; del.className = 'sel-del'; del.textContent = '🗑 삭제'; del.title = '선택한 필기 삭제 (Delete)';
    del.addEventListener('click', (ev) => { ev.stopPropagation(); this.deleteSelection(); });
    el.appendChild(del);
    v.div.appendChild(el);
    this.sel = { page, ids, box, el };
    this.render(v);
  }
  clearSelection() { if (this.sel) { this.sel.el?.remove(); this.sel = null; } }
  deleteSelection() {
    if (!this.sel) return;
    const { page, ids } = this.sel;
    const removed = (this.pages.get(page) || []).filter((it) => ids.has(it.id));
    this.clearSelection();
    if (removed.length) this._commit({ page, removed, added: [] });
  }

  // ---------- 메모 ----------
  async _memo(page, x, y) {
    const items = this.pages.get(page) || [];
    const hit = [...items].reverse().find((it) => it.tool === 'text' && this._hits(it, x, y, 0));
    const res = await this.openMemo(hit ? hit.text : '');
    if (!res) return;
    if (hit) {
      if (res.remove || !res.text.trim()) this._commit({ page, removed: [hit], added: [] });
      else this._commit({ page, removed: [hit], added: [{ ...hit, text: res.text }] });
    } else if (res.text.trim()) {
      this._commit({ page, removed: [], added: [{ id: uid(), tool: 'text', x: r1(x), y: r1(y), text: res.text, color: '#1f2328', size: 12 }] });
    }
  }

  // ---------- 변경 · 실행 취소 ----------
  _setItems(page, items) {
    const had = this.pages.has(page);
    if (items.length) this.pages.set(page, items); else this.pages.delete(page);
    this._markDirty(page);
    if (had !== this.pages.has(page)) this._notifyPages();
  }
  _apply(op, reverse) {
    const rm = reverse ? op.added : op.removed, ad = reverse ? op.removed : op.added;
    const ids = new Set(rm.map((it) => it.id));
    const items = (this.pages.get(op.page) || []).filter((it) => !ids.has(it.id)).concat(ad);
    this._setItems(op.page, items);
    this.renderPage(op.page);
  }
  _commit(op) { this._apply(op, false); this._pushUndo(op); }
  _pushUndo(op) {
    this.undoStack.push(op);
    if (this.undoStack.length > MAX_UNDO) this.undoStack.shift();
    this.redoStack = [];
    this._notifyUndo();
  }
  undo() {
    const op = this.undoStack.pop(); if (!op) return;
    this.clearSelection(); this._apply(op, true); this.redoStack.push(op); this._notifyUndo();
    this._reveal(op.page);
  }
  redo() {
    const op = this.redoStack.pop(); if (!op) return;
    this.clearSelection(); this._apply(op, false); this.undoStack.push(op); this._notifyUndo();
    this._reveal(op.page);
  }
  _reveal(page) { if (!this.viewer.views.has(page - 1)) this.viewer.goTo(page); }
  _notifyUndo() { this.onUndoChange?.(this.undoStack.length > 0, this.redoStack.length > 0); }
  _notifyPages() { this.onInkPagesChange?.(new Set(this.pages.keys())); }

  // ---------- 자동저장 ----------
  _markDirty(page) {
    this.dirty.add(page);
    this.onStatus?.('saving');
    clearTimeout(this.flushTimer);
    // 첫 변경은 바로, 이어지는 변경은 0.5초 모아서
    const wait = performance.now() - this.lastFlush > 500 ? 0 : 500;
    this.flushTimer = setTimeout(() => this.flushNow(), wait);
  }
  async flushNow() {
    clearTimeout(this.flushTimer);
    if (this.flushing) { await this.flushing; }
    if (!this.dirty.size || !this.docId) return;
    const docId = this.docId, list = [...this.dirty];
    this.dirty.clear();
    this.lastFlush = performance.now();
    this.flushing = (async () => {
      try {
        for (const page of list) {
          const items = this.pages.get(page);
          if (items?.length) await dbPut('pages', { docId, page, items });
          else await dbDel('pages', [docId, page]);
        }
        if (!this.dirty.size) this.onStatus?.('saved');
      } catch (err) {
        console.error(err);
        list.forEach((p) => this.dirty.add(p));
        this.onStatus?.('error');
        this.toast?.('필기를 저장하지 못했습니다. 기기 저장 공간을 확인해 주세요.', 5000);
      }
    })();
    await this.flushing;
    this.flushing = false;
    if (this.dirty.size) this._markDirty([...this.dirty][0]);
  }

  // ---------- 펜 전용 모드에서 손가락 스크롤(관성 포함) ----------
  _startScroll(e) {
    cancelAnimationFrame(this._kin);
    this.scroll = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(), vx: 0, vy: 0 };
  }
  _moveScroll(e) {
    const s = this.scroll, sc = this.viewer.scroller, now = performance.now();
    const dx = e.clientX - s.x, dy = e.clientY - s.y, dt = Math.max(1, now - s.t);
    sc.scrollLeft -= dx; sc.scrollTop -= dy;
    s.vx = 0.8 * (dx / dt) + 0.2 * s.vx; s.vy = 0.8 * (dy / dt) + 0.2 * s.vy;
    s.x = e.clientX; s.y = e.clientY; s.t = now;
  }
  _endScroll(cancelled) {
    const s = this.scroll; this.scroll = null;
    if (cancelled || performance.now() - s.t > 80) return;
    let vx = s.vx * 16, vy = s.vy * 16;
    const sc = this.viewer.scroller;
    const step = () => {
      if (Math.abs(vx) < 0.5 && Math.abs(vy) < 0.5) return;
      sc.scrollLeft -= vx; sc.scrollTop -= vy; vx *= 0.94; vy *= 0.94;
      this._kin = requestAnimationFrame(step);
    };
    this._kin = requestAnimationFrame(step);
  }
}

// ---------- 계산 도우미 ----------
function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  let t = l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}
function pointInPoly(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function inBox(x, y, b) { return x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3]; }
function translateItem(it, dx, dy) {
  if (it.tool === 'text') return { ...it, x: r1(it.x + dx), y: r1(it.y + dy) };
  const pts = it.pts.slice();
  for (let k = 0; k < pts.length; k += 3) { pts[k] = r1(pts[k] + dx); pts[k + 1] = r1(pts[k + 1] + dy); }
  return { ...it, pts };
}
// 부분 지우개: 지우개 원 안의 점을 빼고 남은 구간을 새 선들로
function splitStroke(it, x, y, r) {
  const src = it.pts, dense = [];
  const step = Math.max(0.5, r / 3);
  for (let k = 0; k < src.length; k += 3) {
    if (k > 0) {
      const ax = src[k - 3], ay = src[k - 2], ap = src[k - 1], bx = src[k], by = src[k + 1], bp = src[k + 2];
      const n = Math.floor(Math.hypot(bx - ax, by - ay) / step);
      for (let s = 1; s < n; s++) { const t = s / n; dense.push(r1(ax + (bx - ax) * t), r1(ay + (by - ay) * t), ap + (bp - ap) * t); }
    }
    dense.push(src[k], src[k + 1], src[k + 2]);
  }
  const rr = r + it.size / 2, pieces = [];
  let cur = [];
  for (let k = 0; k < dense.length; k += 3) {
    if (Math.hypot(dense[k] - x, dense[k + 1] - y) <= rr) { if (cur.length) pieces.push(cur); cur = []; }
    else cur.push(dense[k], dense[k + 1], dense[k + 2]);
  }
  if (cur.length) pieces.push(cur);
  return pieces.filter((p) => p.length >= 6).map((pts) => ({ ...it, id: uid(), pts }));
}

// PDF 표시: range 읽기 + 가상 스크롤 + 확대/축소
import * as pdfjsLib from '../vendor/pdfjs/pdf.min.mjs';

const VENDOR = new URL('../vendor/pdfjs/', import.meta.url).href;
pdfjsLib.GlobalWorkerOptions.workerSrc = VENDOR + 'pdf.worker.min.mjs';

const GAP = 12;               // 페이지 사이 간격(px)
const MARGIN = 12;            // 좌우 여백(px)
const KEEP = 2;               // 보이는 범위 앞뒤로 유지할 페이지 수
const MAX_DPR = 2;            // 고해상도 상한
const MAX_PIXELS = 12e6;      // 캔버스 1장 최대 픽셀(메모리 보호)
const MIN_ZOOM = 0.25, MAX_ZOOM = 6;
const CHUNK = 256 * 1024;     // range 읽기 단위

// ---------- 작업 순서 관리: 본문 렌더(high) 먼저, 썸네일(low)은 남는 시간에 ----------
export const scheduler = {
  high: [], low: [], running: false,
  add(fn, low = false) { (low ? this.low : this.high).push(fn); this.pump(); },
  clearLow() { this.low.length = 0; },
  async pump() {
    if (this.running) return;
    this.running = true;
    while (this.high.length || this.low.length) {
      const fn = this.high.length ? this.high.shift() : this.low.shift();
      try { await fn(); } catch (e) { if (e?.name !== 'RenderingCancelledException') console.warn(e); }
    }
    this.running = false;
  },
};

// ---------- Blob을 필요한 구간만 잘라 pdf.js에 넘기는 전송기 ----------
class BlobRangeTransport extends pdfjsLib.PDFDataRangeTransport {
  constructor(blob, initial) { super(blob.size, initial); this.blob = blob; this.closed = false; }
  requestDataRange(begin, end) {
    this.blob.slice(begin, end).arrayBuffer()
      .then((buf) => { if (!this.closed) this.onDataRange(begin, new Uint8Array(buf)); })
      .catch((e) => { if (!this.closed) console.warn('range read failed', e); });
  }
  abort() { this.closed = true; }
}

export async function loadPdf(blob, askPassword) {
  const initial = new Uint8Array(await blob.slice(0, Math.min(blob.size, CHUNK)).arrayBuffer());
  const task = pdfjsLib.getDocument({
    range: new BlobRangeTransport(blob, initial),
    length: blob.size,
    rangeChunkSize: CHUNK,
    disableAutoFetch: true,
    disableStream: true,
    cMapUrl: VENDOR + 'cmaps/',
    cMapPacked: true,
    standardFontDataUrl: VENDOR + 'standard_fonts/',
    wasmUrl: VENDOR + 'wasm/',
    iccUrl: VENDOR + 'iccs/',
    isEvalSupported: false,
    enableScripting: false,
  });
  task.onPassword = (update, reason) => {
    const pw = askPassword(reason === pdfjsLib.PasswordResponses?.INCORRECT_PASSWORD);
    if (pw == null) task.destroy(); else update(pw);
  };
  return task.promise;
}

// ---------- 뷰어 ----------
export class Viewer {
  constructor({ scroller, pagesEl, onPageChange, onZoomChange, onTap, onPageRendered, onViewCreated, onViewRendered, onViewReleased, tapEnabled }) {
    Object.assign(this, { scroller, pagesEl, onPageChange, onZoomChange, onTap, onPageRendered, onViewCreated, onViewRendered, onViewReleased, tapEnabled });
    this.pdf = null; this.views = new Map(); this.sizes = []; this.tops = [];
    this.zoom = 1; this.avail = 600; this.current = 1; this.paused = false;
    this._raf = 0; this._gen = 0;
    scroller.addEventListener('scroll', () => this.requestUpdate(), { passive: true });
    new ResizeObserver(() => this.pdf && this.relayout({ keepPage: true })).observe(scroller);
    this._bindGestures();
  }

  // 페이지마다 폭 맞춤 × 사용자 확대 → 모든 페이지가 같은 화면 폭(가로 페이지 포함)
  get width() { return this.avail * this.zoom; }
  scaleOf(i) { return this.width / this.sizes[i].w; }

  async open(pdf, { page = 1, zoom = 1 } = {}) {
    this.close();
    this.pdf = pdf; this._gen++;
    const p1 = await pdf.getPage(1);
    const vp = p1.getViewport({ scale: 1 });
    this.sizes = Array.from({ length: pdf.numPages }, () => ({ w: vp.width, h: vp.height, known: false }));
    this.sizes[0].known = true;
    this.zoom = clamp(zoom, MIN_ZOOM, MAX_ZOOM);
    this.relayout();
    this.goTo(page, false);
    this.update();
  }

  close() {
    for (const v of this.views.values()) this._release(v);
    this.views.clear();
    scheduler.high.length = 0; scheduler.clearLow();
    this.pagesEl.style.height = '0px';
    if (this.pdf) { const p = this.pdf; this.pdf = null; Promise.resolve((p.loadingTask || p).destroy?.()).catch(() => {}); }
  }

  // 실제 크기가 다른 페이지를 발견하면 반영(위쪽 페이지면 스크롤 보정)
  noteSize(i, w, h) {
    const s = this.sizes[i];
    if (!s || s.known) return;
    s.known = true;
    if (Math.abs(s.w - w) < 0.5 && Math.abs(s.h - h) < 0.5) return;
    const before = this.tops[i + 1];
    const above = before !== undefined && before <= this.scroller.scrollTop;
    s.w = w; s.h = h;
    this.relayout();
    if (above) this.scroller.scrollTop += this.tops[i + 1] - before;
  }

  relayout({ keepPage = false } = {}) {
    if (!this.pdf) return;
    const anchor = keepPage ? this._anchor() : null;
    this.avail = Math.max(200, this.scroller.clientWidth - MARGIN * 2);
    const W = this.width;
    let y = GAP;
    this.tops = new Array(this.sizes.length + 1);
    for (let i = 0; i < this.sizes.length; i++) {
      this.tops[i] = y;
      y += this.sizes[i].h * (W / this.sizes[i].w) + GAP;
    }
    this.tops[this.sizes.length] = y;
    this.contentW = Math.max(this.scroller.clientWidth, W + MARGIN * 2);
    this.pagesEl.style.height = y + 'px';
    this.pagesEl.style.width = this.contentW + 'px';
    for (const v of this.views.values()) this._place(v);
    if (anchor) this._restore(anchor);
    this.requestUpdate();
  }

  _anchor() {
    const y = this.scroller.scrollTop;
    const i = this.pageIndexAt(y);
    return { i, frac: (y - this.tops[i]) / (this.tops[i + 1] - this.tops[i]) };
  }
  _restore({ i, frac }) {
    this.scroller.scrollTop = this.tops[i] + frac * (this.tops[i + 1] - this.tops[i]);
  }

  pageIndexAt(y) {
    let lo = 0, hi = this.sizes.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.tops[mid] <= y) lo = mid; else hi = mid - 1;
    }
    return lo;
  }

  goTo(page, smooth = false) {
    if (!this.pdf) return;
    const i = clamp(page, 1, this.sizes.length) - 1;
    this.scroller.scrollTo({ top: this.tops[i] - GAP / 2, behavior: smooth ? 'smooth' : 'auto' });
    this._setCurrent(i + 1);
    this.requestUpdate();
  }

  requestUpdate() {
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => { this._raf = 0; this.update(); });
  }

  update() {
    if (!this.pdf) return;
    const st = this.scroller.scrollTop, vh = this.scroller.clientHeight;
    const first = this.pageIndexAt(st), last = this.pageIndexAt(st + vh);
    this._setCurrent(this.pageIndexAt(st + vh * 0.4) + 1);
    const from = Math.max(0, first - KEEP), to = Math.min(this.sizes.length - 1, last + KEEP);

    for (const [i, v] of this.views) if (i < from || i > to) { this._release(v); this.views.delete(i); }
    for (let i = from; i <= to; i++) if (!this.views.has(i)) this.views.set(i, this._create(i));
    if (this.paused) return;   // 빠른 스크롤바를 끄는 중에는 자리만 잡고 그리지 않음

    // 보이는 페이지 먼저, 그다음 앞뒤 페이지
    const order = [];
    for (let i = first; i <= last; i++) order.push(i);
    for (let k = 1; k <= KEEP; k++) { order.push(last + k); order.push(first - k); }
    for (const i of order) {
      const v = this.views.get(i);
      if (v && v.renderedScale !== this.scaleOf(i) && !v.queued) this._queue(v);
    }
  }

  _setCurrent(p) {
    if (p === this.current) return;
    this.current = p;
    this.onPageChange?.(p);
  }

  _create(i) {
    const div = document.createElement('div');
    div.className = 'page';
    div.dataset.page = String(i + 1);
    const num = document.createElement('span');
    num.className = 'page-num';
    num.textContent = String(i + 1);
    div.appendChild(num);
    this.pagesEl.appendChild(div);
    const v = { i, div, canvas: null, task: null, renderedScale: 0, queued: false, gen: this._gen };
    this._place(v);
    this.onViewCreated?.(v);
    return v;
  }

  _place(v) {
    const s = this.sizes[v.i], sc = this.scaleOf(v.i);
    const w = s.w * sc, h = s.h * sc;
    Object.assign(v.div.style, {
      top: this.tops[v.i] + 'px',
      left: Math.round((this.contentW - w) / 2) + 'px',
      width: w + 'px', height: h + 'px',
    });
  }

  _queue(v) {
    v.queued = true;
    scheduler.add(() => this._render(v));
  }

  async _render(v) {
    v.queued = false;
    if (!this.pdf || v.gen !== this._gen || this.views.get(v.i) !== v || this.paused) return;
    if (v.renderedScale === this.scaleOf(v.i)) return;
    const page = await this.pdf.getPage(v.i + 1);
    if (this.views.get(v.i) !== v) return;
    const base = page.getViewport({ scale: 1 });
    this.noteSize(v.i, base.width, base.height);
    const s = this.sizes[v.i];
    const scale = this.scaleOf(v.i);
    let px = scale * Math.min(window.devicePixelRatio || 1, MAX_DPR);
    if (s.w * px * s.h * px > MAX_PIXELS) px = Math.sqrt(MAX_PIXELS / (s.w * s.h));
    const vp = page.getViewport({ scale: px });
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(vp.width); canvas.height = Math.floor(vp.height);
    canvas.className = 'pdf-canvas';
    const ctx = canvas.getContext('2d', { alpha: false });
    v.task = page.render({ canvasContext: ctx, viewport: vp });
    const t0 = performance.now();
    try { await v.task.promise; } catch (e) { canvas.width = canvas.height = 0; v.task = null; throw e; }
    v.task = null;
    if (this.views.get(v.i) !== v) { canvas.width = canvas.height = 0; return; }
    // 새 캔버스로 바꿔 끼움(빈 화면 깜빡임 없음)
    if (v.canvas) { v.canvas.width = v.canvas.height = 0; v.canvas.remove(); }
    v.div.insertBefore(canvas, v.div.firstChild);
    v.canvas = canvas; v.renderedScale = scale;
    v.div.classList.add('rendered');
    this.onViewRendered?.(v);
    this.onPageRendered?.(v.i + 1, canvas, performance.now() - t0);
    // 확대 비율이 그사이 바뀌었으면 다시 그리기
    if (this.scaleOf(v.i) !== scale) this.requestUpdate();
  }

  _release(v) {
    try { v.task?.cancel(); } catch (e) {}
    if (v.canvas) { v.canvas.width = v.canvas.height = 0; }
    this.onViewReleased?.(v);
    v.div.remove();
    v.canvas = null; v.renderedScale = 0;
  }

  liveCanvasCount() { let n = 0; for (const v of this.views.values()) if (v.canvas) n++; return n; }

  setPaused(p) { this.paused = p; if (!p) this.update(); }

  // 확대/축소: 화면 위 한 점(fx, fy)을 고정한 채로
  setZoom(z, fx = this.scroller.clientWidth / 2, fy = this.scroller.clientHeight / 2) {
    if (!this.pdf) return;
    z = clamp(z, MIN_ZOOM, MAX_ZOOM);
    if (Math.abs(z - this.zoom) < 1e-3) return;
    const sl = this.scroller.scrollLeft, st = this.scroller.scrollTop;
    const i = this.pageIndexAt(st + fy);
    const oldSc = this.scaleOf(i), oldW = this.contentW;
    const inPage = (st + fy - this.tops[i]) / oldSc;
    const xRatio = (sl + fx) / oldW;
    this.zoom = z;
    this.relayout();
    this.scroller.scrollTop = this.tops[i] + inPage * this.scaleOf(i) - fy;
    this.scroller.scrollLeft = xRatio * this.contentW - fx;
    this.onZoomChange?.(this.zoom);
    this.requestUpdate();
  }

  _bindGestures() {
    const sc = this.scroller;
    // 두 손가락 확대: 움직이는 동안은 CSS 확대만, 손을 떼면 실제 다시 그리기
    let pinch = null;
    const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    sc.addEventListener('touchstart', (e) => {
      if (e.touches.length === 2 && this.pdf) {
        const r = sc.getBoundingClientRect();
        const cx = (e.touches[0].clientX + e.touches[1].clientX) / 2 - r.left;
        const cy = (e.touches[0].clientY + e.touches[1].clientY) / 2 - r.top;
        pinch = { d0: dist(e.touches), cx, cy, ratio: 1, dx: 0, dy: 0 };
        this.pagesEl.style.transformOrigin = `${sc.scrollLeft + cx}px ${sc.scrollTop + cy}px`;
        this._tapCancel = true;
      }
    }, { passive: true });
    sc.addEventListener('touchmove', (e) => {
      if (!pinch || e.touches.length !== 2) return;
      e.preventDefault();
      const z = clamp(this.zoom * dist(e.touches) / pinch.d0, MIN_ZOOM, MAX_ZOOM);
      pinch.ratio = z / this.zoom;
      const r = sc.getBoundingClientRect();
      pinch.dx = (e.touches[0].clientX + e.touches[1].clientX) / 2 - r.left - pinch.cx;
      pinch.dy = (e.touches[0].clientY + e.touches[1].clientY) / 2 - r.top - pinch.cy;
      this.pagesEl.style.transform = `translate(${pinch.dx}px, ${pinch.dy}px) scale(${pinch.ratio})`;
    }, { passive: false });
    const endPinch = () => {
      if (!pinch) return;
      const p = pinch; pinch = null;
      this.pagesEl.style.transform = '';
      this.setZoom(this.zoom * p.ratio, p.cx, p.cy);
      sc.scrollLeft -= p.dx; sc.scrollTop -= p.dy;
    };
    sc.addEventListener('touchend', (e) => { if (e.touches.length < 2) endPinch(); });
    sc.addEventListener('touchcancel', endPinch);

    // PC: Ctrl + 휠 확대
    sc.addEventListener('wheel', (e) => {
      if (!e.ctrlKey || !this.pdf) return;
      e.preventDefault();
      const r = sc.getBoundingClientRect();
      this.setZoom(this.zoom * Math.exp(-e.deltaY * 0.0025), e.clientX - r.left, e.clientY - r.top);
    }, { passive: false });

    // 한 번 탭 = 도구막대 숨김/표시, 두 번 탭 = 폭 맞춤
    let down = null, lastTap = 0, tapTimer = 0;
    sc.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      down = { x: e.clientX, y: e.clientY, t: performance.now() };
      this._tapCancel = false;
    });
    sc.addEventListener('pointerup', (e) => {
      if (!down || this._tapCancel) { down = null; return; }
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
      const long = performance.now() - down.t > 400;
      down = null;
      if (moved > 10 || long || e.target.closest('button,input,a')) return;
      if (this.tapEnabled && !this.tapEnabled()) return;
      const now = performance.now();
      if (now - lastTap < 300) {
        clearTimeout(tapTimer); lastTap = 0;
        const r = sc.getBoundingClientRect();
        this.setZoom(1, e.clientX - r.left, e.clientY - r.top);
        return;
      }
      lastTap = now;
      tapTimer = setTimeout(() => this.onTap?.(), 300);
    });
    sc.addEventListener('pointercancel', () => { down = null; });
  }
}

export function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }

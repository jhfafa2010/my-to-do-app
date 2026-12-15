// 페이지 찾기: 썸네일 패널 · 빠른 스크롤바 · 페이지 번호 이동
import { scheduler, clamp } from './viewer.js';

const THUMB_W = 160;

// ---------- 썸네일 패널 (보이는 것만 지연 생성) ----------
export class Thumbnails {
  constructor({ listEl, viewer, onPick }) {
    Object.assign(this, { listEl, viewer, onPick });
    this.urls = new Map(); this.items = []; this.gen = 0;
    this.io = new IntersectionObserver((entries) => {
      for (const en of entries) {
        if (!en.isIntersecting) continue;
        const i = Number(en.target.dataset.i);
        this.io.unobserve(en.target);
        this._queue(i);
      }
    }, { root: listEl, rootMargin: '300px 0px' });
  }

  build(pdf, sizes) {
    this.clear();
    const gen = ++this.gen;
    this.pdf = pdf;
    const frag = document.createDocumentFragment();
    for (let i = 0; i < sizes.length; i++) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'thumb';
      btn.dataset.i = String(i);
      btn.title = `${i + 1}쪽으로 이동`;
      const box = document.createElement('div');
      box.className = 'thumb-img';
      box.style.aspectRatio = `${sizes[i].w} / ${sizes[i].h}`;
      const label = document.createElement('span');
      label.className = 'thumb-num';
      label.textContent = String(i + 1);
      btn.append(box, label);
      if (this.inked?.has(i + 1)) btn.classList.add('has-ink');
      btn.addEventListener('click', () => this.onPick(i + 1));
      frag.appendChild(btn);
      this.items.push(btn);
    }
    this.listEl.appendChild(frag);
    if (this.listEl.offsetParent) for (const b of this.items) this.io.observe(b);
  }

  // 패널을 열 때 관찰 시작(닫혀 있으면 아무것도 만들지 않음)
  activate() { for (const b of this.items) if (!b.querySelector('img')) this.io.observe(b); }

  _queue(i) {
    const gen = this.gen;
    scheduler.add(async () => {
      if (gen !== this.gen || !this.pdf || this.urls.has(i)) return;
      const page = await this.pdf.getPage(i + 1);
      const base = page.getViewport({ scale: 1 });
      this.viewer.noteSize(i, base.width, base.height);
      const vp = page.getViewport({ scale: (THUMB_W * Math.min(devicePixelRatio || 1, 2)) / base.width });
      const c = document.createElement('canvas');
      c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
      await page.render({ canvasContext: c.getContext('2d', { alpha: false }), viewport: vp }).promise;
      const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.7));
      c.width = c.height = 0;
      if (gen !== this.gen || !blob) return;
      const url = URL.createObjectURL(blob);
      this.urls.set(i, url);
      const img = new Image();
      img.alt = ''; img.decoding = 'async'; img.src = url;
      const box = this.items[i]?.querySelector('.thumb-img');
      if (box) { box.style.aspectRatio = `${base.width} / ${base.height}`; box.appendChild(img); }
    }, true);
  }

  setInked(set) {
    this.inked = set;
    this.items.forEach((b, i) => b.classList.toggle('has-ink', set.has(i + 1)));
  }

  setCurrent(p) {
    this.items[this.cur]?.classList.remove('current');
    this.cur = p - 1;
    const b = this.items[this.cur];
    if (!b) return;
    b.classList.add('current');
    if (this.listEl.offsetParent) {
      const r = b.getBoundingClientRect(), lr = this.listEl.getBoundingClientRect();
      if (r.top < lr.top || r.bottom > lr.bottom) b.scrollIntoView({ block: 'center' });
    }
  }

  clear() {
    this.gen++;
    scheduler.clearLow();
    this.io.disconnect();
    for (const u of this.urls.values()) URL.revokeObjectURL(u);
    this.urls.clear(); this.items = [];
    this.listEl.replaceChildren();
    this.pdf = null;
  }
}

// ---------- 오른쪽 빠른 스크롤바 ----------
export class FastScrollbar {
  constructor({ trackEl, thumbEl, bubbleEl, viewer }) {
    Object.assign(this, { trackEl, thumbEl, bubbleEl, viewer });
    const sc = viewer.scroller;
    sc.addEventListener('scroll', () => { if (!this.dragging) this.sync(); this._flash(); }, { passive: true });
    let rect = null;
    const move = (e) => {
      const ratio = clamp((e.clientY - rect.top - this.thumbEl.offsetHeight / 2) / (rect.height - this.thumbEl.offsetHeight), 0, 1);
      const max = sc.scrollHeight - sc.clientHeight;
      sc.scrollTop = ratio * max;
      this._pos(ratio);
      const p = viewer.pageIndexAt(sc.scrollTop + sc.clientHeight * 0.4) + 1;
      this.bubbleEl.textContent = `${p} / ${viewer.sizes.length}`;
      this.bubbleEl.style.top = this.thumbEl.style.top;
    };
    trackEl.addEventListener('pointerdown', (e) => {
      if (!viewer.pdf) return;
      e.preventDefault();
      trackEl.setPointerCapture(e.pointerId);
      rect = trackEl.getBoundingClientRect();
      this.dragging = true;
      viewer.setPaused(true);
      trackEl.classList.add('active');
      this.bubbleEl.hidden = false;
      move(e);
    });
    trackEl.addEventListener('pointermove', (e) => { if (this.dragging) move(e); });
    const end = () => {
      if (!this.dragging) return;
      this.dragging = false;
      this.bubbleEl.hidden = true;
      trackEl.classList.remove('active');
      viewer.setPaused(false);
    };
    trackEl.addEventListener('pointerup', end);
    trackEl.addEventListener('pointercancel', end);
  }
  sync() {
    const sc = this.viewer.scroller;
    const max = sc.scrollHeight - sc.clientHeight;
    this._pos(max > 0 ? sc.scrollTop / max : 0);
  }
  _pos(ratio) {
    const h = this.trackEl.clientHeight - this.thumbEl.offsetHeight;
    this.thumbEl.style.top = Math.round(ratio * h) + 'px';
  }
  _flash() {
    this.trackEl.classList.add('show');
    clearTimeout(this._t);
    this._t = setTimeout(() => this.trackEl.classList.remove('show'), 1500);
  }
}

// ---------- "23 / 512" 누르면 번호 입력 ----------
export function bindPageJump({ indicatorBtn, inputEl, viewer }) {
  const open = () => {
    if (!viewer.pdf) return;
    indicatorBtn.hidden = true;
    inputEl.hidden = false;
    inputEl.max = String(viewer.sizes.length);
    inputEl.value = '';
    inputEl.placeholder = String(viewer.current);
    inputEl.focus();
  };
  const close = (go) => {
    if (inputEl.hidden) return;
    const n = parseInt(inputEl.value, 10);
    inputEl.hidden = true;
    indicatorBtn.hidden = false;
    if (go && Number.isFinite(n)) viewer.goTo(n);
  };
  indicatorBtn.addEventListener('click', open);
  inputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') close(true);
    else if (e.key === 'Escape') close(false);
  });
  inputEl.addEventListener('blur', () => close(true));
  return { open };
}

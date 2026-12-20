// 찾기: 본문 검색 · 목차 · 북마크 · 필기한 페이지 목록
import { dbAllByDoc, dbPut, dbDel } from './db.js';

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

// ---------- 본문 검색 ----------
export class Search {
  constructor({ viewer, listEl, inputEl, statusEl }) {
    Object.assign(this, { viewer, listEl, inputEl, statusEl });
    this.texts = new Map();   // 페이지 → { s, spans:[[start,end,item]], vp }
    this.query = ''; this.run = 0; this.pdf = null; this.converted = false;
    let t = 0;
    inputEl.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => this.start(inputEl.value), 350); });
    inputEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { clearTimeout(t); this.start(inputEl.value, true); } });
  }
  reset(pdf) {
    this.pdf = pdf; this.texts.clear(); this.run++; this.query = '';
    this.inputEl.value = ''; this.listEl.replaceChildren(); this.statusEl.textContent = '';
    this.clearMarks();
  }

  async _text(p) {
    if (this.texts.has(p)) return this.texts.get(p);
    const page = await this.pdf.getPage(p);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    let s = ''; const spans = [];
    for (const it of tc.items) {
      if (!it.str) { if (it.hasEOL) s += ' '; continue; }
      spans.push([s.length, s.length + it.str.length, it]);
      s += it.str;
      if (it.hasEOL) s += ' ';
    }
    const rec = { s, low: s.toLowerCase(), spans, vp };
    this.texts.set(p, rec);
    return rec;
  }

  async start(q, force = false) {
    q = q.trim();
    if (!this.pdf || (q === this.query && !force)) return;
    const run = ++this.run;
    this.query = q;
    this.listEl.replaceChildren();
    this.clearMarks();
    if (q.length < 1) { this.statusEl.textContent = ''; return; }
    const ql = q.toLowerCase(), n = this.pdf.numPages;
    let found = 0, shown = 0;
    for (let p = 1; p <= n; p++) {
      if (run !== this.run) return;
      if (p % 10 === 1) this.statusEl.textContent = `검색 중… ${p}/${n}쪽 · ${found}건`;
      let rec;
      try { rec = await this._text(p); } catch (e) { continue; }
      let i = rec.low.indexOf(ql);
      let first = true;
      while (i >= 0) {
        found++;
        if (shown < 300) {
          shown++;
          const b = el('button', 'res');
          b.type = 'button'; b.title = `${p}쪽으로 이동`;
          const pg = el('span', 'res-page', `${p}쪽`);
          const sn = el('span', 'res-snip');
          const a = Math.max(0, i - 18);
          sn.append(document.createTextNode((a > 0 ? '…' : '') + rec.s.slice(a, i)));
          sn.append(el('mark', null, rec.s.slice(i, i + q.length)));
          sn.append(document.createTextNode(rec.s.slice(i + q.length, i + q.length + 30)));
          b.append(pg, sn);
          b.addEventListener('click', () => this.viewer.goTo(p));
          this.listEl.appendChild(b);
        }
        if (first) { first = false; const v = this.viewer.views.get(p - 1); if (v) this.decorate(v); }
        i = rec.low.indexOf(ql, i + ql.length);
      }
      if (p % 5 === 0) await new Promise((r) => setTimeout(r, 0));   // 화면이 멈추지 않도록 양보
    }
    if (run !== this.run) return;
    this.statusEl.textContent = found ? `${found}건${found > shown ? ` (앞 ${shown}건 표시)` : ''}` : (this.converted ? '찾는 글자가 없습니다 (변환본은 글자 검색 미지원)' : '찾는 글자가 없습니다');
  }

  // 보이는 페이지에 강조 표시
  decorate(v) {
    v.div.querySelectorAll('.hit').forEach((h) => h.remove());
    const rec = this.texts.get(v.i + 1), q = this.query.toLowerCase();
    if (!rec || !q) return;
    const s = this.viewer.sizes[v.i];
    let i = rec.low.indexOf(q);
    while (i >= 0) {
      const end = i + q.length;
      for (const [a, b, it] of rec.spans) {
        if (b <= i || a >= end) continue;
        const m = mul(rec.vp.transform, it.transform);
        const fh = Math.hypot(m[2], m[3]) || 10;
        const len = it.str.length || 1;
        const from = Math.max(i, a) - a, to = Math.min(end, b) - a;
        const left = m[4] + (it.width * from) / len, width = (it.width * (to - from)) / len;
        const h = el('div', 'hit');
        Object.assign(h.style, {
          left: (left / s.w) * 100 + '%', top: ((m[5] - fh) / s.h) * 100 + '%',
          width: (width / s.w) * 100 + '%', height: ((fh * 1.25) / s.h) * 100 + '%',
        });
        v.div.appendChild(h);
      }
      i = rec.low.indexOf(q, end);
    }
  }
  clearMarks() { document.querySelectorAll('.page .hit').forEach((h) => h.remove()); }
}
function mul(a, b) {
  return [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
}

// ---------- 목차 ----------
export async function buildOutline(pdf, listEl, viewer) {
  listEl.replaceChildren();
  let outline = null;
  try { outline = await pdf.getOutline(); } catch (e) {}
  if (!outline?.length) { listEl.appendChild(el('p', 'empty-note', '이 PDF에는 목차 정보가 없습니다. 검색이나 북마크를 이용하세요.')); return; }
  const go = async (dest) => {
    try {
      const d = typeof dest === 'string' ? await pdf.getDestination(dest) : dest;
      if (!d) return;
      const idx = typeof d[0] === 'object' ? await pdf.getPageIndex(d[0]) : d[0];
      viewer.goTo(idx + 1);
    } catch (e) {}
  };
  const make = (items, depth) => {
    for (const it of items) {
      const b = el('button', 'toc', it.title || '(제목 없음)');
      b.type = 'button'; b.style.paddingLeft = 10 + depth * 14 + 'px';
      b.title = it.title || '';
      if (it.dest) b.addEventListener('click', () => go(it.dest)); else b.disabled = true;
      listEl.appendChild(b);
      if (it.items?.length && depth < 4) make(it.items, depth + 1);
    }
  };
  make(outline, 0);
}

// ---------- 북마크 ----------
export class Bookmarks {
  constructor({ listEl, viewer, onChange }) { Object.assign(this, { listEl, viewer, onChange }); this.items = []; this.docId = null; }
  async load(docId) {
    this.docId = docId;
    this.items = (await dbAllByDoc('bookmarks', docId)).sort((a, b) => a.page - b.page);
    this.render();
  }
  has(page) { return this.items.some((b) => b.page === page); }
  async toggle(page) {
    if (!this.docId) return;
    if (this.has(page)) { await dbDel('bookmarks', [this.docId, page]); this.items = this.items.filter((b) => b.page !== page); }
    else {
      const b = { docId: this.docId, page, name: `${page}쪽`, created: Date.now() };
      await dbPut('bookmarks', b);
      this.items.push(b); this.items.sort((a, c) => a.page - c.page);
    }
    this.render();
  }
  async rename(b) {
    const name = prompt('북마크 이름', b.name);
    if (name == null) return;
    b.name = name.trim().slice(0, 60) || `${b.page}쪽`;
    await dbPut('bookmarks', b);
    this.render();
  }
  render() {
    this.listEl.replaceChildren();
    if (!this.items.length) this.listEl.appendChild(el('p', 'empty-note', '북마크가 없습니다. 위쪽 ☆ 버튼(B)을 누르면 지금 페이지가 추가됩니다.'));
    for (const b of this.items) {
      const row = el('div', 'bm');
      const go = el('button', 'bm-go'); go.type = 'button'; go.title = `${b.page}쪽으로 이동`;
      go.append(el('span', 'bm-name', b.name), el('span', 'bm-page', `${b.page}쪽`));
      go.addEventListener('click', () => this.viewer.goTo(b.page));
      const ren = el('button', 'bm-btn', '✎'); ren.type = 'button'; ren.title = '이름 바꾸기';
      ren.addEventListener('click', () => this.rename(b));
      const del = el('button', 'bm-btn', '✕'); del.type = 'button'; del.title = '북마크 삭제';
      del.addEventListener('click', async () => { await dbDel('bookmarks', [b.docId, b.page]); this.items = this.items.filter((x) => x !== b); this.render(); });
      row.append(go, ren, del);
      this.listEl.appendChild(row);
    }
    this.onChange?.();
  }
}

// ---------- 필기한 페이지만 ----------
export function renderInkedList(listEl, ink, viewer) {
  listEl.replaceChildren();
  const pages = ink.inkPages();
  if (!pages.length) { listEl.appendChild(el('p', 'empty-note', '아직 필기한 페이지가 없습니다.')); return; }
  for (const p of pages) {
    const n = ink.pages.get(p)?.length || 0;
    const b = el('button', 'res'); b.type = 'button'; b.title = `${p}쪽으로 이동`;
    b.append(el('span', 'res-page', `${p}쪽`), el('span', 'res-snip', `필기 ${n}개`));
    b.addEventListener('click', () => viewer.goTo(p));
    listEl.appendChild(b);
  }
}

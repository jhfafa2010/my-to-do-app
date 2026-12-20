// 문서 → PDF 변환 (100% 기기 내 · 서버 전송 없음)
// 지원: Word(.docx) · PowerPoint(.pptx) · 한글(.hwpx, 기본 .hwp)
// 렌더 방식: 각 페이지를 한국어 시스템 글꼴로 캔버스에 그린 뒤 JPEG로 pdf-lib(PDFDocument)에 넣어 PDF를 만듭니다.
// - 파싱한 문서 내용은 캔버스에만 그리고, 화면에는 textContent로만 표시합니다 (스크립트 실행·HTML 주입 없음).
// - 변환본은 글자가 그림으로 들어가므로 원본 PDF처럼 글자 검색(텍스트 추출)은 되지 않습니다.

const PT_PER_PX = 0.75;          // 96dpi px → PDF pt
const EMU_PER_PX = 9525;         // 1/914400in → px at 96dpi
const HWPUNIT_PER_PX = 75;       // 1/7200in → px at 96dpi
const TWIP_PER_PX = 15;          // 1/1440in → px at 96dpi
const FONT_SANS = '"Noto Sans KR","Noto Sans CJK KR","Malgun Gothic","Apple SD Gothic Neo","NanumGothic","NanumBarunGothic",sans-serif';
const DEFAULT_TEXT = '#111827';
const A4 = { w: 794, h: 1123, margin: 68 };
const MAX_FLOW_PAGES = 400;      // 기기 메모리 보호용 상한

export class ConvertError extends Error {
  constructor(userMessage, detail) {
    super(userMessage);
    this.name = 'ConvertError';
    this.userMessage = userMessage;
    this.detail = detail || '';
  }
}

const EXT_KIND = { pdf: 'pdf', docx: 'docx', pptx: 'pptx', hwpx: 'hwpx', hwp: 'hwp', doc: 'doc', ppt: 'ppt' };

export function detectDocKind(file) {
  const name = (file && file.name) || '';
  const m = /\.([A-Za-z0-9]+)\s*$/.exec(name);
  return (m && EXT_KIND[m[1].toLowerCase()]) || 'unknown';
}

export function kindLabel(kind) {
  return { docx: 'Word(.docx)', pptx: 'PowerPoint(.pptx)', hwpx: '한글(.hwpx)', hwp: '한글(.hwp)' }[kind] || '문서';
}

// 예전 .doc / .ppt 는 브라우저에서 바로 변환할 수 없어 안내 문구를 돌려줍니다.
export function unsupportedMessage(kind) {
  if (kind === 'doc') {
    return {
      title: '예전 Word(.doc) 형식은 바로 열 수 없어요',
      text: '기기 안에서만 변환하기 때문에 예전 Word 형식(.doc)과 PowerPoint(.ppt)은 지원하지 않아요.\n\n'
        + 'Word에서 파일 → 다른 이름으로 저장 → 파일 형식을 .docx로 골라 저장한 뒤 다시 열거나, PDF로 내보낸 파일을 열어 주세요.',
    };
  }
  return {
    title: '예전 PowerPoint(.ppt) 형식은 바로 열 수 없어요',
    text: '기기 안에서만 변환하기 때문에 예전 PowerPoint 형식(.ppt)은 지원하지 않아요.\n\n'
      + 'PowerPoint에서 파일 → 다른 이름으로 저장 → 파일 형식을 .pptx로 골라 저장한 뒤 다시 열거나, PDF로 내보낸 파일을 열어 주세요.',
  };
}

// ---------- 외부 라이브러리(로컬 vendor) 지연 로딩 ----------
const scriptPromises = new Map();
function loadScript(src) {
  if (scriptPromises.has(src)) return scriptPromises.get(src);
  const p = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => resolve();
    s.onerror = () => {
      scriptPromises.delete(src);
      reject(new ConvertError('변환 모듈을 불러오지 못했어요. 인터넷에 연결된 상태에서 앱을 한 번 새로고침해 주세요.'));
    };
    document.head.appendChild(s);
  });
  scriptPromises.set(src, p);
  return p;
}
async function loadJSZip() {
  if (!window.JSZip) await loadScript(new URL('../vendor/jszip.min.js', import.meta.url).href);
  if (!window.JSZip) throw new ConvertError('압축 해제 모듈을 불러오지 못했어요.');
  return window.JSZip;
}
async function loadPdfLib() {
  if (!window.PDFLib) await loadScript(new URL('../vendor/pdf-lib.min.js', import.meta.url).href);
  if (!window.PDFLib) throw new ConvertError('PDF 생성 모듈을 불러오지 못했어요.');
  return window.PDFLib;
}

// ---------- 바이트 · ZIP 도우미 ----------
async function headBytes(file, n = 8) {
  return new Uint8Array(await file.slice(0, Math.min(n, file.size)).arrayBuffer());
}
const isZipMagic = (b) => b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && (b[2] === 3 || b[2] === 5 || b[2] === 7) && (b[3] === 4 || b[3] === 6 || b[3] === 8);
const isCfbMagic = (b) => b.length >= 8 && b[0] === 0xD0 && b[1] === 0xCF && b[2] === 0x11 && b[3] === 0xE0 && b[4] === 0xA1 && b[5] === 0xB1 && b[6] === 0x1A && b[7] === 0xE1;

async function openZip(file, label) {
  const head = await headBytes(file);
  if (!isZipMagic(head)) {
    if (isCfbMagic(head)) {
      throw new ConvertError(`${label} 파일에 암호가 걸려 있거나 예전 형식이에요. 암호를 풀고 다시 저장하거나 PDF로 내보낸 뒤 열어 주세요.`);
    }
    throw new ConvertError(`${label} 파일이 손상되었거나 올바른 형식이 아니에요.`);
  }
  const JSZip = await loadJSZip();
  try {
    return await JSZip.loadAsync(file);
  } catch (e) {
    throw new ConvertError(`${label} 파일의 압축을 풀지 못했어요. 파일이 손상되었을 수 있어요.`);
  }
}

function findZipPath(zip, path) {
  if (!path) return null;
  const direct = zip.files[path];
  if (direct && !direct.dir) return path;
  const clean = path.replace(/^\/+/, '');
  const d2 = zip.files[clean];
  if (d2 && !d2.dir) return clean;
  const low = clean.toLowerCase();
  for (const k of Object.keys(zip.files)) {
    if (k.toLowerCase() === low && !zip.files[k].dir) return k;
  }
  return null;
}
function findZipFile(zip, path) {
  const p = findZipPath(zip, path);
  return p ? zip.file(p) : null;
}

function mimeOf(path) {
  const m = /\.([A-Za-z0-9]+)\s*$/.exec(path || '');
  const map = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp', svg: 'image/svg+xml' };
  return (m && map[m[1].toLowerCase()]) || 'application/octet-stream';
}

function resolveTarget(baseDir, target) {
  if (!target) return '';
  const t = String(target).replace(/\\/g, '/');
  if (/^[a-z]+:\/\//i.test(t)) return t;
  const raw = t.startsWith('/') ? t.slice(1) : `${baseDir}/${t}`;
  const out = [];
  for (const seg of raw.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') out.pop(); else out.push(seg);
  }
  return out.join('/');
}

// ---------- XML 도우미 (접두어와 무관하게 localName으로 찾음) ----------
function parseXml(text, label) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (!doc || !doc.documentElement || doc.getElementsByTagName('parsererror').length) {
    throw new ConvertError(`${label || '문서'}의 내용을 읽지 못했어요. 파일이 손상되었을 수 있어요.`);
  }
  return doc;
}
const lname = (el) => (el && (el.localName || el.tagName) ? String(el.localName || el.tagName).replace(/^.*:/, '') : '');
function childByName(el, name) {
  if (!el || !el.children) return null;
  for (const c of el.children) if (lname(c) === name) return c;
  return null;
}
function childrenByName(el, name) {
  const out = [];
  if (!el || !el.children) return out;
  for (const c of el.children) if (lname(c) === name) out.push(c);
  return out;
}
function descByName(el, name) {
  const out = [];
  if (!el) return out;
  let all;
  try { all = el.getElementsByTagName('*'); } catch (e) { return out; }
  for (let i = 0; i < all.length; i++) if (lname(all[i]) === name) out.push(all[i]);
  return out;
}
function attr(el, name, nsHint) {
  if (!el || !el.attributes) return null;
  if (!nsHint) {
    const v = el.getAttribute(name);
    if (v !== null) return v;
  }
  for (const a of el.attributes) {
    if (a.localName === name && (!nsHint || (a.namespaceURI || '').toLowerCase().includes(nsHint))) return a.value;
  }
  return null;
}
function numAttr(el, name, nsHint) {
  const v = attr(el, name, nsHint);
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

// ---------- 이미지 캐시 ----------
function makeImageCache() {
  const cache = new Map();
  const urls = [];
  return {
    has: (key) => cache.has(key),
    get: (key) => cache.get(key) || null,
    async load(key, bytes, mime) {
      if (cache.has(key)) return cache.get(key);
      const blob = new Blob([bytes], { type: mime || 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      urls.push(url);
      const img = new Image();
      try {
        img.src = url;
        if (img.decode) await img.decode(); else await new Promise((res, rej) => { img.onload = res; img.onerror = rej; });
        cache.set(key, img);
        return img;
      } catch (e) {
        cache.set(key, null);
        return null;
      }
    },
    revoke() { urls.forEach((u) => { try { URL.revokeObjectURL(u); } catch (e) {} }); urls.length = 0; },
  };
}

async function getZipImage(zip, path, cache) {
  if (!path) return null;
  const key = path.toLowerCase();
  if (cache.has(key)) return cache.get(key);
  const real = findZipPath(zip, path);
  if (!real) { cache.load(key, new Uint8Array(0), 'application/octet-stream'); return null; }
  const m = /\.([A-Za-z0-9]+)\s*$/.exec(real);
  const ext = m ? m[1].toLowerCase() : '';
  if (/^(emf|wmf|tif|tiff|pict)$/.test(ext)) return null;   // 브라우저가 못 그리는 그림은 건너뜀
  let bytes;
  try { bytes = await zip.file(real).async('uint8array'); } catch (e) { return null; }
  return cache.load(key, bytes, mimeOf(real));
}

function fitImageSize(img, maxW, maxH, wantW, wantH) {
  const nw = img.naturalWidth || img.width || 300;
  const nh = img.naturalHeight || img.height || 200;
  let w = wantW > 0 ? wantW : (wantH > 0 ? wantH * nw / nh : nw);
  let h = wantH > 0 ? wantH : (wantW > 0 ? wantW * nh / nw : nh);
  if (w <= 0 || h <= 0) { w = nw; h = nh; }
  const k = Math.min(1, maxW / w, maxH / h);
  return { w: Math.max(8, w * k), h: Math.max(8, h * k) };
}

// ---------- 글자 배치(줄바꿈) 공통 ----------
function fontString(style) {
  return `${style.italic ? 'italic ' : ''}${style.bold ? '700' : '400'} ${style.size}px ${style.family || FONT_SANS}`;
}
function normalizeRun(r, defSize) {
  return {
    size: r.size > 0 ? r.size : (defSize || 15),
    bold: !!r.bold, italic: !!r.italic, underline: !!r.underline,
    color: r.color || DEFAULT_TEXT, hl: r.hl || null, family: r.family || FONT_SANS,
  };
}

// runs → 줄 목록. 한국어는 글자 단위, 영문·숫자는 단어 단위로 줄을 바꿉니다.
export function layoutText(ctx, runs, maxW, opts = {}) {
  const lh = opts.lineHeight || 1.6;
  const size = opts.size || 15;
  const lines = [];
  let cur = { parts: [], width: 0, maxSize: 0 };
  let avail = Math.max(20, maxW - (opts.firstLineIndent || 0));
  const pushLine = () => {
    lines.push({ parts: cur.parts, width: cur.width, height: (cur.maxSize || size) * lh, maxSize: cur.maxSize || size, avail });
    cur = { parts: [], width: 0, maxSize: 0 };
    avail = Math.max(20, maxW);
  };
  const append = (text, style, width) => {
    if (!text) return;
    const last = cur.parts[cur.parts.length - 1];
    if (last && last.style === style) { last.text += text; last.width += width; }
    else cur.parts.push({ text, style, width });
    cur.width += width;
    if (style.size > cur.maxSize) cur.maxSize = style.size;
  };
  const measure = (text, style) => { ctx.font = fontString(style); return ctx.measureText(text).width; };

  const tokens = [];
  for (const r of runs || []) {
    const style = normalizeRun(r, size);
    const text = String(r.text == null ? '' : r.text);
    let buf = '';
    const flushBuf = () => { if (buf) { tokens.push({ text: buf, style, word: true }); buf = ''; } };
    for (const ch of text) {
      if (ch === '\n') { flushBuf(); tokens.push({ br: true }); }
      else if (ch === ' ' || ch === '\t') { flushBuf(); tokens.push({ text: ch === '\t' ? '    ' : ' ', style }); }
      else if (/[A-Za-z0-9_@#$%&+\-=/\\.,:;'"()\[\]]/.test(ch)) buf += ch;
      else { flushBuf(); tokens.push({ text: ch, style }); }
    }
    flushBuf();
  }

  for (const t of tokens) {
    if (t.br) { pushLine(); continue; }
    let w = measure(t.text, t.style);
    if (cur.width + w <= avail + 0.5) { append(t.text, t.style, w); continue; }
    if (cur.width > 0) { pushLine(); w = measure(t.text, t.style); }
    if (w <= avail + 0.5) { append(t.text, t.style, w); continue; }
    if (!t.word && /^\s+$/.test(t.text)) continue;
    // 한 단어가 한 줄보다 길면 글자 단위로 쪼갬
    for (const ch of t.text) {
      const cw = measure(ch, t.style);
      if (cur.width + cw > avail + 0.5 && cur.width > 0) pushLine();
      append(ch, t.style, cw);
    }
  }
  if (cur.parts.length || !lines.length) pushLine();
  const height = lines.reduce((s, l) => s + l.height, 0);
  return { lines, height, align: opts.align || 'left' };
}

function paintLine(ctx, line, x, y, boxWidth, align) {
  const usable = line.avail != null ? line.avail : boxWidth;
  const startX = x + Math.max(0, boxWidth - usable);
  let px = startX;
  if (align === 'center') px += Math.max(0, (usable - line.width) / 2);
  else if (align === 'right') px += Math.max(0, usable - line.width);
  const top = y + (line.height - line.maxSize) / 2;
  const baseline = top + line.maxSize * 0.82;
  ctx.textBaseline = 'alphabetic';
  for (const part of line.parts) {
    const st = part.style;
    ctx.font = fontString(st);
    if (st.hl) { ctx.fillStyle = st.hl; ctx.fillRect(px, top + line.maxSize * 0.05, part.width, line.maxSize * 1.05); }
    ctx.fillStyle = st.color;
    ctx.fillText(part.text, px, baseline);
    if (st.underline) { ctx.fillStyle = st.color; ctx.fillRect(px, baseline + Math.max(1, st.size * 0.08), part.width, Math.max(1, st.size * 0.06)); }
    px += part.width;
  }
}

// ---------- 캔버스 → JPEG / PDF ----------
async function canvasJpeg(canvas) {
  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('캔버스를 저장하지 못했습니다'))), 'image/jpeg', 0.88);
  });
  return new Uint8Array(await blob.arrayBuffer());
}

async function buildPdf(pages, meta = {}) {
  const PDFLib = await loadPdfLib();
  const { PDFDocument } = PDFLib;
  const pdf = await PDFDocument.create();
  for (const pg of pages) {
    const img = await pdf.embedJpg(pg.jpeg);
    const page = pdf.addPage([pg.wPt, pg.hPt]);
    page.drawImage(img, { x: 0, y: 0, width: pg.wPt, height: pg.hPt });
  }
  try {
    if (meta.title) pdf.setTitle(String(meta.title).slice(0, 120));
    pdf.setProducer('pdfnote');
    pdf.setCreator('pdfnote');
  } catch (e) {}
  const bytes = await pdf.save();
  return new Blob([bytes], { type: 'application/pdf' });
}

// ---------- 흐르는 문서(docx·hwpx·hwp)용 페이지 렌더러 ----------
class FlowRenderer {
  constructor({ pageW = A4.w, pageH = A4.h, margin = A4.margin, marginX, marginTop, marginBottom, scale = 1.5, onPage } = {}) {
    this.pageW = pageW; this.pageH = pageH;
    this.mx = marginX != null ? marginX : margin;
    this.top = marginTop != null ? marginTop : margin;
    this.mb = marginBottom != null ? marginBottom : margin;
    this.contentW = Math.max(200, pageW - this.mx * 2);
    this.contentBottom = Math.max(200, pageH - this.mb);
    this.scale = Math.min(scale, Math.max(0.8, Math.sqrt(4.5e6 / (pageW * pageH))));
    this.pages = [];
    this.onPage = onPage;
    this.y = this.top; this.atTop = true; this._hasContent = false;
    this._canvas = null; this._ctx = null;
  }
  get ctx() { if (!this._ctx) this._createPage(); return this._ctx; }
  _createPage() {
    const c = document.createElement('canvas');
    c.width = Math.round(this.pageW * this.scale);
    c.height = Math.round(this.pageH * this.scale);
    const ctx = c.getContext('2d', { alpha: false });
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, c.width, c.height);
    ctx.setTransform(this.scale, 0, 0, this.scale, 0, 0);
    ctx.textBaseline = 'alphabetic';
    this._canvas = c; this._ctx = ctx;
    this.y = this.top; this.atTop = true;
  }
  async nextPage() {
    if (this.pages.length >= MAX_FLOW_PAGES) throw new ConvertError(`문서가 너무 커서 한 번에 ${MAX_FLOW_PAGES}쪽까지만 변환할 수 있어요. 나눠서 열어 주세요.`);
    if (this._canvas) {
      if (this._hasContent) {
        const jpeg = await canvasJpeg(this._canvas);
        this.pages.push({ jpeg, wPt: this.pageW * PT_PER_PX, hPt: this.pageH * PT_PER_PX });
      }
      this._canvas.width = 0; this._canvas.height = 0;
    }
    this._createPage();
    this._hasContent = false;
    this.onPage && this.onPage(this.pages.length + 1);
    await new Promise((r) => setTimeout(r, 0));
  }
  async finish() {
    if (this._canvas && this._hasContent) {
      const jpeg = await canvasJpeg(this._canvas);
      this.pages.push({ jpeg, wPt: this.pageW * PT_PER_PX, hPt: this.pageH * PT_PER_PX });
    }
    if (this._canvas) { this._canvas.width = 0; this._canvas.height = 0; }
    this._canvas = null; this._ctx = null;
    return this.pages;
  }

  layoutBlock(b, width) {
    const indentLeft = b.indentLeft || 0;
    return layoutText(this.ctx, b.runs, Math.max(40, width - indentLeft), {
      lineHeight: b.lineHeight || 1.6, align: b.align || 'left',
      size: b.size || 15, firstLineIndent: b.firstLineIndent || 0,
    });
  }

  async drawParagraph(b) {
    const ctx = this.ctx;
    const width = this.contentW;
    const indentLeft = b.indentLeft || 0;
    const layout = this.layoutBlock(b, width);
    if (!this.atTop && b.spaceBefore) this.y += b.spaceBefore;
    for (const line of layout.lines) {
      if (this.y + line.height > this.contentBottom + 0.5 && !this.atTop) await this.nextPage();
      paintLine(ctx, line, this.mx + indentLeft, this.y, Math.max(40, width - indentLeft), b.align || 'left');
      this.y += line.height; this.atTop = false; this._hasContent = true;
    }
    if (b.spaceAfter) this.y += b.spaceAfter;
  }

  _measureBlocks(blocks, width) {
    const ctx = this.ctx;
    let h = 0;
    for (const b of blocks) {
      if (b.type === 'p') {
        const layout = this.layoutBlock(b, width);
        h += (b.spaceBefore || 0) + layout.height + (b.spaceAfter || 0);
      } else if (b.type === 'image') {
        if (!b.img) continue;
        const s = fitImageSize(b.img, width, 100000, b.width, b.height);
        h += s.h + 6;
      } else if (b.type === 'pagebreak') {
        h += 4;
      }
    }
    return h;
  }

  _paintBlocksInBox(blocks, x, y, width, clipH) {
    const ctx = this.ctx;
    ctx.save();
    ctx.beginPath(); ctx.rect(x - 2, y - 2, width + 4, clipH + 4); ctx.clip();
    let cy = y;
    for (const b of blocks) {
      if (b.type === 'p') {
        const layout = this.layoutBlock(b, width);
        cy += b.spaceBefore || 0;
        const indentLeft = b.indentLeft || 0;
        for (const line of layout.lines) { paintLine(ctx, line, x + indentLeft, cy, Math.max(40, width - indentLeft), b.align || 'left'); cy += line.height; }
        cy += b.spaceAfter || 0;
      } else if (b.type === 'image') {
        if (!b.img) continue;
        const s = fitImageSize(b.img, width, 100000, b.width, b.height);
        const ix = x + (b.align === 'center' ? (width - s.w) / 2 : b.align === 'right' ? width - s.w : 0);
        ctx.drawImage(b.img, ix, cy, s.w, s.h);
        cy += s.h + 6;
      }
    }
    ctx.restore();
  }

  async drawTable(tbl) {
    const ctx = this.ctx;
    const PAD = 6;
    const colW = tbl.colWidths;
    const totalW = colW.reduce((a, b) => a + b, 0);
    const spanW = (col, span) => { let w = 0; for (let i = col; i < col + span && i < colW.length; i++) w += colW[i]; return w; };
    const measureRow = (row) => {
      let h = row.isHeader ? 32 : 26;
      for (const cell of row.cells) {
        if (cell.vMerge) continue;
        const w = spanW(cell.col, cell.colSpan) - PAD * 2;
        const blocks = cell.blocks || [];
        cell._h = blocks.length ? this._measureBlocks(blocks, Math.max(20, w)) : 0;
        h = Math.max(h, cell._h + PAD * 2);
      }
      return h;
    };
    const drawRow = (row, h) => {
      const y = this.y;
      let x = this.mx;
      for (const cell of row.cells) {
        const w = spanW(cell.col, cell.colSpan);
        const fill = cell.fill || (row.isHeader ? '#eef2f7' : null);
        if (fill) { ctx.fillStyle = fill; ctx.fillRect(x, y, w, h); }
        x += w;
      }
      ctx.strokeStyle = '#9aa3ad'; ctx.lineWidth = 0.8;
      ctx.strokeRect(this.mx + 0.4, y + 0.4, totalW, h);
      // 가로로 합친 셀 내부의 세로 구분선은 그리지 않음
      const skipCols = new Set();
      for (const cell of row.cells) for (let k = 1; k < cell.colSpan; k++) skipCols.add(cell.col + k);
      ctx.beginPath();
      let gx = this.mx;
      for (let i = 0; i < colW.length - 1; i++) {
        gx += colW[i];
        if (skipCols.has(i + 1)) continue;
        ctx.moveTo(gx, y); ctx.lineTo(gx, y + h);
      }
      ctx.stroke();
      x = this.mx;
      for (const cell of row.cells) {
        const w = spanW(cell.col, cell.colSpan);
        if (!cell.vMerge && cell.blocks && cell.blocks.length) {
          this._paintBlocksInBox(cell.blocks, x + PAD, y + PAD, w - PAD * 2, Math.max(8, h - PAD * 2));
        }
        x += w;
      }
      this.y = y + h; this.atTop = false; this._hasContent = true;
    };
    if (this.y + 24 > this.contentBottom) await this.nextPage();
    else this.y += 6;
    const headerRow = tbl.rows[0] && tbl.rows[0].isHeader ? tbl.rows[0] : null;
    const headerH = headerRow ? measureRow(headerRow) : 0;
    for (let ri = 0; ri < tbl.rows.length; ri++) {
      const row = tbl.rows[ri];
      const h = measureRow(row);
      if (this.y + h > this.contentBottom + 0.5 && !this.atTop) {
        await this.nextPage();
        if (headerRow && ri > 0) drawRow(headerRow, headerH);
      }
      drawRow(row, h);
    }
    this.y += 12;
  }

  async drawImageBlock(b) {
    if (!b.img) return;
    const ctx = this.ctx;
    const maxH = Math.min(this.contentBottom - this.top, 640);
    const s = fitImageSize(b.img, this.contentW, maxH, b.width, b.height);
    if (this.y + s.h > this.contentBottom + 0.5 && !this.atTop) await this.nextPage();
    const x = this.mx + (b.align === 'center' ? (this.contentW - s.w) / 2 : b.align === 'right' ? this.contentW - s.w : 0);
    ctx.drawImage(b.img, x, this.y, s.w, s.h);
    this.y += s.h + 8;
    this.atTop = false; this._hasContent = true;
  }

  async renderBlock(b) {
    if (b.type === 'p') await this.drawParagraph(b);
    else if (b.type === 'pagebreak') { if (!this.atTop) await this.nextPage(); }
    else if (b.type === 'table') await this.drawTable(b);
    else if (b.type === 'image') await this.drawImageBlock(b);
  }
}

async function renderFlowBlocks(blocks, opts, onProgress) {
  const renderer = new FlowRenderer({
    ...opts,
    onPage: (n) => onProgress && onProgress(`문서를 PDF로 변환 중… (${n}쪽째)`, undefined),
  });
  for (let i = 0; i < blocks.length; i++) {
    await renderer.renderBlock(blocks[i]);
    if (i % 25 === 24) { onProgress && onProgress(`문서를 PDF로 변환 중… (${renderer.pages.length + 1}쪽째)`, undefined); await new Promise((r) => setTimeout(r, 0)); }
  }
  const pages = await renderer.finish();
  if (!pages.length) throw new ConvertError('문서에서 변환할 내용을 찾지 못했어요.');
  onProgress && onProgress('PDF 파일을 만드는 중…', 0.96);
  return pages;
}

// =====================================================================
// Word (.docx)
// =====================================================================
const DOCX_HL = {
  yellow: '#fff176', green: '#a5d6a7', cyan: '#80deea', magenta: '#f48fb1', blue: '#90caf9', red: '#ef9a9a',
  darkBlue: '#7986cb', darkCyan: '#4dd0e1', darkGreen: '#81c784', darkMagenta: '#ba68c8', darkRed: '#e57373',
  darkYellow: '#ffe082', gray: '#e0e0e0', lightGray: '#eeeeee', black: '#9e9e9e', white: '#ffffff',
};

async function parseRels(zip, path) {
  const map = new Map();
  const f = findZipFile(zip, path);
  if (!f) return map;
  try {
    const xml = parseXml(await f.async('string'));
    for (const rel of descByName(xml.documentElement, 'Relationship')) {
      const id = attr(rel, 'Id');
      if (!id) continue;
      map.set(id, { target: attr(rel, 'Target') || '', external: (attr(rel, 'TargetMode') || '').toLowerCase() === 'external' });
    }
  } catch (e) {}
  return map;
}

async function parseDocxStyles(zip) {
  const res = { map: new Map(), baseSizePx: 15 };
  const f = findZipFile(zip, 'word/styles.xml');
  if (!f) return res;
  try {
    const xml = parseXml(await f.async('string'));
    const root = xml.documentElement;
    const defCtx = descByName(root, 'rPrDefault')[0];
    if (defCtx) {
      const szEl = descByName(defCtx, 'sz')[0];
      const v = Number(attr(szEl, 'val'));
      if (v > 0) res.baseSizePx = Math.round(v * 0.6667 * 10) / 10;
    }
    const headingSizes = [24, 20, 17, 15.5, 15, 15];
    for (const st of descByName(root, 'style')) {
      const styleId = attr(st, 'styleId') || '';
      const name = attr(childByName(st, 'name'), 'val') || '';
      const rPr = childByName(st, 'rPr');
      let sizePx = 0, bold = false, color = null;
      if (rPr) {
        const v = Number(attr(childByName(rPr, 'sz'), 'val'));
        if (v > 0) sizePx = Math.round(v * 0.6667 * 10) / 10;
        const b = childByName(rPr, 'b');
        if (b && attr(b, 'val') !== '0' && attr(b, 'val') !== 'false') bold = true;
        const c = attr(childByName(rPr, 'color'), 'val');
        if (c && /^[0-9a-fA-F]{6}$/.test(c)) color = '#' + c;
      }
      let heading = 0, title = false;
      const mh = /heading\s*([1-6])/i.exec(name) || /heading\s*([1-6])/i.exec(styleId) || /제목\s*([1-6])/.exec(name);
      if (mh) heading = Number(mh[1]);
      else if (/^title$/i.test(name) || styleId === 'Title' || /^제목$/i.test(name)) title = true;
      if (heading && !sizePx) sizePx = headingSizes[heading - 1];
      if (title && !sizePx) sizePx = 30;
      const pPrSt = childByName(st, 'pPr');
      let styleNum = null;
      if (pPrSt) {
        const npr = childByName(pPrSt, 'numPr');
        if (npr) {
          styleNum = {
            numId: attr(childByName(npr, 'numId'), 'val') || '1',
            ilvl: Number(attr(childByName(npr, 'ilvl'), 'val') || 0) || 0,
          };
        }
      }
      res.map.set(styleId, {
        heading, title, sizePx, bold: bold || heading > 0 || title, color, name, styleNum,
        isList: !!styleNum || /^list\s*(bullet|number|paragraph)/i.test(name) || /^목록/.test(name),
      });
    }
  } catch (e) {}
  return res;
}

async function parseDocxNumbering(zip) {
  const f = findZipFile(zip, 'word/numbering.xml');
  if (!f) return null;
  try {
    const xml = parseXml(await f.async('string'));
    const root = xml.documentElement;
    const abstract = new Map();
    for (const an of descByName(root, 'abstractNum')) {
      const id = attr(an, 'abstractNumId');
      const lvls = [];
      for (const lvl of childrenByName(an, 'lvl')) {
        const ilvl = Number(attr(lvl, 'ilvl')) || 0;
        lvls[ilvl] = { fmt: attr(childByName(lvl, 'numFmt'), 'val') || 'bullet', text: attr(childByName(lvl, 'lvlText'), 'val') || '' };
      }
      abstract.set(id, lvls);
    }
    const nums = new Map();
    for (const num of descByName(root, 'num')) {
      const numId = attr(num, 'numId');
      const ref = attr(childByName(num, 'abstractNumId'), 'val');
      nums.set(numId, abstract.get(ref) || []);
    }
    return nums;
  } catch (e) { return null; }
}

function docxListPrefix(ctx, numId, ilvl) {
  const lvls = ctx.numbering && ctx.numbering.get(numId);
  const info = lvls ? (lvls[ilvl] || lvls[0]) : null;
  if (!info || info.fmt === 'bullet') return '• ';
  const counters = ctx.numCounters;
  let c = counters.get(numId);
  if (!c) { c = []; counters.set(numId, c); }
  c[ilvl] = (c[ilvl] || 0) + 1;
  for (let k = ilvl + 1; k < 9; k++) c[k] = 0;
  const text = (info.text || `%${ilvl + 1}.`).replace(/%(\d)/g, (_, d) => String(c[Number(d) - 1] || 1));
  return text + ' ';
}

async function parseDocxParagraphBlocks(p, blocks, ctx, { inCell = false } = {}) {
  const pPr = childByName(p, 'pPr');
  const styleId = attr(childByName(pPr, 'pStyle'), 'val') || '';
  const stInfo = ctx.styles.map.get(styleId);
  const heading = stInfo ? (stInfo.heading || (stInfo.title ? 1 : 0)) : 0;

  let size = ctx.baseSize, bold = false, color = DEFAULT_TEXT;
  if (stInfo) {
    if (stInfo.sizePx) size = stInfo.sizePx;
    if (stInfo.bold) bold = true;
    if (stInfo.color) color = stInfo.color;
  }
  let align = 'left';
  const jc = attr(childByName(pPr, 'jc'), 'val');
  if (jc === 'center') align = 'center'; else if (jc === 'right' || jc === 'end') align = 'right';

  let spaceBefore = 0, spaceAfter = inCell ? 2 : 8;
  const spacing = childByName(pPr, 'spacing');
  if (spacing) {
    const before = numAttr(spacing, 'before') / TWIP_PER_PX;
    const after = numAttr(spacing, 'after') / TWIP_PER_PX;
    if (before > 0) spaceBefore = Math.min(60, before);
    if (after > 0) spaceAfter = Math.min(60, after);
  }
  if (heading) { spaceBefore = inCell ? 6 : (heading === 1 ? 18 : 14); spaceAfter = 8; }

  const ind = childByName(pPr, 'ind');
  let indentLeft = 0, firstLineIndent = 0;
  if (ind && !inCell) {
    indentLeft = Math.min(140, Math.max(0, (numAttr(ind, 'left') || numAttr(ind, 'start')) / TWIP_PER_PX));
    const fl = numAttr(ind, 'firstLine') / TWIP_PER_PX;
    const hg = numAttr(ind, 'hanging') / TWIP_PER_PX;
    if (fl > 0 && fl < 120) firstLineIndent = fl;
    if (hg > 0 && hg < 120) firstLineIndent = -hg;
  }

  let prefix = '';
  const numPr = childByName(pPr, 'numPr');
  if (numPr && !inCell) {
    const numId = attr(childByName(numPr, 'numId'), 'val') || '1';
    const ilvl = Number(attr(childByName(numPr, 'ilvl'), 'val') || 0) || 0;
    indentLeft += 22 * (ilvl + 1);
    firstLineIndent = -16;
    prefix = docxListPrefix(ctx, numId, ilvl);
  } else if (stInfo && stInfo.isList && !inCell) {
    const sn = stInfo.styleNum;
    const numId = sn ? sn.numId : null;
    const ilvl = sn ? sn.ilvl : 0;
    indentLeft += 22 * (ilvl + 1); firstLineIndent = -16;
    if (numId) prefix = docxListPrefix(ctx, numId, ilvl);
    else if (/number|번호/i.test(stInfo.name || '')) {
      const key = 'style:' + styleId;
      const n = (ctx.numCounters.get(key) || 0) + 1;
      ctx.numCounters.set(key, n);
      prefix = `${n}. `;
    } else prefix = '• ';
  }

  const parts = [];
  let curRuns = [];
  const flushPara = () => { if (curRuns.length) { parts.push({ kind: 'p', runs: curRuns }); curRuns = []; } };

  const handleRun = async (r) => {
    const rPr = childByName(r, 'rPr');
    const rb = childByName(rPr, 'b');
    const bOn = !!rb && attr(rb, 'val') !== '0' && attr(rb, 'val') !== 'false';
    const ri = childByName(rPr, 'i');
    const iOn = !!ri && attr(ri, 'val') !== '0' && attr(ri, 'val') !== 'false';
    const ru = childByName(rPr, 'u');
    const uOn = !!ru && attr(ru, 'val') !== 'none';
    const szV = Number(attr(childByName(rPr, 'sz'), 'val'));
    const colV = attr(childByName(rPr, 'color'), 'val');
    const hlV = attr(childByName(rPr, 'highlight'), 'val');
    const st = {
      size: szV > 0 ? Math.round(szV * 0.6667 * 10) / 10 : size,
      bold: bOn || bold, italic: iOn, underline: uOn,
      color: (colV && /^[0-9a-fA-F]{6}$/.test(colV)) ? '#' + colV : color,
      hl: hlV ? (DOCX_HL[hlV] || null) : null,
    };
    for (const ch of r.children) {
      const n = lname(ch);
      if (n === 't') { const text = ch.textContent || ''; if (text) curRuns.push({ ...st, text }); }
      else if (n === 'tab') curRuns.push({ ...st, text: '\t' });
      else if (n === 'br') {
        if (attr(ch, 'type') === 'page') { flushPara(); parts.push({ kind: 'pagebreak' }); }
        else curRuns.push({ ...st, text: '\n' });
      }
      else if (n === 'cr') curRuns.push({ ...st, text: '\n' });
      else if (n === 'noBreakHyphen') curRuns.push({ ...st, text: '-' });
      else if (n === 'drawing' || n === 'pict' || n === 'object') await handleDocxDrawing(ch, st);
    }
  };

  const handleDocxDrawing = async (d, st) => {
    const blip = descByName(d, 'blip')[0];
    let rid = blip ? (attr(blip, 'embed') || attr(blip, 'link')) : null;
    if (!rid) {
      const imgData = descByName(d, 'imagedata')[0];
      if (imgData) rid = attr(imgData, 'id', 'relationships') || attr(imgData, 'relid');
    }
    if (!rid) return;
    const rel = ctx.rels.get(rid);
    if (!rel || rel.external) return;
    const img = await getZipImage(ctx.zip, resolveTarget('word', rel.target), ctx.images);
    if (!img) return;
    let w = 0, h = 0;
    const ext = descByName(d, 'extent')[0];
    if (ext) { w = numAttr(ext, 'cx') / EMU_PER_PX; h = numAttr(ext, 'cy') / EMU_PER_PX; }
    flushPara();
    parts.push({ type: 'image', img, width: w, height: h, align });
  };

  const walkInline = async (el) => {
    for (const ch of el.children) {
      const n = lname(ch);
      if (n === 'r') await handleRun(ch);
      else if (n === 'hyperlink' || n === 'ins' || n === 'smartTag' || n === 'sdt' || n === 'sdtContent' || n === 'fldSimple' || n === 'customXml' || n === 'moveTo') await walkInline(ch);
    }
  };
  await walkInline(p);
  flushPara();

  if (!parts.length) {
    blocks.push({ type: 'p', runs: [], size, align, lineHeight: 1.6, spaceBefore, spaceAfter: Math.max(spaceAfter, 4), indentLeft, firstLineIndent });
    return;
  }
  if (prefix) {
    const firstP = parts.find((x) => x.kind === 'p');
    const pr = { text: prefix, size, bold: false, italic: false, underline: false, color, hl: null };
    if (firstP) firstP.runs.unshift(pr); else parts.unshift({ kind: 'p', runs: [pr] });
  }
  const lastIdx = parts.length - 1;
  parts.forEach((part, idx) => {
    if (part.kind === 'p') {
      blocks.push({
        type: 'p', runs: part.runs, size, align,
        lineHeight: heading ? 1.4 : 1.62,
        spaceBefore: idx === 0 ? spaceBefore : 0,
        spaceAfter: idx === lastIdx ? spaceAfter : 0,
        indentLeft, firstLineIndent,
      });
    } else if (part.kind === 'pagebreak') blocks.push({ type: 'pagebreak' });
    else blocks.push(part);
  });
}

async function parseDocxTable(tbl, ctx) {
  const grid = childrenByName(childByName(tbl, 'tblGrid'), 'gridCol').map((g) => numAttr(g, 'w')).filter((w) => w > 0);
  const rowsEl = childrenByName(tbl, 'tr');
  if (!rowsEl.length) return null;
  const colCount = Math.max(grid.length, ...rowsEl.map((tr) => childrenByName(tr, 'tc').reduce((s, tc) => s + (Number(attr(descByName(tc, 'gridSpan')[0], 'val')) || 1), 0)));
  let widths = grid.length ? grid.slice() : [];
  while (widths.length < colCount) widths.push(widths.length ? widths[widths.length - 1] : 1);
  const total = widths.reduce((a, b) => a + b, 0) || 1;
  const scale = ctx.contentW / total;
  const colWidths = widths.map((w) => w * scale);

  const rows = [];
  for (const tr of rowsEl) {
    const trPr = childByName(tr, 'trPr');
    const isHeader = !!childByName(trPr, 'tblHeader');
    const cells = [];
    let col = 0;
    for (const tc of childrenByName(tr, 'tc')) {
      const tcPr = childByName(tc, 'tcPr');
      const colSpan = Math.max(1, Number(attr(childByName(tcPr, 'gridSpan'), 'val')) || 1);
      const vm = childByName(tcPr, 'vMerge');
      const vMerge = !!vm && (attr(vm, 'val') || 'continue') !== 'restart';
      let fill = null;
      const shd = childByName(tcPr, 'shd');
      const fillV = attr(shd, 'fill');
      if (fillV && /^[0-9a-fA-F]{6}$/.test(fillV) && fillV.toLowerCase() !== 'ffffff') fill = '#' + fillV;
      const cellBlocks = [];
      let nested = false;
      for (const ch of tc.children) {
        const n = lname(ch);
        if (n === 'p') await parseDocxParagraphBlocks(ch, cellBlocks, ctx, { inCell: true });
        else if (n === 'tbl') nested = true;
      }
      if (nested) {
        // 셀 안의 표는 글로 펼쳐 간단히 표시
        for (const sub of descByName(tc, 'tbl')) {
          for (const subTr of childrenByName(sub, 'tr')) {
            const texts = [];
            for (const subTc of childrenByName(subTr, 'tc')) texts.push(descByName(subTc, 't').map((t) => t.textContent).join(''));
            const line = texts.filter(Boolean).join('  |  ');
            if (line) cellBlocks.push({ type: 'p', runs: [{ text: line }], size: 13, spaceAfter: 2, lineHeight: 1.5 });
          }
        }
      }
      cells.push({ col, colSpan, vMerge, fill, blocks: cellBlocks });
      col += colSpan;
    }
    rows.push({ isHeader, cells });
  }
  return { type: 'table', colWidths, rows };
}

async function parseDocxContainer(container, blocks, ctx, opts = {}) {
  for (const el of container.children) {
    const n = lname(el);
    if (n === 'p') await parseDocxParagraphBlocks(el, blocks, ctx, opts);
    else if (n === 'tbl') { const t = await parseDocxTable(el, ctx); if (t) blocks.push(t); }
    else if (n === 'sdt') { const c = childByName(el, 'sdtContent'); if (c) await parseDocxContainer(c, blocks, ctx, opts); }
    else if (n === 'customXml' || n === 'ins' || n === 'smartTag' || n === 'moveTo') await parseDocxContainer(el, blocks, ctx, opts);
  }
}

async function convertDocx(file, onProgress) {
  const label = 'Word(.docx)';
  const zip = await openZip(file, label);
  const docFile = findZipFile(zip, 'word/document.xml');
  if (!docFile) throw new ConvertError('Word(.docx) 문서 내용을 찾지 못했어요. 파일이 손상되었거나 지원하지 않는 형식이에요.');
  const xml = parseXml(await docFile.async('string'), label);
  const body = descByName(xml.documentElement, 'body')[0] || xml.documentElement;
  const styles = await parseDocxStyles(zip);
  const numbering = await parseDocxNumbering(zip);
  const rels = await parseRels(zip, 'word/_rels/document.xml.rels');
  const images = makeImageCache();

  let pageW = A4.w, pageH = A4.h, mx = A4.margin, mt = A4.margin, mb = A4.margin;
  const sectPrs = childrenByName(body, 'sectPr');
  const sectPr = sectPrs[sectPrs.length - 1];
  if (sectPr) {
    const pgSz = childByName(sectPr, 'pgSz');
    if (pgSz) {
      const w = numAttr(pgSz, 'w') / TWIP_PER_PX, h = numAttr(pgSz, 'h') / TWIP_PER_PX;
      if (w >= 350 && w <= 2200 && h >= 350 && h <= 2200) { pageW = Math.round(w); pageH = Math.round(h); }
    }
    const pgMar = childByName(sectPr, 'pgMar');
    if (pgMar) {
      const clampM = (v, d) => (v > 0 ? Math.max(32, Math.min(120, Math.round(v))) : d);
      const l = numAttr(pgMar, 'left') / TWIP_PER_PX, r = numAttr(pgMar, 'right') / TWIP_PER_PX;
      const t = numAttr(pgMar, 'top') / TWIP_PER_PX, b = numAttr(pgMar, 'bottom') / TWIP_PER_PX;
      mx = l || r ? clampM((l + r) / 2, A4.margin) : A4.margin;
      mt = clampM(t, A4.margin); mb = clampM(b, A4.margin);
    }
  }
  const ctx = {
    zip, styles, numbering, rels, images, numCounters: new Map(),
    baseSize: styles.baseSizePx || 15, contentW: pageW - mx * 2,
  };
  const blocks = [];
  await parseDocxContainer(body, blocks, ctx);
  if (!blocks.length) throw new ConvertError('Word 문서에서 변환할 내용을 찾지 못했어요.');
  const pages = await renderFlowBlocks(blocks, { pageW, pageH, marginX: mx, marginTop: mt, marginBottom: mb }, onProgress);
  const blob = await buildPdf(pages, { title: file.name });
  images.revoke();
  return { blob, pages: pages.length, warning: null };
}

// =====================================================================
// 한글 (.hwpx · OWPML)
// =====================================================================
function zipPathFor(zip, href, baseDir) {
  if (!href) return null;
  return findZipPath(zip, href) || findZipPath(zip, resolveTarget(baseDir, href));
}

async function parseHwpxTable(tbl, ctx) {
  const trList = childrenByName(tbl, 'tr');
  if (!trList.length) return null;
  const rawCols = [];
  const occupied = [];
  const rows = [];
  let maxCols = 0;
  for (let ri = 0; ri < trList.length; ri++) {
    const tr = trList[ri];
    const occ = occupied[ri] || (occupied[ri] = new Set());
    const cells = [];
    let col = 0, isHeader = false;
    for (const tc of childrenByName(tr, 'tc')) {
      while (occ.has(col)) col++;
      const spanEl = descByName(tc, 'cellSpan')[0];
      const colSpan = Math.max(1, Number(spanEl ? attr(spanEl, 'colSpan') : 1) || 1);
      const rowSpan = Math.max(1, Number(spanEl ? attr(spanEl, 'rowSpan') : 1) || 1);
      const header = attr(tc, 'header') === '1' || attr(tc, 'header') === 'true';
      if (header) isHeader = true;
      const szEl = descByName(tc, 'cellSz')[0];
      const cw = szEl ? numAttr(szEl, 'width') / HWPUNIT_PER_PX : 0;
      for (let k = 0; k < colSpan; k++) {
        if (cw > 0 && !rawCols[col + k]) rawCols[col + k] = cw / colSpan;
      }
      let fill = null;
      const brush = descByName(tc, 'winBrush')[0];
      if (brush) {
        const fc = attr(brush, 'faceColor');
        if (fc && /^#?[0-9a-fA-F]{6}$/.test(fc) && !/^#?ffffff$/i.test(fc)) fill = fc.startsWith('#') ? fc : '#' + fc;
      }
      const cellBlocks = [];
      const sub = descByName(tc, 'subList')[0];
      if (sub) await parseHwpxFlow(sub, cellBlocks, ctx);
      for (const b of cellBlocks) if (b.type === 'p') { b.spaceAfter = 2; b.lineHeight = 1.5; }
      cells.push({ col, colSpan, fill, blocks: cellBlocks });
      for (let r = ri; r < ri + rowSpan && r < trList.length; r++) {
        const o = occupied[r] || (occupied[r] = new Set());
        for (let c = col; c < col + colSpan; c++) o.add(c);
      }
      col += colSpan;
    }
    maxCols = Math.max(maxCols, col);
    rows.push({ isHeader, cells });
  }
  if (!maxCols) return null;
  let widths = [];
  for (let i = 0; i < maxCols; i++) widths[i] = rawCols[i] || 0;
  const known = widths.filter((w) => w > 0);
  const avg = known.length ? known.reduce((a, b) => a + b, 0) / known.length : ctx.contentW / maxCols;
  widths = widths.map((w) => (w > 0 ? w : avg));
  const total = widths.reduce((a, b) => a + b, 0) || 1;
  const scale = ctx.contentW / total;
  return { type: 'table', colWidths: widths.map((w) => w * scale), rows };
}

function hwpxImagePath(ctx, id) {
  const href = ctx.manifest.get(id);
  if (href) {
    const p = zipPathFor(ctx.zip, href, 'Contents');
    if (p) return p;
  }
  const lowId = String(id).toLowerCase();
  const keys = Object.keys(ctx.zip.files);
  return keys.find((k) => {
    if (!/bindata\//i.test(k)) return false;
    const base = k.split('/').pop().toLowerCase();
    return base === lowId || base.replace(/\.[^.]+$/, '') === lowId;
  }) || null;
}

async function parseHwpxPic(pic, ctx) {
  const imgEl = descByName(pic, 'img')[0];
  const id = imgEl ? (attr(imgEl, 'binaryItemIDRef') || attr(imgEl, 'src')) : null;
  if (!id) return null;
  const path = hwpxImagePath(ctx, id);
  if (!path) return null;
  const img = await getZipImage(ctx.zip, path, ctx.images);
  if (!img) return null;
  const curSz = descByName(pic, 'curSz')[0];
  const szEl = (curSz && (numAttr(curSz, 'width') > 0 || numAttr(curSz, 'height') > 0)) ? curSz : descByName(pic, 'sz')[0];
  let w = szEl ? numAttr(szEl, 'width') / HWPUNIT_PER_PX : 0;
  let h = szEl ? numAttr(szEl, 'height') / HWPUNIT_PER_PX : 0;
  const maxW = ctx.contentW || 650;
  if (w > maxW) { h = h * maxW / w; w = maxW; }
  return { type: 'image', img, width: w, height: h, align: 'center' };
}

async function parseHwpxParagraph(p, blocks, ctx) {
  const pageBreak = attr(p, 'pageBreak') === '1' || attr(p, 'pageBreak') === 'true';
  if (pageBreak && blocks.length) blocks.push({ type: 'pagebreak' });
  const parts = [];
  let runs = [];
  const flush = () => { if (runs.length) { parts.push({ kind: 'p', runs }); runs = []; } };
  const addText = (text) => { if (text) runs.push({ text, size: ctx.baseSize, color: DEFAULT_TEXT }); };
  const handleRun = async (el) => {
    for (const ch of el.children) {
      const n = lname(ch);
      if (n === 't') addText(ch.textContent || '');
      else if (n === 'tab') addText('\t');
      else if (n === 'br') addText('\n');
      else if (n === 'tbl') { flush(); const t = await parseHwpxTable(ch, ctx); if (t) parts.push(t); }
      else if (n === 'pic') { flush(); const b = await parseHwpxPic(ch, ctx); if (b) parts.push(b); }
      else if (n === 'run' || n === 'hyperlink' || n === 'field' || n === 'ruby' || n === 'insert' || n === 'delete') await handleRun(ch);
    }
  };
  for (const ch of p.children) {
    const n = lname(ch);
    if (n === 'run' || n === 'hyperlink' || n === 'field' || n === 'ruby') await handleRun(ch);
    else if (n === 't') addText(ch.textContent || '');
    else if (n === 'tbl') { flush(); const t = await parseHwpxTable(ch, ctx); if (t) parts.push(t); }
    else if (n === 'pic') { flush(); const b = await parseHwpxPic(ch, ctx); if (b) parts.push(b); }
  }
  flush();
  if (!parts.length) { blocks.push({ type: 'p', runs: [], size: ctx.baseSize, lineHeight: 1.6, spaceAfter: 6 }); return; }
  for (const part of parts) {
    if (part.kind === 'p') blocks.push({ type: 'p', runs: part.runs, size: ctx.baseSize, lineHeight: 1.62, spaceBefore: 0, spaceAfter: 8 });
    else blocks.push(part);
  }
}

async function parseHwpxFlow(container, blocks, ctx) {
  for (const el of container.children) {
    const n = lname(el);
    if (n === 'p') await parseHwpxParagraph(el, blocks, ctx);
    else if (n === 'sec' || n === 'subList') await parseHwpxFlow(el, blocks, ctx);
    else if (n === 'tbl') { const t = await parseHwpxTable(el, ctx); if (t) blocks.push(t); }
    else if (n === 'pic') { const b = await parseHwpxPic(el, ctx); if (b) blocks.push(b); }
  }
}

const sectionNum = (p) => Number((/section(\d+)/i.exec(p) || [])[1] || 0);

async function convertHwpx(file, onProgress) {
  const label = '한글(.hwpx)';
  const zip = await openZip(file, label);
  const manifest = new Map();
  let sectionPaths = [];
  const hpfFile = findZipFile(zip, 'Contents/content.hpf');
  if (hpfFile) {
    try {
      const xml = parseXml(await hpfFile.async('string'), label);
      const root = xml.documentElement;
      for (const item of descByName(root, 'item')) {
        const id = attr(item, 'id'), href = attr(item, 'href');
        if (id && href) manifest.set(id, href);
      }
      const spine = descByName(root, 'spine')[0];
      if (spine) {
        for (const ref of childrenByName(spine, 'itemref')) {
          const href = manifest.get(attr(ref, 'idref'));
          const p = href ? zipPathFor(zip, href, 'Contents') : null;
          if (p && /\.xml$/i.test(p) && /section/i.test(p)) sectionPaths.push(p);
        }
      }
    } catch (e) {}
  }
  if (!sectionPaths.length) {
    const keys = Object.keys(zip.files).filter((k) => /^Contents\/section\d+\.xml$/i.test(k));
    keys.sort((a, b) => sectionNum(a) - sectionNum(b));
    sectionPaths = keys;
  }
  if (!sectionPaths.length) throw new ConvertError('한글(.hwpx) 문서 내용을 찾지 못했어요. 파일이 손상되었거나 지원하지 않는 형식이에요.');

  const images = makeImageCache();
  const ctx = { zip, manifest, images, baseSize: 15, contentW: A4.w - A4.margin * 2 };
  const blocks = [];
  for (let si = 0; si < sectionPaths.length; si++) {
    const f = findZipFile(zip, sectionPaths[si]);
    if (!f) continue;
    let xml;
    try { xml = parseXml(await f.async('string'), label); } catch (e) { continue; }
    if (si > 0 && blocks.length) blocks.push({ type: 'pagebreak' });
    await parseHwpxFlow(xml.documentElement, blocks, ctx);
  }
  if (!blocks.length) throw new ConvertError('한글(.hwpx) 문서에서 변환할 내용을 찾지 못했어요.');
  const pages = await renderFlowBlocks(blocks, { pageW: A4.w, pageH: A4.h, marginX: A4.margin, marginTop: A4.margin, marginBottom: A4.margin }, onProgress);
  const blob = await buildPdf(pages, { title: file.name });
  images.revoke();
  return { blob, pages: pages.length, warning: null };
}

// =====================================================================
// 한글 (.hwp 5.0 바이너리) — OLE2/CFB + zlib(deflate-raw) 본문 글자 추출
// ※ 기본 지원: 글자·문단 위주 추출(표는 셀 글자가 순서대로 이어짐, 그림·서식 배치 미지원)
// =====================================================================
function readCfb(bytes) {
  if (!isCfbMagic(bytes)) throw new ConvertError('한글(.hwp) 5.0 파일 형식이 아니에요.');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sectorShift = dv.getUint16(30, true);
  const miniShift = dv.getUint16(32, true);
  if (sectorShift < 7 || sectorShift > 16 || miniShift < 4 || miniShift > 12) throw new ConvertError('한글(.hwp) 파일 구조를 읽지 못했어요.');
  const sectorSize = 1 << sectorShift, miniSize = 1 << miniShift;
  const numFat = dv.getUint32(44, true);
  const firstDir = dv.getUint32(48, true);
  const cutoff = dv.getUint32(56, true) || 4096;
  const firstMiniFat = dv.getUint32(60, true);
  const firstDifat = dv.getUint32(68, true);
  const END = 0xFFFFFFFA;
  const sectorCount = Math.max(0, Math.floor((bytes.length - sectorSize) / sectorSize));
  const sectorData = (s) => {
    if (s >= sectorCount) return new Uint8Array(0);
    const off = (s + 1) * sectorSize;
    return bytes.subarray(off, Math.min(bytes.length, off + sectorSize));
  };
  const u32s = (buf) => { const n = Math.floor(buf.length / 4); const arr = new Array(n); const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength); for (let i = 0; i < n; i++) arr[i] = v.getUint32(i * 4, true); return arr; };

  const fatSectors = [];
  for (let i = 0; i < 109; i++) {
    const v = dv.getUint32(76 + i * 4, true);
    if (v < END) fatSectors.push(v);
    else break;
  }
  let difatSec = firstDifat, guard = 0;
  while (difatSec < END && guard++ < 1024) {
    const arr = u32s(sectorData(difatSec));
    if (!arr.length) break;
    for (let i = 0; i < arr.length - 1; i++) if (arr[i] < END) fatSectors.push(arr[i]);
    difatSec = arr[arr.length - 1];
  }
  const fat = [];
  for (const s of fatSectors.slice(0, numFat || fatSectors.length)) fat.push(...u32s(sectorData(s)));
  const chain = (start, table, limit = 2e6) => {
    const out = [];
    let s = start, g = 0;
    while (s < END && s < table.length && g++ < limit) { out.push(s); s = table[s]; }
    return out;
  };
  const readChain = (start) => {
    const secs = chain(start, fat, sectorCount);
    const out = new Uint8Array(secs.length * sectorSize);
    let p = 0;
    for (const s of secs) {
      const chunk = sectorData(s);
      if (!chunk.length) break;
      out.set(chunk, p); p += chunk.length;
    }
    return p === out.length ? out : out.subarray(0, p);
  };

  const dirBytes = readChain(firstDir);
  if (!dirBytes.length) throw new ConvertError('한글(.hwp) 파일의 목차를 읽지 못했어요.');
  const entries = [];
  for (let off = 0; off + 128 <= dirBytes.length; off += 128) {
    const edv = new DataView(dirBytes.buffer, dirBytes.byteOffset + off, 128);
    const nameLen = edv.getUint16(64, true);
    let name = '';
    if (nameLen > 2) {
      const end = Math.min(64, nameLen - 2);
      for (let i = 0; i < end; i += 2) {
        const c = edv.getUint16(i, true);
        if (!c) break;
        name += String.fromCharCode(c);
      }
    }
    const type = edv.getUint8(66);
    if (type === 0) { entries.push(null); continue; }
    entries.push({
      name, type,
      left: edv.getUint32(68, true), right: edv.getUint32(72, true), child: edv.getUint32(76, true),
      start: edv.getUint32(116, true), size: edv.getUint32(120, true),
    });
  }
  const root = entries[0];
  if (!root) throw new ConvertError('한글(.hwp) 파일 구조를 읽지 못했어요.');
  const miniStream = root.start < END ? readChain(root.start).subarray(0, root.size) : new Uint8Array(0);
  const miniFat = firstMiniFat < END ? u32s(readChain(firstMiniFat)) : [];
  const readStream = (entry) => {
    if (!entry) return null;
    if (entry.type === 2 && entry.size < cutoff) {
      const secs = chain(entry.start, miniFat, miniFat.length);
      const out = new Uint8Array(entry.size);
      let p = 0;
      for (const s of secs) {
        const src = miniStream.subarray(s * miniSize, (s + 1) * miniSize);
        const n = Math.min(src.length, entry.size - p);
        if (n <= 0) break;
        out.set(src.subarray(0, n), p); p += n;
        if (p >= entry.size) break;
      }
      return out;
    }
    const raw = readChain(entry.start);
    return raw.length > entry.size ? raw.subarray(0, entry.size) : raw;
  };

  const paths = new Map();
  const seen = new Set();
  const walk = (idx, prefix) => {
    if (idx === undefined || idx >= entries.length || idx >= END || seen.has(idx)) return;
    seen.add(idx);
    const e = entries[idx];
    if (!e) return;
    walk(e.left, prefix);
    const path = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.type === 2) paths.set(path, e);
    else if (e.type === 1) walk(e.child, path);
    walk(e.right, prefix);
  };
  if (root.child !== undefined) walk(root.child, '');
  const lower = new Map();
  for (const [k, v] of paths) lower.set(k.toLowerCase(), v);
  return {
    names: [...paths.keys()],
    getStream: (name) => { const e = lower.get(String(name).toLowerCase()); return e ? readStream(e) : null; },
  };
}

async function inflateRaw(bytes) {
  if (typeof DecompressionStream === 'undefined') {
    throw new ConvertError('이 브라우저에서는 한글(.hwp) 파일을 변환할 수 없어요. 한글에서 .hwpx 또는 PDF로 저장해 열어 주세요.');
  }
  const chunks = [];
  let total = 0;
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    const reader = stream.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.length) { chunks.push(value); total += value.length; }
      }
    } catch (e) {
      // 실제 한글 문서는 압축 스트림 끝에 여분 바이트가 붙어 'Junk found after end of compressed data'가 날 수 있음
      // → 그때까지 읽은 조각으로 마무리합니다. (그 밖의 손상 오류는 그대로 실패)
      const msg = String(e && e.message || e);
      if (!(total > 0 && /junk/i.test(msg))) throw e;
      try { await reader.cancel(); } catch (e2) {}
    }
  } catch (e) {
    throw new ConvertError('한글(.hwp) 본문 압축을 풀지 못했어요. 파일이 손상되었을 수 있어요.');
  }
  if (!total) throw new ConvertError('한글(.hwp) 본문 압축을 풀지 못했어요. 파일이 손상되었을 수 있어요.');
  const out = new Uint8Array(total);
  let p = 0;
  for (const c of chunks) { out.set(c, p); p += c.length; }
  return out;
}

// HWP 5.0 제어 문자 분류(표 6): char 1단위 / inline·extended 8단위(16바이트)
function isHwpWideCtrl(code) {
  return (code >= 1 && code <= 3) || (code >= 4 && code <= 9) || code === 11 || code === 12 || (code >= 14 && code <= 18) || (code >= 21 && code <= 23);
}
function decodeHwpParaText(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const n = Math.floor(bytes.length / 2);
  let s = '';
  for (let i = 0; i < n; i++) {
    const code = dv.getUint16(i * 2, true);
    if (code === 13) break;
    if (code >= 32) { s += String.fromCharCode(code); continue; }
    if (code === 9) { i += 7; s += '\t'; continue; }       // 탭(inline)
    if (code === 10) { s += '\n'; continue; }              // 줄 끝
    if (code === 30 || code === 31) { s += ' '; continue; } // 묶음/고정폭 빈칸
    if (code === 24) { s += '-'; continue; }               // 하이픈
    if (code === 0) continue;
    if (isHwpWideCtrl(code)) { i += 7; continue; }         // 12바이트 부가정보 + 닫는 코드 건너뜀
  }
  return s;
}

function parseHwpSection(data, out) {
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let pos = 0;
  let pendingBreak = false;
  while (pos + 4 <= data.length) {
    const head = dv.getUint32(pos, true); pos += 4;
    const tag = head & 0x3FF;
    let size = head >>> 20;
    if (size === 0xFFF) {
      if (pos + 4 > data.length) break;
      size = dv.getUint32(pos, true); pos += 4;
    }
    if (pos + size > data.length) break;
    if (tag === 0x42) {                             // HWPTAG_PARA_HEADER
      const breakKind = size > 11 ? data[pos + 11] : 0;
      pendingBreak = !!(breakKind & 0x04);          // bit2: 쪽 나누기
      if (breakKind & 0x02) pendingBreak = true;    // 다단 나누기도 새 줄처럼
    } else if (tag === 0x43) {                      // HWPTAG_PARA_TEXT
      const text = decodeHwpParaText(data.subarray(pos, pos + size));
      if (text.trim() || pendingBreak) {
        out.push({ text, pageBreakBefore: pendingBreak && out.length > 0 });
      }
      pendingBreak = false;
    }
    pos += size;
  }
}

async function convertHwp(file, onProgress) {
  const label = '한글(.hwp)';
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!isCfbMagic(bytes)) throw new ConvertError('한글(.hwp) 5.0 파일 형식이 아니에요. 한글에서 .hwpx 또는 PDF로 저장해 열어 주세요.');
  const cfb = readCfb(bytes);
  const header = cfb.getStream('FileHeader');
  if (!header || header.length < 40) throw new ConvertError('한글(.hwp) 문서 구조를 읽지 못했어요. 한글에서 .hwpx 또는 PDF로 저장해 열어 주세요.');
  const sig = new TextDecoder('utf-8').decode(header.subarray(0, 17));
  if (!sig.startsWith('HWP Document File')) throw new ConvertError('한글(.hwp) 5.0 문서가 아니에요. 한글에서 .hwpx 또는 PDF로 저장해 열어 주세요.');
  const hdv = new DataView(header.buffer, header.byteOffset, header.byteLength);
  const props = hdv.getUint32(36, true);
  const compressed = !!(props & 0x01);
  const encrypted = !!(props & 0x02) || !!(props & 0x04);
  if (encrypted) throw new ConvertError('암호가 걸리거나 배포용으로 보호된 한글(.hwp) 문서는 변환할 수 없어요. 한글에서 암호를 풀거나 PDF로 저장해 열어 주세요.');

  const sections = cfb.names.filter((n) => /^BodyText\/Section\d+$/i.test(n)).sort((a, b) => sectionNum(a) - sectionNum(b));
  if (!sections.length) throw new ConvertError('한글(.hwp) 본문을 찾지 못했어요. 파일이 손상되었거나 지원하지 않는 형식이에요.');

  const paragraphs = [];
  for (let si = 0; si < sections.length; si++) {
    onProgress && onProgress(`문서를 PDF로 변환 중… (본문 읽는 중 ${si + 1}/${sections.length})`, undefined);
    let data = cfb.getStream(sections[si]);
    if (!data || !data.length) continue;
    if (compressed) data = await inflateRaw(data);
    if (si > 0 && paragraphs.length) paragraphs.push({ text: '', pageBreakBefore: true, sectionBreak: true });
    parseHwpSection(data, paragraphs);
    await new Promise((r) => setTimeout(r, 0));
  }
  if (!paragraphs.length) throw new ConvertError('한글(.hwp) 문서에서 변환할 글자를 찾지 못했어요.');

  const blocks = [];
  for (const p of paragraphs) {
    if (p.pageBreakBefore) blocks.push({ type: 'pagebreak' });
    if (p.sectionBreak) continue;
    blocks.push({ type: 'p', runs: p.text ? [{ text: p.text, size: 15, color: DEFAULT_TEXT }] : [], size: 15, lineHeight: 1.65, spaceBefore: 0, spaceAfter: 8 });
  }
  const pages = await renderFlowBlocks(blocks, { pageW: A4.w, pageH: A4.h, marginX: A4.margin, marginTop: A4.margin, marginBottom: A4.margin }, onProgress);
  const blob = await buildPdf(pages, { title: file.name });
  return {
    blob, pages: pages.length,
    warning: '한글(.hwp)은 글자 위주 기본 변환이에요. 표·그림 배치와 글꼴은 원본과 다를 수 있어요.',
  };
}

// =====================================================================
// PowerPoint (.pptx)
// =====================================================================
const PRST_COLORS = {
  black: '#000000', white: '#ffffff', red: '#ff0000', green: '#008000', blue: '#0000ff', yellow: '#ffff00',
  gray: '#808080', orange: '#ffa500', purple: '#800080', cyan: '#00ffff', magenta: '#ff00ff',
};

// ---------- PowerPoint 색·문단 스타일 도우미 ----------
function hexToRgb(hex) { return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)]; }
function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0; const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6;
  }
  return [h, s, l];
}
function hslToRgb(h, s, l) {
  if (!s) { const v = Math.round(l * 255); return [v, v, v]; }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const f = (t) => {
    if (t < 0) t += 1; if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [Math.round(f(h + 1 / 3) * 255), Math.round(f(h) * 255), Math.round(f(h - 1 / 3) * 255)];
}
function applyColorMods(hex, colorEl) {
  let [r, g, b] = hexToRgb(hex);
  let alpha = 1;
  for (const ch of colorEl.children) {
    const n = lname(ch);
    const raw = numAttr(ch, 'val');
    const v = raw / 100000;
    if (n === 'alpha') alpha *= Math.max(0, Math.min(1, v));
    else if (n === 'tint') { r = r + (255 - r) * v; g = g + (255 - g) * v; b = b + (255 - b) * v; }
    else if (n === 'shade') { r *= v; g *= v; b *= v; }
    else if (n === 'lumMod') { const [h, s, l] = rgbToHsl(r, g, b); const t = hslToRgb(h, s, Math.max(0, Math.min(1, l * v))); [r, g, b] = t; }
    else if (n === 'lumOff') { const [h, s, l] = rgbToHsl(r, g, b); const t = hslToRgb(h, s, Math.max(0, Math.min(1, l + v))); [r, g, b] = t; }
  }
  r = Math.max(0, Math.min(255, Math.round(r))); g = Math.max(0, Math.min(255, Math.round(g))); b = Math.max(0, Math.min(255, Math.round(b)));
  if (alpha < 0.999) return `rgba(${r},${g},${b},${Math.max(0, alpha)})`;
  return '#' + [r, g, b].map((x) => x.toString(16).padStart(2, '0')).join('');
}
function colorFromParent(el, theme) {
  if (!el || !el.children) return null;
  for (const ch of el.children) {
    const n = lname(ch);
    if (n !== 'srgbClr' && n !== 'schemeClr' && n !== 'sysClr' && n !== 'prstClr') continue;
    let hex = null;
    if (n === 'srgbClr') hex = '#' + (attr(ch, 'val') || '000000');
    else if (n === 'schemeClr') {
      const v = attr(ch, 'val');
      hex = (theme && theme.get(v)) || null;
      if (!hex) { if (v === 'tx1') hex = '#000000'; else if (v === 'bg1') hex = '#ffffff'; else if (v === 'tx2') hex = '#222222'; else if (v === 'bg2') hex = '#f2f2f2'; }
    } else if (n === 'sysClr') hex = '#' + (attr(ch, 'lastClr') || '000000');
    else if (n === 'prstClr') hex = PRST_COLORS[attr(ch, 'val')] || '#000000';
    if (!hex || !/^#[0-9a-fA-F]{6}$/.test(hex)) continue;
    return applyColorMods(hex, ch);
  }
  return null;
}
function parsePPrProps(pPr, theme) {
  const props = {};
  if (!pPr) return props;
  const algn = attr(pPr, 'algn'); if (algn) props.algn = algn;
  if (attr(pPr, 'marL') != null) props.marL = numAttr(pPr, 'marL');
  if (attr(pPr, 'indent') != null) props.indent = numAttr(pPr, 'indent');
  if (childByName(pPr, 'buNone')) props.bu = 'none';
  else {
    const buChar = childByName(pPr, 'buChar');
    const buNum = childByName(pPr, 'buAutoNum');
    if (buChar) { props.bu = 'char'; props.buChar = attr(buChar, 'char') || '•'; }
    else if (buNum) props.bu = 'num';
  }
  const buClr = childByName(pPr, 'buClr'); if (buClr) { const c = colorFromParent(buClr, theme); if (c) props.buColor = c; }
  const defRPr = childByName(pPr, 'defRPr');
  if (defRPr) {
    if (attr(defRPr, 'sz') != null) props.sz = numAttr(defRPr, 'sz');
    if (attr(defRPr, 'b') === '1' || attr(defRPr, 'b') === 'true') props.b = true;
    if (attr(defRPr, 'i') === '1' || attr(defRPr, 'i') === 'true') props.i = true;
    for (const c of defRPr.children) if (lname(c) === 'solidFill') { const col = colorFromParent(c, theme); if (col) props.color = col; }
  }
  return props;
}
function parseLvlStyles(el, theme) {
  const out = {};
  if (!el || !el.children) return out;
  for (const ch of el.children) {
    const m = /^lvl([1-9])pPr$/.exec(lname(ch));
    if (!m) continue;
    out[Number(m[1]) - 1] = parsePPrProps(ch, theme);
  }
  return out;
}

// 슬라이드 레이아웃·마스터에서 자리표시자(placeholder) 위치와 기본 글자 모양을 읽습니다.
function parsePlaceholderList(rootEl, theme) {
  const list = [];
  for (const sp of descByName(rootEl, 'sp')) {
    const ph = descByName(sp, 'ph')[0];
    if (!ph) continue;
    const type = attr(ph, 'type') || 'body';
    const idx = attr(ph, 'idx');
    const spPr = childByName(sp, 'spPr');
    const xfrm = spPr ? childByName(spPr, 'xfrm') : null;
    let emu = null;
    if (xfrm) {
      const off = childByName(xfrm, 'off'), ext = childByName(xfrm, 'ext');
      if (off && ext) emu = { x: numAttr(off, 'x'), y: numAttr(off, 'y'), cx: numAttr(ext, 'cx'), cy: numAttr(ext, 'cy'), rot: numAttr(xfrm, 'rot') / 60000 };
    }
    const txBody = childByName(sp, 'txBody');
    const bodyPr = txBody ? childByName(txBody, 'bodyPr') : null;
    const insRaw = bodyPr ? { l: numAttr(bodyPr, 'lIns'), t: numAttr(bodyPr, 'tIns'), r: numAttr(bodyPr, 'rIns'), b: numAttr(bodyPr, 'bIns') } : {};
    list.push({
      type, idx, emu,
      lvlStyles: parseLvlStyles(txBody ? childByName(txBody, 'lstStyle') : null, theme),
      anchor: bodyPr ? attr(bodyPr, 'anchor') : null,
      ins: { l: insRaw.l ? insRaw.l / EMU_PER_PX : 0, t: insRaw.t ? insRaw.t / EMU_PER_PX : 0, r: insRaw.r ? insRaw.r / EMU_PER_PX : 0, b: insRaw.b ? insRaw.b / EMU_PER_PX : 0 },
    });
  }
  return list;
}
function findPlaceholder(list, phEl) {
  if (!list || !list.length || !phEl) return null;
  const idx = attr(phEl, 'idx');
  const type = attr(phEl, 'type');
  if (idx != null) { const m = list.find((x) => x.idx === idx); if (m) return m; }
  if (type) {
    const m = list.find((x) => x.type === type);
    if (m) return m;
    if (type === 'ctrTitle' || type === 'title') { const m2 = list.find((x) => x.type === 'title' || x.type === 'ctrTitle'); if (m2) return m2; }
    if (type === 'subTitle') { const m2 = list.find((x) => x.type === 'subTitle' || x.type === 'body'); if (m2) return m2; }
  }
  return list.find((x) => x.type === 'body') || null;
}
function slideBackgroundColor(rootEl, theme) {
  const bg = descByName(rootEl, 'bg')[0];
  if (!bg) return null;
  const bgPr = childrenByName(bg, 'bgPr')[0];
  if (bgPr) {
    for (const ch of bgPr.children) {
      const n = lname(ch);
      if (n === 'solidFill') return colorFromParent(ch, theme);
      if (n === 'gradFill') { const gs = descByName(ch, 'gs')[0]; if (gs) { const c = colorFromParent(gs, theme); if (c) return c; } }
    }
  }
  const bgRef = childrenByName(bg, 'bgRef')[0];
  if (bgRef) return colorFromParent(bgRef, theme);
  return null;
}

async function parseThemeColors(zip) {
  const map = new Map();
  const keys = Object.keys(zip.files).filter((k) => /^ppt\/theme\/theme\d+\.xml$/i.test(k)).sort();
  const f = keys.length ? zip.file(keys[0]) : null;
  if (!f) return map;
  try {
    const xml = parseXml(await f.async('string'));
    const cs = descByName(xml.documentElement, 'clrScheme')[0];
    if (!cs) return map;
    for (const ch of cs.children) {
      const name = lname(ch);
      const srgb = childrenByName(ch, 'srgbClr')[0];
      const sys = childrenByName(ch, 'sysClr')[0];
      const val = srgb ? attr(srgb, 'val') : (sys ? attr(sys, 'lastClr') : null);
      if (val && /^[0-9a-fA-F]{6}$/.test(val)) map.set(name, '#' + val);
    }
    if (map.has('dk1')) map.set('tx1', map.get('dk1'));
    if (map.has('lt1')) map.set('bg1', map.get('lt1'));
    if (map.has('dk2')) map.set('tx2', map.get('dk2'));
    if (map.has('lt2')) map.set('bg2', map.get('lt2'));
  } catch (e) {}
  return map;
}

function roundRectPath(ctx, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y); ctx.arcTo(x + w, y, x + w, y + rr, rr);
  ctx.lineTo(x + w, y + h - rr); ctx.arcTo(x + w, y + h, x + w - rr, y + h, rr);
  ctx.lineTo(x + rr, y + h); ctx.arcTo(x, y + h, x, y + h - rr, rr);
  ctx.lineTo(x, y + rr); ctx.arcTo(x, y, x + rr, y, rr);
  ctx.closePath();
}

class SlideRenderer {
  constructor({ slideW, slideH, theme, zip, rels, slideBaseDir, images, layout, master, prsDefault, background }) {
    this.slideW = slideW; this.slideH = slideH;
    const maxPx = 4.6e6;
    let scale = 1.5;
    if (slideW * slideH * scale * scale > maxPx) scale = Math.sqrt(maxPx / (slideW * slideH));
    this.scale = scale;
    this.theme = theme; this.zip = zip; this.rels = rels; this.slideBaseDir = slideBaseDir; this.images = images;
    this.layout = layout || null; this.master = master || null; this.prsDefault = prsDefault || null; this.background = background || null;
    this.canvas = document.createElement('canvas');
    this.canvas.width = Math.max(2, Math.round(slideW * scale));
    this.canvas.height = Math.max(2, Math.round(slideH * scale));
    this.ctx = this.canvas.getContext('2d', { alpha: false });
    this.ctx.fillStyle = '#ffffff'; this.ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    this.ctx.setTransform(scale, 0, 0, scale, 0, 0);
    this.ctx.textBaseline = 'alphabetic';
  }
  get textDefault() { return this.theme.get('tx1') || DEFAULT_TEXT; }

  _colorObj(el) { return colorFromParent(el, this.theme); }
  _styleSourcesFor(ph, phType, phInfo) {
    const out = [];
    if (this.prsDefault) out.push(this.prsDefault);
    const mts = this.master && this.master.txStyles;
    if (mts) {
      if (!ph) { if (mts.other) out.push(mts.other); }
      else {
        const isTitle = phType === 'title' || phType === 'ctrTitle';
        const isBody = !isTitle && (phType === 'body' || phType === 'obj' || phType === 'subTitle' || phType === '');
        const map = isTitle ? mts.title : (isBody ? mts.body : (mts.other || mts.body));
        if (map) out.push(map);
      }
    }
    if (ph && phInfo) {
      if (phInfo.master && phInfo.master.lvlStyles) out.push(phInfo.master.lvlStyles);
      if (phInfo.layout && phInfo.layout.lvlStyles) out.push(phInfo.layout.lvlStyles);
    }
    return out;
  }
  _fillOf(spPr) {
    if (!spPr) return null;
    for (const ch of spPr.children) {
      const n = lname(ch);
      if (n === 'solidFill') return this._colorObj(ch);
      if (n === 'gradFill') { const gs = descByName(ch, 'gs')[0]; if (gs) return this._colorObj(gs); }
      if (n === 'pattFill') { const fg = childrenByName(ch, 'fgClr')[0]; if (fg) return this._colorObj(fg); }
    }
    return null;
  }
  _lineOf(spPr) {
    const ln = childByName(spPr, 'ln');
    if (!ln) return null;
    const w = numAttr(ln, 'w') / EMU_PER_PX;
    let color = null;
    for (const ch of ln.children) {
      const n = lname(ch);
      if (n === 'solidFill') color = this._colorObj(ch);
      else if (n === 'noFill') color = null;
      else if (n === 'gradFill') { const gs = descByName(ch, 'gs')[0]; if (gs) color = this._colorObj(gs); }
    }
    return { color, width: w || 1 };
  }
  _xfrmBox(el, tx) {
    if (!el) return null;
    const xfrm = childByName(el, 'xfrm') || descByName(el, 'xfrm')[0];
    if (!xfrm) return null;
    const off = childByName(xfrm, 'off'), ext = childByName(xfrm, 'ext');
    if (!off || !ext) return null;
    return {
      x: tx.px(numAttr(off, 'x')), y: tx.py(numAttr(off, 'y')),
      w: numAttr(ext, 'cx') * tx.sx, h: numAttr(ext, 'cy') * tx.sy,
      rot: numAttr(xfrm, 'rot') / 60000,
    };
  }
  _background(root) {
    const own = slideBackgroundColor(root, this.theme);
    if (own) return own;
    if (this.layout && this.layout.background) return this.layout.background;
    if (this.master && this.master.background) return this.master.background;
    return this.background || null;
  }
  async render(slideXml) {
    const root = slideXml.documentElement;
    const bg = this._background(root);
    if (bg) { this.ctx.fillStyle = bg; this.ctx.fillRect(0, 0, this.slideW, this.slideH); }
    const spTree = descByName(root, 'spTree')[0];
    if (spTree) await this._renderTree(spTree, { px: (x) => x / EMU_PER_PX, py: (y) => y / EMU_PER_PX, sx: 1 / EMU_PER_PX, sy: 1 / EMU_PER_PX });
  }
  async _renderTree(el, tx) {
    for (const ch of el.children) {
      const n = lname(ch);
      if (n === 'sp') await this._shape(ch, tx);
      else if (n === 'pic') await this._pic(ch, tx);
      else if (n === 'graphicFrame') await this._graphicFrame(ch, tx);
      else if (n === 'grpSp') await this._group(ch, tx);
    }
  }
  async _group(grp, tx) {
    const pr = childByName(grp, 'grpSpPr');
    const xfrm = pr ? childByName(pr, 'xfrm') : null;
    let ctx2 = tx;
    if (xfrm) {
      const off = childByName(xfrm, 'off'), ext = childByName(xfrm, 'ext'), chOff = childByName(xfrm, 'chOff'), chExt = childByName(xfrm, 'chExt');
      if (off && ext && chOff && chExt) {
        const ox = numAttr(off, 'x'), oy = numAttr(off, 'y'), ex = numAttr(ext, 'cx'), ey = numAttr(ext, 'cy');
        const cx = numAttr(chOff, 'x'), cy = numAttr(chOff, 'y'), cex = numAttr(chExt, 'cx') || 1, cey = numAttr(chExt, 'cy') || 1;
        ctx2 = {
          px: (x) => tx.px(ox + (x - cx) * (ex / cex)),
          py: (y) => tx.py(oy + (y - cy) * (ey / cey)),
          sx: tx.sx * (ex / cex), sy: tx.sy * (ey / cey),
        };
      }
    }
    await this._renderTree(grp, ctx2);
  }
  async _shape(sp, tx) {
    const spPr = childByName(sp, 'spPr');
    const ph = descByName(sp, 'ph')[0];
    let box = this._xfrmBox(spPr, tx);
    let phInfo = null;
    if (ph) {
      const lp = findPlaceholder(this.layout && this.layout.placeholders, ph);
      const mp = findPlaceholder(this.master && this.master.placeholders, ph);
      phInfo = { layout: lp, master: mp };
      if (!box) {
        // 슬라이드에 위치가 없는 자리표시자(placeholder)는 레이아웃 → 마스터에서 위치를 가져옴
        const src = (lp && lp.emu) ? lp : (mp && mp.emu ? mp : null);
        if (src) box = { x: tx.px(src.emu.x), y: tx.py(src.emu.y), w: src.emu.cx * tx.sx, h: src.emu.cy * tx.sy, rot: src.emu.rot || 0 };
      }
    }
    if (!box) return;
    const geomEl = childByName(spPr, 'prstGeom') || descByName(spPr, 'prstGeom')[0];
    const geom = attr(geomEl, 'prst') || 'rect';
    const fill = this._fillOf(spPr);
    const line = this._lineOf(spPr);
    const txBody = childByName(sp, 'txBody');
    const ctx = this.ctx;
    ctx.save();
    if (box.rot) { const rx = box.x + box.w / 2, ry = box.y + box.h / 2; ctx.translate(rx, ry); ctx.rotate(box.rot * Math.PI / 180); ctx.translate(-rx, -ry); }
    if (geom === 'line' || /connector/i.test(geom)) {
      if (line && line.color) {
        ctx.strokeStyle = line.color; ctx.lineWidth = Math.max(0.75, line.width);
        ctx.beginPath(); ctx.moveTo(box.x, box.y); ctx.lineTo(box.x + box.w, box.y + box.h); ctx.stroke();
      }
    } else {
      ctx.beginPath();
      if (geom === 'roundRect') roundRectPath(ctx, box.x, box.y, box.w, box.h, Math.min(box.w, box.h) * 0.1667);
      else if (geom === 'ellipse') ctx.ellipse(box.x + box.w / 2, box.y + box.h / 2, Math.max(0.1, box.w / 2), Math.max(0.1, box.h / 2), 0, 0, Math.PI * 2);
      else ctx.rect(box.x, box.y, box.w, box.h);
      if (fill) { ctx.fillStyle = fill; ctx.fill(); }
      if (line && line.color) { ctx.strokeStyle = line.color; ctx.lineWidth = Math.max(0.75, line.width); ctx.stroke(); }
    }
    if (txBody) {
      const phType = ph ? (attr(ph, 'type') || (phInfo && phInfo.layout && phInfo.layout.type) || 'body') : 'body';
      const styleSources = this._styleSourcesFor(ph, phType, phInfo);
      const lp = phInfo && phInfo.layout, mp = phInfo && phInfo.master;
      const lInsOk = lp && lp.ins && (lp.ins.l || lp.ins.t || lp.ins.r || lp.ins.b);
      const inherit = {
        anchor: (lp && lp.anchor) || (mp && mp.anchor) || null,
        ins: lInsOk ? lp.ins : (mp && mp.ins ? mp.ins : null),
      };
      this._drawTextBody(txBody, box, phType, styleSources, inherit);
    }
    ctx.restore();
  }
  async _pic(pic, tx) {
    const box = this._xfrmBox(childByName(pic, 'spPr'), tx);
    if (!box) return;
    const blip = descByName(pic, 'blip')[0];
    const rid = blip ? attr(blip, 'embed') : null;
    const rel = rid && this.rels.get(rid);
    if (!rel || rel.external) return;
    const img = await getZipImage(this.zip, resolveTarget(this.slideBaseDir, rel.target), this.images);
    if (!img) return;
    const ctx = this.ctx;
    ctx.save();
    if (box.rot) { const rx = box.x + box.w / 2, ry = box.y + box.h / 2; ctx.translate(rx, ry); ctx.rotate(box.rot * Math.PI / 180); ctx.translate(-rx, -ry); }
    ctx.drawImage(img, box.x, box.y, box.w, box.h);
    ctx.restore();
  }
  _collectParas(txBody, defaultSize, styleSources) {
    const paras = [];
    let autoNum = 0;
    const shapeLst = parseLvlStyles(childByName(txBody, 'lstStyle'), this.theme);
    const sources = [...(styleSources || []), shapeLst];
    for (const p of childrenByName(txBody, 'p')) {
      const pPr = childByName(p, 'pPr');
      const lvl = Math.max(0, Math.min(8, Number(attr(pPr, 'lvl')) || 0));
      let merged = {};
      for (const map of sources) if (map && map[lvl]) merged = { ...merged, ...map[lvl] };
      merged = { ...merged, ...parsePPrProps(pPr, this.theme) };
      let align = 'left';
      if (merged.algn === 'ctr') align = 'center'; else if (merged.algn === 'r') align = 'right';
      let lineHeight = 1.25, spaceBefore = 0, spaceAfter = 0;
      if (pPr) {
        const lnSpc = childByName(pPr, 'lnSpc');
        if (lnSpc) {
          const pct = childByName(lnSpc, 'spcPct');
          if (pct) { const v = numAttr(pct, 'val') / 100000; if (v > 0.3) lineHeight = Math.max(0.8, Math.min(2.5, v * 1.25)); }
        }
        const sb = childByName(pPr, 'spcBef'); if (sb) { const pt = childByName(sb, 'spcPts'); if (pt) spaceBefore = numAttr(pt, 'val') / 75; }
        const sa = childByName(pPr, 'spcAft'); if (sa) { const pt = childByName(sa, 'spcPts'); if (pt) spaceAfter = numAttr(pt, 'val') / 75; }
      }
      let marL = merged.marL != null ? merged.marL / EMU_PER_PX : 0;
      let indent = merged.indent != null ? merged.indent / EMU_PER_PX : 0;
      const paraSize = merged.sz ? merged.sz / 75 : defaultSize;
      const paraColor = merged.color || this.textDefault;
      let prefix = '';
      if (merged.bu === 'char') { prefix = (merged.buChar || '•') + ' '; if (!marL) marL = 24; if (!indent) indent = -18; }
      else if (merged.bu === 'num') { autoNum++; prefix = `${autoNum}. `; if (!marL) marL = 24; if (!indent) indent = -18; }
      const runs = [];
      if (prefix) runs.push({ text: prefix, size: paraSize, color: merged.buColor || paraColor, bold: false, italic: false, underline: false });
      for (const ch of p.children) {
        const n = lname(ch);
        if (n === 'r' || n === 'fld') {
          const rPr = childByName(ch, 'rPr');
          const tEl = childByName(ch, 't');
          const text = tEl ? (tEl.textContent || '') : '';
          if (!text) continue;
          const sz = rPr && attr(rPr, 'sz') != null ? numAttr(rPr, 'sz') : 0;
          const style = {
            size: sz > 0 ? sz / 75 : paraSize,
            bold: rPr && attr(rPr, 'b') != null ? (attr(rPr, 'b') === '1' || attr(rPr, 'b') === 'true') : !!merged.b,
            italic: rPr && attr(rPr, 'i') != null ? (attr(rPr, 'i') === '1' || attr(rPr, 'i') === 'true') : !!merged.i,
            underline: rPr ? !!(attr(rPr, 'u') && attr(rPr, 'u') !== 'none') : false,
            color: paraColor, hl: null,
          };
          if (rPr) {
            for (const c of rPr.children) {
              if (lname(c) === 'solidFill') { const col = colorFromParent(c, this.theme); if (col) style.color = col; }
              else if (lname(c) === 'highlight') { const hc = colorFromParent(c, this.theme); if (hc) style.hl = hc; }
            }
          }
          runs.push({ ...style, text });
        } else if (n === 'br') {
          runs.push({ text: '\n', size: paraSize, color: paraColor });
        }
      }
      paras.push({ runs, align, lineHeight, spaceBefore, spaceAfter, marL, indent, size: paraSize });
    }
    return paras;
  }
  _measureTextBody(txBody, innerW, defaultSize, styleSources) {
    const paras = this._collectParas(txBody, defaultSize, styleSources);
    const ctx = this.ctx;
    const layouts = paras.map((p) => {
      const availW = Math.max(20, innerW - p.marL);
      return {
        p,
        layout: layoutText(ctx, p.runs, availW, { lineHeight: p.lineHeight, align: p.align, size: p.size || defaultSize, firstLineIndent: p.indent }),
      };
    });
    let height = 0;
    for (const { p, layout } of layouts) height += (p.spaceBefore || 0) + layout.height + (p.spaceAfter || 0);
    return { layouts, height };
  }
  _paintTextBody(txBody, x, y, w, h, opts = {}) {
    const bodyPr = childByName(txBody, 'bodyPr');
    const inherit = opts.inherit || {};
    const insV = (attrName, key, def) => {
      if (bodyPr && attr(bodyPr, attrName) != null) { const v = numAttr(bodyPr, attrName); return v > 0 ? v / EMU_PER_PX : def; }
      const iv = inherit.ins && inherit.ins[key];
      return iv != null && iv > 0 ? iv : def;
    };
    const lIns = insV('lIns', 'l', 9.6), rIns = insV('rIns', 'r', 9.6), tIns = insV('tIns', 't', 4.8), bIns = insV('bIns', 'b', 4.8);
    const anchor = (bodyPr && attr(bodyPr, 'anchor')) || inherit.anchor || 't';
    const innerW = Math.max(10, w - lIns - rIns);
    const { layouts, height } = this._measureTextBody(txBody, innerW, opts.defaultSize || 24, opts.styleSources);
    let cy = y + tIns;
    if (anchor === 'ctr') cy = y + tIns + Math.max(0, (h - tIns - bIns - height) / 2);
    else if (anchor === 'b') cy = y + h - bIns - height;
    const ctx = this.ctx;
    for (const { p, layout } of layouts) {
      cy += p.spaceBefore || 0;
      const availW = Math.max(20, innerW - p.marL);
      for (const line of layout.lines) { paintLine(ctx, line, x + lIns + p.marL, cy, availW, p.align || 'left'); cy += line.height; }
      cy += p.spaceAfter || 0;
    }
  }
  _drawTextBody(txBody, box, phType, styleSources, inherit) {
    const defaultSize = (phType === 'title' || phType === 'ctrTitle') ? 40 : phType === 'subTitle' ? 26 : 24;
    this._paintTextBody(txBody, box.x, box.y, box.w, box.h, { defaultSize, styleSources, inherit });
  }
  async _graphicFrame(frame, tx) {
    const tbl = descByName(frame, 'tbl')[0];
    if (!tbl) return;   // 차트·SmartArt 등은 건너뜀
    const xfrm = childByName(frame, 'xfrm');
    let x = 0, y = 0, w = 0;
    if (xfrm) {
      const off = childByName(xfrm, 'off'), ext = childByName(xfrm, 'ext');
      if (off) { x = tx.px(numAttr(off, 'x')); y = tx.py(numAttr(off, 'y')); }
      if (ext) w = numAttr(ext, 'cx') * tx.sx;
    }
    const cols = childrenByName(descByName(tbl, 'tblGrid')[0], 'gridCol').map((g) => numAttr(g, 'w') * tx.sx);
    const totalW = cols.reduce((a, b) => a + b, 0);
    if (!cols.length || totalW <= 0) return;
    const scaleX = (w > 0 ? w : totalW) / totalW;
    const colW = cols.map((c) => c * scaleX);
    const colLeft = []; let acc = x; for (const c of colW) { colLeft.push(acc); acc += c; }
    const PAD = 5;
    const ctx = this.ctx;
    const occupied = [];
    const rows = childrenByName(tbl, 'tr');
    let cy = y;
    for (let ri = 0; ri < rows.length; ri++) {
      const tr = rows[ri];
      const occ = occupied[ri] || (occupied[ri] = new Set());
      let col = 0;
      const cells = [];
      let rowH = numAttr(tr, 'h') * tx.sy;
      for (const tc of childrenByName(tr, 'tc')) {
        while (occ.has(col)) col++;
        const colSpan = Math.max(1, Number(attr(tc, 'gridSpan')) || 1);
        const rowSpan = Math.max(1, Number(attr(tc, 'rowSpan')) || 1);
        const hMerge = attr(tc, 'hMerge') === '1' || attr(tc, 'hMerge') === 'true';
        const vMerge = attr(tc, 'vMerge') === '1' || attr(tc, 'vMerge') === 'true';
        const tcPr = childByName(tc, 'tcPr');
        let fill = null;
        if (tcPr) for (const ch of tcPr.children) if (lname(ch) === 'solidFill') fill = this._colorObj(ch);
        const txBody = childByName(tc, 'txBody');
        const innerW = Math.max(16, (colLeft[col + colSpan] || acc) - colLeft[col] - PAD * 2);
        const measured = txBody ? this._measureTextBody(txBody, innerW, 20) : { layouts: [], height: 0 };
        if (!hMerge && !vMerge) rowH = Math.max(rowH, measured.height + PAD * 2);
        cells.push({ col, colSpan, hMerge, vMerge, fill, txBody, innerW });
        for (let r = ri; r < ri + rowSpan && r < rows.length; r++) {
          const o = occupied[r] || (occupied[r] = new Set());
          for (let c = col; c < col + colSpan; c++) o.add(c);
        }
        col += colSpan;
      }
      // 셀 배경
      for (const c of cells) {
        if (c.hMerge || c.vMerge) continue;
        if (c.fill) { ctx.fillStyle = c.fill; ctx.fillRect(colLeft[c.col], cy, (colLeft[c.col + c.colSpan] || acc) - colLeft[c.col], rowH); }
      }
      // 표 테두리
      ctx.strokeStyle = 'rgba(17,24,39,0.45)'; ctx.lineWidth = 0.8;
      ctx.strokeRect(x + 0.4, cy + 0.4, acc - x, rowH);
      ctx.beginPath();
      for (let ci = 1; ci < colLeft.length; ci++) { ctx.moveTo(colLeft[ci], cy); ctx.lineTo(colLeft[ci], cy + rowH); }
      ctx.stroke();
      // 셀 글자
      for (const c of cells) {
        if (c.hMerge || c.vMerge || !c.txBody) continue;
        this._paintTextBody(c.txBody, colLeft[c.col], cy, (colLeft[c.col + c.colSpan] || acc) - colLeft[c.col], rowH, { defaultSize: 20 });
      }
      cy += rowH;
    }
  }
  async toPage() {
    const jpeg = await canvasJpeg(this.canvas);
    const page = { jpeg, wPt: this.slideW * PT_PER_PX, hPt: this.slideH * PT_PER_PX };
    this.canvas.width = 0; this.canvas.height = 0;
    return page;
  }
}

async function convertPptx(file, onProgress) {
  const label = 'PowerPoint(.pptx)';
  const zip = await openZip(file, label);
  const presFile = findZipFile(zip, 'ppt/presentation.xml');
  if (!presFile) throw new ConvertError('PowerPoint(.pptx) 문서 내용을 찾지 못했어요. 파일이 손상되었거나 지원하지 않는 형식이에요.');
  const presXml = parseXml(await presFile.async('string'), label);
  const root = presXml.documentElement;
  let slideW = 1280, slideH = 720;
  const szEl = descByName(root, 'sldSz')[0];
  if (szEl) {
    const cx = numAttr(szEl, 'cx'), cy = numAttr(szEl, 'cy');
    if (cx > 900000 && cy > 900000) { slideW = cx / EMU_PER_PX; slideH = cy / EMU_PER_PX; }
  }
  const presRels = await parseRels(zip, 'ppt/_rels/presentation.xml.rels');
  const slidePaths = [];
  for (const sldId of descByName(root, 'sldId')) {
    const rid = attr(sldId, 'id', 'relationships');
    const rel = rid && presRels.get(rid);
    if (rel && !rel.external) {
      const p = zipPathFor(zip, rel.target, 'ppt');
      if (p && /\.xml$/i.test(p)) slidePaths.push(p);
    }
  }
  if (!slidePaths.length) {
    const keys = Object.keys(zip.files).filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k));
    keys.sort((a, b) => Number((/slide(\d+)/i.exec(a) || [])[1] || 0) - Number((/slide(\d+)/i.exec(b) || [])[1] || 0));
    slidePaths.push(...keys);
  }
  if (!slidePaths.length) throw new ConvertError('PowerPoint(.pptx)에서 슬라이드를 찾지 못했어요.');

  const theme = await parseThemeColors(zip);
  const prsDefault = parseLvlStyles(descByName(root, 'defaultTextStyle')[0], theme);
  const layoutCache = new Map();
  const loadLayoutChain = async (layoutPath) => {
    if (layoutCache.has(layoutPath)) return layoutCache.get(layoutPath);
    const info = { layout: null, master: null };
    const layoutFile = layoutPath ? findZipFile(zip, layoutPath) : null;
    if (layoutFile) {
      try {
        const lxml = parseXml(await layoutFile.async('string'), label);
        const lroot = lxml.documentElement;
        const ldir = layoutPath.replace(/\/[^/]+$/, '');
        info.layout = { placeholders: parsePlaceholderList(lroot, theme), background: slideBackgroundColor(lroot, theme) };
        let masterPath = null;
        const lrels = await parseRels(zip, `${ldir}/_rels/${layoutPath.split('/').pop()}.rels`);
        for (const rel of lrels.values()) { if (!rel.external && /slideMaster/i.test(rel.target)) { masterPath = zipPathFor(zip, rel.target, ldir); break; } }
        const mFile = masterPath ? findZipFile(zip, masterPath) : null;
        if (mFile) {
          try {
            const mxml = parseXml(await mFile.async('string'), label);
            const mroot = mxml.documentElement;
            const txStylesEl = descByName(mroot, 'txStyles')[0];
            const txStyles = txStylesEl ? {
              title: parseLvlStyles(childByName(txStylesEl, 'titleStyle'), theme),
              body: parseLvlStyles(childByName(txStylesEl, 'bodyStyle'), theme),
              other: parseLvlStyles(childByName(txStylesEl, 'otherStyle'), theme),
            } : null;
            info.master = { placeholders: parsePlaceholderList(mroot, theme), txStyles, background: slideBackgroundColor(mroot, theme) };
          } catch (e) {}
        }
      } catch (e) {}
    }
    layoutCache.set(layoutPath, info);
    return info;
  };
  const images = makeImageCache();
  const pageImages = [];
  const total = slidePaths.length;
  for (let i = 0; i < total; i++) {
    onProgress && onProgress(`문서를 PDF로 변환 중… (${i + 1} / ${total} 슬라이드)`, i / Math.max(1, total));
    await new Promise((r) => setTimeout(r, 0));
    const slidePath = slidePaths[i];
    const slideFile = findZipFile(zip, slidePath);
    if (!slideFile) continue;
    let slideXml;
    try { slideXml = await parseXml(await slideFile.async('string'), label); } catch (e) { continue; }
    const dir = slidePath.includes('/') ? slidePath.replace(/\/[^/]+$/, '') : '';
    const rels = await parseRels(zip, `${dir}/_rels/${slidePath.split('/').pop()}.rels`);
    const layoutRel = [...rels.values()].find((r) => !r.external && /slideLayout/i.test(r.target));
    const layoutPath = layoutRel ? zipPathFor(zip, layoutRel.target, dir) : null;
    const chain = layoutPath ? await loadLayoutChain(layoutPath) : { layout: null, master: null };
    const renderer = new SlideRenderer({ slideW, slideH, theme, zip, rels, slideBaseDir: dir, images, layout: chain.layout, master: chain.master, prsDefault });
    await renderer.render(slideXml);
    pageImages.push(await renderer.toPage());
  }
  if (!pageImages.length) throw new ConvertError('PowerPoint(.pptx)에서 변환할 슬라이드를 찾지 못했어요.');
  onProgress && onProgress('PDF 파일을 만드는 중…', 0.96);
  const blob = await buildPdf(pageImages, { title: file.name });
  images.revoke();
  return { blob, pages: pageImages.length, warning: null };
}

// ---------- 공개 진입점 ----------
export async function convertToPdf(file, kind, onProgress) {
  if (kind === 'docx') return convertDocx(file, onProgress);
  if (kind === 'pptx') return convertPptx(file, onProgress);
  if (kind === 'hwpx') return convertHwpx(file, onProgress);
  if (kind === 'hwp') return convertHwp(file, onProgress);
  throw new ConvertError('이 형식은 변환할 수 없어요.');
}

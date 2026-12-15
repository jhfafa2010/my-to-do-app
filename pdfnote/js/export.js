// 내보내기: 필기 포함 PDF(pdf-lib) · 필기 백업(JSON)
import { strokeOutline, outlineToSvgPath } from './freehand.js';
import { APP_ID, dbAll, dbPut, dbGet } from './db.js';

export const BIG_FILE = 80 * 1024 * 1024;   // 이보다 크면 "필기한 페이지만 저장"을 기본으로 제안

let pdfLibPromise = null;
function loadPdfLib() {
  if (window.PDFLib) return Promise.resolve(window.PDFLib);
  pdfLibPromise ||= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = new URL('../vendor/pdf-lib.min.js', import.meta.url).href;
    s.onload = () => resolve(window.PDFLib);
    s.onerror = () => { pdfLibPromise = null; reject(new Error('pdf-lib를 불러오지 못했습니다')); };
    document.head.appendChild(s);
  });
  return pdfLibPromise;
}

const hexRgb = (PDFLib, hex) => {
  const n = parseInt(hex.slice(1), 16);
  return PDFLib.rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
};

// blob: 원본 PDF, pdfjsDoc: 열려 있는 pdf.js 문서(좌표 변환용), ink: 필기
export async function exportAnnotatedPdf({ blob, pdfjsDoc, ink, onlyInked, progress }) {
  const PDFLib = await loadPdfLib();
  const { PDFDocument, BlendMode } = PDFLib;
  const inked = ink.inkPages();
  progress('원본 읽는 중…');
  const src = await PDFDocument.load(new Uint8Array(await blob.arrayBuffer()), { ignoreEncryption: true, updateMetadata: false });
  let out, pageOf;
  if (onlyInked) {
    out = await PDFDocument.create();
    const copied = await out.copyPages(src, inked.map((p) => p - 1));
    copied.forEach((pg) => out.addPage(pg));
    const map = new Map(inked.map((p, k) => [p, k]));
    pageOf = (p) => out.getPage(map.get(p));
  } else {
    out = src;
    pageOf = (p) => out.getPage(p - 1);
  }

  let k = 0;
  for (const p of inked) {
    progress(`필기 합치는 중… ${++k}/${inked.length}쪽`);
    const page = pageOf(p);
    const vp = (await pdfjsDoc.getPage(p)).getViewport({ scale: 1 });
    const toPdf = (x, y) => vp.convertToPdfPoint(x, y);   // 화면 좌표(pt, 위쪽 원점) → PDF 좌표
    for (const it of ink.pages.get(p) || []) {
      if (it.tool === 'text') {
        const png = await memoPng(ink, it);
        const img = await out.embedPng(png);
        const [x1, y1] = toPdf(it.x, it.y + it.h), [x2, y2] = toPdf(it.x + it.w, it.y);
        page.drawImage(img, { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) });
        continue;
      }
      const hl = it.tool === 'hl';
      const poly = strokeOutline(it.pts, hl ? { size: it.size, thinning: 0, streamline: 0.5 } : { size: it.size });
      const d = outlineToSvgPath(poly.map(([x, y]) => { const [ux, uy] = toPdf(x, y); return [ux, -uy]; }));
      if (!d) continue;
      page.drawSvgPath(d, {
        x: 0, y: 0, color: hexRgb(PDFLib, it.color), borderWidth: 0,
        ...(hl ? { opacity: 0.4, blendMode: BlendMode.Multiply } : {}),
      });
    }
    if (k % 10 === 0) await new Promise((r) => setTimeout(r, 0));
  }
  progress('파일 만드는 중…');
  const bytes = await out.save();
  return new Blob([bytes], { type: 'application/pdf' });
}

async function memoPng(ink, it) {
  const S = 3;
  const lay = ink._memoLayout(it);
  it.w = lay.w; it.h = lay.h;
  const c = document.createElement('canvas');
  c.width = Math.ceil(lay.w * S) + 2; c.height = Math.ceil(lay.h * S) + 2;
  const ctx = c.getContext('2d');
  ctx.setTransform(S, 0, 0, S, -it.x * S + 1, -it.y * S + 1);
  ink._drawMemo(ctx, it);
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}

export function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

// ---------- 필기 백업(JSON) — PDF 원본은 용량 때문에 제외 ----------
export async function exportBackup() {
  const docs = (await dbAll('docs')).map(({ cover, ...d }) => d);
  const pages = await dbAll('pages');
  const bookmarks = await dbAll('bookmarks');
  const local = {};
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k.startsWith(APP_ID + ':') && k !== APP_ID + ':hideInstall') local[k] = localStorage.getItem(k);
  }
  const data = { app: APP_ID, version: 1, savedAt: new Date().toISOString(), docs, pages, bookmarks, local };
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  download(blob, `${APP_ID}-backup-${new Date().toISOString().slice(0, 10)}.json`);
  return { docs: docs.length, pages: pages.length, bookmarks: bookmarks.length };
}

export async function importBackup(file) {
  const obj = JSON.parse(await file.text());
  if (obj?.app !== APP_ID || !Array.isArray(obj.pages)) throw new Error('PDF 필기 노트의 백업 파일이 아닙니다');
  for (const d of obj.docs || []) {
    if (!d?.id) continue;
    const cur = await dbGet('docs', d.id);
    await dbPut('docs', cur ? { ...d, cover: cur.cover, lastOpened: Math.max(cur.lastOpened || 0, d.lastOpened || 0) } : d);
  }
  let n = 0;
  for (const p of obj.pages) {
    if (!p?.docId || !Number.isInteger(p.page) || !Array.isArray(p.items)) continue;
    await dbPut('pages', { docId: p.docId, page: p.page, items: p.items.filter(validItem) });
    n++;
  }
  for (const b of obj.bookmarks || []) {
    if (b?.docId && Number.isInteger(b.page)) await dbPut('bookmarks', { docId: b.docId, page: b.page, name: String(b.name || `${b.page}쪽`).slice(0, 60), created: b.created || Date.now() });
  }
  for (const [k, v] of Object.entries(obj.local || {})) if (k.startsWith(APP_ID + ':')) localStorage.setItem(k, v);
  return { docs: (obj.docs || []).length, pages: n };
}

function validItem(it) {
  if (!it || typeof it.id !== 'string') return false;
  if (it.tool === 'text') return typeof it.text === 'string' && Number.isFinite(it.x) && Number.isFinite(it.y);
  return (it.tool === 'pen' || it.tool === 'hl') && Array.isArray(it.pts) && it.pts.every(Number.isFinite)
    && /^#[0-9a-f]{6}$/i.test(it.color) && Number.isFinite(it.size);
}

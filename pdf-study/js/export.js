/* 내보내기: 필기가 합쳐진 PDF, JSON 백업/복원 */

import { getDoc, getFile, allPages, addDoc, putPage, openDB } from './db.js';

let pdfLibPromise = null;

export function loadPdfLib() {
  if (window.PDFLib) return Promise.resolve(window.PDFLib);
  if (pdfLibPromise) return pdfLibPromise;
  pdfLibPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = new URL('../vendor/pdf-lib.min.js', import.meta.url).href;
    s.onload = () => (window.PDFLib ? resolve(window.PDFLib) : reject(new Error('PDF 라이브러리를 불러오지 못했습니다.')));
    s.onerror = () => reject(new Error('PDF 라이브러리를 불러오지 못했습니다.'));
    document.head.appendChild(s);
  });
  return pdfLibPromise;
}

function hexToRgb(hex, rgb) {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function baseName(name) {
  return (name || '문제집').replace(/\.pdf$/i, '');
}

/* ---------- 필기가 합쳐진 PDF ---------- */

export async function exportAnnotatedPdf(docId, opts = {}) {
  const { onProgress = () => {} } = opts;
  const [PDFLib, doc, file, storedPages] = await Promise.all([
    loadPdfLib(), getDoc(docId), getFile(docId), allPages(docId),
  ]);
  if (!doc || !file) throw new Error('문제집을 찾을 수 없습니다.');

  const pdfDoc = await PDFLib.PDFDocument.load(file.data.slice(0), { ignoreEncryption: true });
  const pages = pdfDoc.getPages();
  const { rgb, LineCapStyle } = PDFLib;
  const BlendMode = PDFLib.BlendMode || {};

  /* pdf.js로 페이지 좌표 변환 정보를 얻어 필기를 PDF 좌표로 옮긴다 */
  const { loadDocument } = await import('./pdfjs.js');
  const src = await loadDocument(file.data.slice(0));

  let drew = 0;
  for (let i = 0; i < pages.length; i++) {
    const strokes = storedPages.get(i + 1);
    if (!strokes || !strokes.length) continue;
    const srcPage = await src.getPage(i + 1);
    const vp = srcPage.getViewport({ scale: 1 });
    const target = pages[i];
    const H = target.getHeight();

    for (const s of strokes) {
      const color = hexToRgb(s.color, rgb);
      const isHl = s.tool === 'hl';
      const blend = isHl ? (BlendMode.Multiply ?? 'Multiply') : (BlendMode.Normal ?? 'Normal');
      const opacity = isHl ? 0.34 : 1;
      const p = s.points;

      /* 한 획을 하나의 경로로 그어야 겹칠 때 진해지지 않는다 */
      const path = [];
      for (let j = 0; j < p.length; j += 2) {
        const [px, py] = vp.convertToPdfPoint(p[j], p[j + 1]);
        path.push(px, H - py);
      }

      if (path.length === 2) {
        const [px, py] = vp.convertToPdfPoint(p[0], p[1]);
        target.drawCircle({
          x: px, y: py, size: s.width / 2, color, opacity, blendMode: blend,
        });
        drew++;
        continue;
      }

      let d = `M ${path[0].toFixed(2)} ${path[1].toFixed(2)}`;
      for (let k = 2; k < path.length; k += 2) {
        d += ` L ${path[k].toFixed(2)} ${path[k + 1].toFixed(2)}`;
      }
      target.drawSvgPath(d, {
        x: 0,
        y: H,
        borderColor: color,
        borderWidth: s.width,
        borderOpacity: opacity,
        borderLineCap: LineCapStyle.Round,
        blendMode: blend,
      });
      drew++;
    }
    onProgress((i + 1) / pages.length);
  }

  const bytes = await pdfDoc.save();
  const blob = new Blob([bytes], { type: 'application/pdf' });
  download(blob, `${baseName(doc.name)}-필기.pdf`);
  return { strokes: drew, pages: pages.length };
}

/* ---------- JSON 백업 ---------- */

function bufToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBuf(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

export async function exportBackup(docs) {
  const items = [];
  for (const doc of docs) {
    const file = await getFile(doc.id);
    if (!file) continue;
    const pages = await allPages(doc.id);
    items.push({
      id: doc.id,
      name: doc.name,
      size: doc.size,
      addedAt: doc.addedAt,
      updatedAt: doc.updatedAt,
      pageCount: doc.pageCount,
      lastPage: doc.lastPage,
      zoom: doc.zoom,
      memo: doc.memo || '',
      cover: doc.cover || null,
      pdf: bufToBase64(file.data),
      pages: [...pages.entries()].map(([page, strokes]) => ({ page, strokes })),
    });
  }
  const payload = {
    app: 'pdf-study',
    version: 1,
    exportedAt: new Date().toISOString(),
    docs: items,
  };
  const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
  const stamp = new Date().toISOString().slice(0, 10);
  download(blob, `문제집-백업-${stamp}.json`);
  return items.length;
}

export async function importBackup(file, { onProgress = () => {} } = {}) {
  const text = await file.text();
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('백업 파일을 읽을 수 없습니다.'); }
  if (!data || data.app !== 'pdf-study' || !Array.isArray(data.docs)) {
    throw new Error('이 앱의 백업 파일이 아닙니다.');
  }
  await openDB();
  const existing = new Set();
  const db = await openDB();
  await new Promise((resolve, reject) => {
    const tx = db.transaction('docs', 'readonly');
    const req = tx.objectStore('docs').getAllKeys();
    req.onsuccess = () => { req.result.forEach((k) => existing.add(k)); resolve(); };
    req.onerror = () => reject(req.error);
  });

  let restored = 0;
  for (let i = 0; i < data.docs.length; i++) {
    const d = data.docs[i];
    if (!d.pdf) continue;
    const id = existing.has(d.id) ? crypto.randomUUID() : d.id;
    const buffer = base64ToBuf(d.pdf);
    const doc = {
      id,
      name: d.name || '문제집',
      size: buffer.byteLength,
      addedAt: d.addedAt || Date.now(),
      updatedAt: Date.now(),
      pageCount: d.pageCount || 1,
      lastPage: d.lastPage || 1,
      zoom: d.zoom || 1,
      memo: d.memo || '',
      cover: d.cover || null,
    };
    await addDoc(doc, buffer);
    for (const row of d.pages || []) {
      await putPage(id, row.page, row.strokes);
    }
    restored++;
    onProgress((i + 1) / data.docs.length);
  }
  return restored;
}

export { download };

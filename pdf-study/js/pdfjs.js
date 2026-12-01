/* PDF.js 로더 (오프라인 로컬 번들) */
import * as pdfjsLib from '../vendor/pdf.min.mjs';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.mjs', import.meta.url).href;

export const PDFJS = pdfjsLib;

const BASE_OPTIONS = {
  cMapUrl: new URL('../cmaps/', import.meta.url).href,
  cMapPacked: true,
  standardFontDataUrl: new URL('../standard_fonts/', import.meta.url).href,
  isEvalSupported: true,
};

export function loadDocument(data) {
  return pdfjsLib.getDocument({ ...BASE_OPTIONS, data }).promise;
}

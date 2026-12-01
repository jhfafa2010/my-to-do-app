/* 필기 데이터 모델과 캔버스 그리기 */

export const COLORS = [
  { id: 'black',  name: '검정', hex: '#141922' },
  { id: 'blue',   name: '파랑', hex: '#1d63e8' },
  { id: 'red',    name: '빨강', hex: '#d92d20' },
  { id: 'green',  name: '초록', hex: '#067647' },
  { id: 'yellow', name: '노랑', hex: '#f0b323' },
  { id: 'violet', name: '보라', hex: '#7a3ff2' },
];

export const PEN_WIDTHS = [
  { id: 'thin',  name: '얇게', value: 1.4 },
  { id: 'mid',   name: '보통', value: 2.5 },
  { id: 'thick', name: '굵게', value: 4.2 },
];

export const HL_WIDTHS = [
  { id: 'thin',  name: '얇게', value: 10 },
  { id: 'mid',   name: '보통', value: 16 },
  { id: 'thick', name: '굵게', value: 24 },
];

export const HL_ALPHA = 0.38;

let strokeSeq = 0;
export function newStroke(tool, color, width, x, y) {
  return {
    id: `${Date.now().toString(36)}-${(strokeSeq++).toString(36)}`,
    tool,
    color,
    width,
    points: [x, y],
  };
}

/* 캔버스 좌표계를 PDF 포인트 단위로 맞춘다. k = 캔버스 픽셀 / PDF 포인트 */
export function prepare(ctx, k) {
  ctx.setTransform(k, 0, 0, k, 0, 0);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
}

export function clearCanvas(ctx, w, h) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, w, h);
}

function applyStyle(ctx, stroke) {
  ctx.globalAlpha = stroke.tool === 'hl' ? HL_ALPHA : 1;
  ctx.globalCompositeOperation = stroke.tool === 'hl' ? 'multiply' : 'source-over';
  ctx.strokeStyle = stroke.color;
  ctx.lineWidth = stroke.width;
  ctx.lineCap = stroke.tool === 'hl' ? 'butt' : 'round';
  ctx.lineJoin = 'round';
}

function tracePath(ctx, pts) {
  const n = pts.length;
  ctx.beginPath();
  if (n < 4) {
    const x = pts[0], y = pts[1];
    ctx.moveTo(x, y);
    ctx.lineTo(x + 0.06, y + 0.06);
    return;
  }
  ctx.moveTo(pts[0], pts[1]);
  if (n === 4) {
    ctx.lineTo(pts[2], pts[3]);
    return;
  }
  for (let i = 2; i < n - 2; i += 2) {
    const mx = (pts[i] + pts[i + 2]) / 2;
    const my = (pts[i + 1] + pts[i + 3]) / 2;
    ctx.quadraticCurveTo(pts[i], pts[i + 1], mx, my);
  }
  ctx.lineTo(pts[n - 2], pts[n - 1]);
}

export function drawStroke(ctx, stroke) {
  applyStyle(ctx, stroke);
  tracePath(ctx, stroke.points);
  ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
}

export function drawStrokes(ctx, strokes, k, w, h) {
  clearCanvas(ctx, w, h);
  if (!strokes || !strokes.length) return;
  prepare(ctx, k);
  for (const s of strokes) drawStroke(ctx, s);
}

/* 입력 중 실시간으로 마지막 구간만 그린다 */
export function drawLive(ctx, stroke, k, fromPoint) {
  prepare(ctx, k);
  applyStyle(ctx, stroke);
  const p = stroke.points;
  const n = p.length;
  ctx.beginPath();
  if (n === 2) {
    ctx.arc(p[0], p[1], Math.max(stroke.width / 2, 0.4), 0, Math.PI * 2);
    ctx.fillStyle = stroke.color;
    ctx.fill();
  } else if (fromPoint) {
    ctx.moveTo(p[n - 4], p[n - 3]);
    ctx.lineTo(p[n - 2], p[n - 1]);
    ctx.stroke();
  } else {
    tracePath(ctx, p);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
}

/* 점 (x,y)에서 획까지 거리 (PDF 포인트 단위) */
function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

/* 지우개: 점과 닿은 획을 모두 찾는다 */
export function findHits(strokes, x, y, tolerance) {
  const hits = [];
  for (let i = strokes.length - 1; i >= 0; i--) {
    const s = strokes[i];
    const reach = s.width / 2 + tolerance;
    const p = s.points;
    if (p.length === 2) {
      if (Math.hypot(x - p[0], y - p[1]) <= reach) { hits.push(i); continue; }
    }
    for (let j = 2; j < p.length; j += 2) {
      if (distToSegment(x, y, p[j - 2], p[j - 1], p[j], p[j + 1]) <= reach) { hits.push(i); break; }
    }
  }
  return hits;
}

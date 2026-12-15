// 필압을 반영한 매끄러운 선 외곽선 만들기
// steveruizok/perfect-freehand(MIT)의 방식(손떨림 보정 → 필압별 반지름 → 양옆 외곽선 + 둥근 끝)을
// 이 앱에 맞게 작게 다시 쓴 것입니다. 좌표 단위는 PDF pt(위쪽 원점)입니다.

const CAP_STEPS = 8;

// pts: [x, y, 필압, x, y, 필압, ...]
export function strokeOutline(pts, { size = 2, thinning = 0.55, streamline = 0.35 } = {}) {
  const n = pts.length / 3;
  if (n === 0) return [];
  const radius = (p) => Math.max(size * 0.18, (size / 2) * (1 + thinning * (p - 0.5) * 2));

  // 1) 손떨림 보정(직전 점 쪽으로 당김) + 너무 가까운 점 생략
  const P = [];
  let px = pts[0], py = pts[1];
  for (let i = 0; i < n; i++) {
    const x = pts[i * 3], y = pts[i * 3 + 1], p = pts[i * 3 + 2];
    if (i > 0) { px += (x - px) * (1 - streamline); py += (y - py) * (1 - streamline); }
    if (i === n - 1) { px = x; py = y; }
    const last = P[P.length - 1];
    if (last && Math.hypot(px - last.x, py - last.y) < size * 0.08 && i !== n - 1) continue;
    P.push({ x: px, y: py, r: radius(p) });
  }
  // 반지름도 부드럽게
  for (let i = 1; i < P.length - 1; i++) P[i].r = (P[i - 1].r + P[i].r * 2 + P[i + 1].r) / 4;

  if (P.length === 1 || (P.length === 2 && Math.hypot(P[1].x - P[0].x, P[1].y - P[0].y) < 0.01)) {
    const c = P[0], out = [];
    for (let k = 0; k < CAP_STEPS * 2; k++) {
      const a = (k / (CAP_STEPS * 2)) * Math.PI * 2;
      out.push([c.x + Math.cos(a) * c.r, c.y + Math.sin(a) * c.r]);
    }
    return out;
  }

  // 2) 각 점의 법선 방향으로 양옆 외곽선
  const left = [], right = [], ang = [];
  for (let i = 0; i < P.length; i++) {
    const a = P[Math.max(0, i - 1)], b = P[Math.min(P.length - 1, i + 1)];
    let dx = b.x - a.x, dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    dx /= len; dy /= len;
    const nx = -dy, ny = dx;
    left.push([P[i].x + nx * P[i].r, P[i].y + ny * P[i].r]);
    right.push([P[i].x - nx * P[i].r, P[i].y - ny * P[i].r]);
    ang.push(Math.atan2(ny, nx));
  }

  // 3) 둥근 시작·끝 + 외곽선 이어 붙이기
  const out = [];
  const s = P[0], e = P[P.length - 1], a0 = ang[0], a1 = ang[ang.length - 1];
  for (let k = 0; k <= CAP_STEPS; k++) {
    const a = a0 + Math.PI - (k / CAP_STEPS) * Math.PI;
    out.push([s.x + Math.cos(a) * s.r, s.y + Math.sin(a) * s.r]);
  }
  for (let i = 1; i < left.length - 1; i++) out.push(left[i]);
  for (let k = 0; k <= CAP_STEPS; k++) {
    const a = a1 - (k / CAP_STEPS) * Math.PI;
    out.push([e.x + Math.cos(a) * e.r, e.y + Math.sin(a) * e.r]);
  }
  for (let i = right.length - 2; i >= 1; i--) out.push(right[i]);
  return out;
}

// 캔버스에 외곽선 채우기(중간점 곡선으로 매끄럽게)
export function fillOutline(ctx, poly) {
  if (poly.length < 3) return;
  ctx.beginPath();
  const m = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const st = m(poly[0], poly[1]);
  ctx.moveTo(st[0], st[1]);
  for (let i = 1; i < poly.length; i++) {
    const c = poly[i], nx = poly[(i + 1) % poly.length], mm = m(c, nx);
    ctx.quadraticCurveTo(c[0], c[1], mm[0], mm[1]);
  }
  ctx.quadraticCurveTo(poly[0][0], poly[0][1], st[0], st[1]);
  ctx.closePath();
  ctx.fill();
}

// 같은 외곽선을 SVG path 문자열로(4단계 PDF 내보내기용)
export function outlineToSvgPath(poly) {
  if (poly.length < 3) return '';
  const f = (v) => Math.round(v * 100) / 100;
  const m = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const st = m(poly[0], poly[1]);
  let d = `M${f(st[0])} ${f(st[1])}`;
  for (let i = 1; i < poly.length; i++) {
    const c = poly[i], mm = m(c, poly[(i + 1) % poly.length]);
    d += `Q${f(c[0])} ${f(c[1])} ${f(mm[0])} ${f(mm[1])}`;
  }
  return d + `Q${f(poly[0][0])} ${f(poly[0][1])} ${f(st[0])} ${f(st[1])}Z`;
}

import { clampNumber, docToMaskX, docToMaskY } from '../model/coordinates';
import {
  BuildingMaterial,
  BuildingObject,
  BuildingWealthTier,
  MapDocument,
  PathKind,
  PathObject,
  PlazaObject
} from '../model/document';
import { getRiverWorldSpinePoints } from '../render/riverRenderer';
import { CITY_MEDIEVAL_THEME, CityThemePalette, MapTheme } from '../theme/theme';

export interface OrientedBox {
  x: number;
  y: number;
  width: number;
  height: number;
  rotationDeg: number;
}

export interface NearestPolylineHit {
  dist: number;
  angleDeg: number;
  projX: number;
  projY: number;
  segmentIndex: number;
}

export interface NearestStreetHit extends NearestPolylineHit {
  path: PathObject;
}

export const URBAN_STREET_PATH_KINDS = new Set<PathKind>([
  'avenue',
  'road',
  'alley',
  'canal'
]);

export const URBAN_BLOCKING_PATH_KINDS = new Set<PathKind>([
  'avenue',
  'road',
  'alley',
  'canal',
  'river',
  'wall'
]);

/**
 * Deterministic Mulberry32 PRNG for reproducible urban districts and city layouts.
 */
export function createSeededRng(seed: number): () => number {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function getCityThemePalette(theme: MapTheme): CityThemePalette {
  if (theme.city) {
    return theme.city;
  }
  const fallback = CITY_MEDIEVAL_THEME.city!;
  return {
    renderStyle: fallback.renderStyle,
    roofPalette: [
      theme.colors.settlement,
      theme.colors.brick,
      theme.colors.stone,
      theme.colors.hill
    ],
    roofShadow: 'rgba(26, 22, 18, 0.30)',
    wallStone: theme.colors.stone || fallback.wallStone,
    streetFill: theme.colors.pathRoad || fallback.streetFill,
    streetBorder: theme.colors.ink || fallback.streetBorder,
    plazaFill: theme.colors.beach || fallback.plazaFill,
    canalWater: theme.colors.pathRiver || fallback.canalWater,
    parkGreen: theme.colors.meadow || fallback.parkGreen
  };
}

export function pickDeterministicRoofColor(theme: MapTheme, seed = 0): string {
  const palette = getCityThemePalette(theme).roofPalette;
  if (palette.length === 0) return theme.colors.settlement;
  const idx = Math.abs(Math.floor(seed)) % palette.length;
  return palette[idx];
}

export interface WealthTierPalette {
  roofColors: string[];
  trimColor: string;
  yardColor: string;
  shadowMult: number;
  label: string;
}

export function getWealthTierPalette(
  theme: MapTheme,
  tier: BuildingWealthTier
): WealthTierPalette {
  const isInk = getCityThemePalette(theme).renderStyle === 'ink-plan';
  if (tier === 1) {
    return {
      roofColors: isInk
        ? ['#7A6E5D', '#6E6454', '#857766']
        : ['#9C8664', '#8B7658', '#A68E6B'],
      trimColor: '#7A674C',
      yardColor: '#BFA982',
      shadowMult: 0.72,
      label: 'I · Umile'
    };
  }
  if (tier === 2) {
    const base = getCityThemePalette(theme).roofPalette;
    return {
      roofColors: isInk
        ? ['#6B594B', '#5F5347', '#756153']
        : [base[0] ?? '#A85842', base[1] ?? '#974D3A', '#B2654C'],
      trimColor: '#8B7963',
      yardColor: '#C5B692',
      shadowMult: 0.94,
      label: 'II · Popolare'
    };
  }
  if (tier === 3) {
    return {
      roofColors: isInk
        ? ['#514C48', '#4A4E54', '#5E5349']
        : ['#7D483C', '#685950', '#626A73'],
      trimColor: '#C9BEA7',
      yardColor: '#C9C0A6',
      shadowMult: 1.12,
      label: 'III · Borghese'
    };
  }
  return {
    roofColors: isInk
      ? ['#3A4047', '#453F3B', '#3E4852']
      : ['#4E5C6B', '#5B6B73', '#8E473B'],
    trimColor: '#E5DCC6',
    yardColor: '#D6CEB6',
    shadowMult: 1.35,
    label: 'IV · Nobiliare'
  };
}

export interface MaterialStyleInfo {
  roofColor: string;
  wallColor: string;
  trimColor: string;
  label: string;
}

export function getMaterialStyle(
  material: BuildingMaterial,
  theme: MapTheme
): MaterialStyleInfo {
  const palette = getCityThemePalette(theme);
  if (material === 'wood') {
    return {
      roofColor: palette.renderStyle === 'ink-plan' ? '#705842' : '#8D5B3C',
      wallColor: '#A98258',
      trimColor: '#69472B',
      label: 'Legno'
    };
  }
  if (material === 'marble') {
    return {
      roofColor: palette.renderStyle === 'ink-plan' ? '#C7BFA9' : '#DED6C3',
      wallColor: '#EFE9DA',
      trimColor: '#C9A45C',
      label: 'Marmo'
    };
  }
  return {
    roofColor: palette.renderStyle === 'ink-plan' ? '#52575D' : '#636A73',
    wallColor: palette.wallStone,
    trimColor: '#9E9689',
    label: 'Pietra'
  };
}

export function normalizeAngleDegSigned(deg: number): number {
  let a = deg % 360;
  if (a > 180) a -= 360;
  if (a <= -180) a += 360;
  return a;
}

export function sampleLandMaskAtDoc(doc: MapDocument, docX: number, docY: number): boolean {
  const { space, terrain } = doc.manifest;
  if (docX < 0 || docY < 0 || docX > space.width || docY > space.height) {
    return false;
  }
  const px = clampNumber(
    Math.floor(docToMaskX(docX, space, doc.terrain)),
    0,
    terrain.widthPx - 1
  );
  const py = clampNumber(
    Math.floor(docToMaskY(docY, space, doc.terrain)),
    0,
    terrain.heightPx - 1
  );
  return doc.terrain.mask[py * doc.terrain.widthPx + px] > 127;
}

/**
 * Estimates whether water lies near `(docX, docY)` and returns an approximate tangent angle
 * along the shore if water is found nearby.
 */
export function probeCoastlineAtDoc(
  doc: MapDocument,
  docX: number,
  docY: number,
  probeRadiusDoc = 26
): { nearWater: boolean; shoreAngleDeg: number | null } {
  const samples = 8;
  let waterVx = 0;
  let waterVy = 0;
  let waterHits = 0;

  for (let i = 0; i < samples; i += 1) {
    const theta = (Math.PI * 2 * i) / samples;
    const sx = docX + Math.cos(theta) * probeRadiusDoc;
    const sy = docY + Math.sin(theta) * probeRadiusDoc;
    if (!sampleLandMaskAtDoc(doc, sx, sy)) {
      waterHits += 1;
      waterVx += Math.cos(theta);
      waterVy += Math.sin(theta);
    }
  }

  if (waterHits === 0 || (Math.abs(waterVx) < 1e-4 && Math.abs(waterVy) < 1e-4)) {
    return { nearWater: waterHits > 0, shoreAngleDeg: null };
  }

  // Tangent along waterfront is perpendicular to outward water vector
  const shoreAngleDeg = (Math.atan2(waterVy, waterVx) * 180) / Math.PI + 90;
  return { nearWater: true, shoreAngleDeg };
}

export function getPathWorldPoints(path: PathObject): number[] {
  const count = Math.floor(path.points.length / 2);
  if (count === 0) return [];
  const rad = (path.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const out = new Array<number>(count * 2);
  for (let i = 0; i < count; i += 1) {
    const lx = path.points[i * 2];
    const ly = path.points[i * 2 + 1];
    out[i * 2] = path.x + lx * cos - ly * sin;
    out[i * 2 + 1] = path.y + lx * sin + ly * cos;
  }
  return out;
}

export function distPointToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): { dist: number; projX: number; projY: number; t: number } {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-9) {
    return { dist: Math.hypot(px - ax, py - ay), projX: ax, projY: ay, t: 0 };
  }
  const t = clampNumber(((px - ax) * dx + (py - ay) * dy) / lenSq, 0, 1);
  const projX = ax + t * dx;
  const projY = ay + t * dy;
  return { dist: Math.hypot(px - projX, py - projY), projX, projY, t };
}

export function closestPointOnWorldPoints(
  px: number,
  py: number,
  pts: readonly number[]
): NearestPolylineHit | null {
  const count = Math.floor(pts.length / 2);
  if (count < 2) return null;

  let bestDist = Infinity;
  let bestProjX = pts[0];
  let bestProjY = pts[1];
  let bestAngleDeg = 0;
  let bestSeg = 0;

  for (let i = 0; i < count - 1; i += 1) {
    const ax = pts[i * 2];
    const ay = pts[i * 2 + 1];
    const bx = pts[(i + 1) * 2];
    const by = pts[(i + 1) * 2 + 1];
    const hit = distPointToSegment(px, py, ax, ay, bx, by);
    if (hit.dist < bestDist) {
      bestDist = hit.dist;
      bestProjX = hit.projX;
      bestProjY = hit.projY;
      bestAngleDeg = (Math.atan2(by - ay, bx - ax) * 180) / Math.PI;
      bestSeg = i;
    }
  }

  return {
    dist: bestDist,
    angleDeg: bestAngleDeg,
    projX: bestProjX,
    projY: bestProjY,
    segmentIndex: bestSeg
  };
}

export function closestPointOnPolyline(
  px: number,
  py: number,
  path: PathObject
): NearestPolylineHit | null {
  return closestPointOnWorldPoints(px, py, getPathWorldPoints(path));
}

export function findNearestUrbanStreet(
  doc: MapDocument,
  docX: number,
  docY: number,
  maxDistDoc = 140
): NearestStreetHit | null {
  let best: NearestStreetHit | null = null;
  for (const obj of doc.manifest.objects) {
    if (obj.type !== 'path') continue;
    if (!URBAN_STREET_PATH_KINDS.has(obj.kind) || obj.kind === 'canal') continue;
    const hit = closestPointOnPolyline(docX, docY, obj);
    if (hit && hit.dist <= maxDistDoc && (!best || hit.dist < best.dist)) {
      best = { ...hit, path: obj };
    }
  }
  return best;
}

export function segmentIntersection(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number
): { x: number; y: number; t: number; u: number } | null {
  const rx = bx - ax;
  const ry = by - ay;
  const sx = dx - cx;
  const sy = dy - cy;
  const denom = rx * sy - ry * sx;
  if (Math.abs(denom) < 1e-8) return null;

  const qpx = cx - ax;
  const qpy = cy - ay;
  const t = (qpx * sy - qpy * sx) / denom;
  const u = (qpx * ry - qpy * rx) / denom;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;

  return {
    x: ax + t * rx,
    y: ay + t * ry,
    t,
    u
  };
}

function getBoxAxesAndCorners(box: OrientedBox): {
  corners: ReadonlyArray<{ x: number; y: number }>;
  axes: ReadonlyArray<{ x: number; y: number }>;
} {
  const rad = (box.rotationDeg * Math.PI) / 180;
  const ux = Math.cos(rad);
  const uy = Math.sin(rad);
  const vx = -uy;
  const vy = ux;
  const hw = box.width * 0.5;
  const hh = box.height * 0.5;

  return {
    axes: [
      { x: ux, y: uy },
      { x: vx, y: vy }
    ],
    corners: [
      { x: box.x + ux * hw + vx * hh, y: box.y + uy * hw + vy * hh },
      { x: box.x - ux * hw + vx * hh, y: box.y - uy * hw + vy * hh },
      { x: box.x - ux * hw - vx * hh, y: box.y - uy * hw - vy * hh },
      { x: box.x + ux * hw - vx * hh, y: box.y + uy * hw - vy * hh }
    ]
  };
}

/**
 * Exact Separating Axis Theorem (SAT) overlap check for two oriented rectangles
 * with optional spacing padding between buildings.
 */
export function doOrientedRectsOverlap(
  a: OrientedBox,
  b: OrientedBox,
  paddingDoc = 2
): boolean {
  const maxHalfA = Math.hypot(a.width * 0.5, a.height * 0.5);
  const maxHalfB = Math.hypot(b.width * 0.5, b.height * 0.5);
  if (Math.hypot(a.x - b.x, a.y - b.y) > maxHalfA + maxHalfB + paddingDoc) {
    return false;
  }

  const paddedA: OrientedBox = {
    ...a,
    width: a.width + paddingDoc,
    height: a.height + paddingDoc
  };
  const paddedB: OrientedBox = {
    ...b,
    width: b.width + paddingDoc,
    height: b.height + paddingDoc
  };

  const geomA = getBoxAxesAndCorners(paddedA);
  const geomB = getBoxAxesAndCorners(paddedB);
  const axes = [...geomA.axes, ...geomB.axes];

  for (const axis of axes) {
    let minA = Infinity;
    let maxA = -Infinity;
    for (const c of geomA.corners) {
      const p = c.x * axis.x + c.y * axis.y;
      if (p < minA) minA = p;
      if (p > maxA) maxA = p;
    }

    let minB = Infinity;
    let maxB = -Infinity;
    for (const c of geomB.corners) {
      const p = c.x * axis.x + c.y * axis.y;
      if (p < minB) minB = p;
      if (p > maxB) maxB = p;
    }

    if (maxA <= minB || maxB <= minA) {
      return false;
    }
  }

  return true;
}

export function isPointInPolygon(
  px: number,
  py: number,
  pts: readonly number[]
): boolean {
  const count = Math.floor(pts.length / 2);
  if (count < 3) return false;
  let inside = false;
  for (let i = 0, j = count - 1; i < count; j = i, i += 1) {
    const xi = pts[i * 2];
    const yi = pts[i * 2 + 1];
    const xj = pts[j * 2];
    const yj = pts[j * 2 + 1];
    const intersect =
      yi > py !== yj > py &&
      px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function getOrientedBoxPolygon(box: OrientedBox): number[] {
  const rad = (box.rotationDeg * Math.PI) / 180;
  const ux = Math.cos(rad);
  const uy = Math.sin(rad);
  const vx = -uy;
  const vy = ux;
  const hw = box.width * 0.5;
  const hh = box.height * 0.5;
  return [
    box.x - ux * hw - vx * hh,
    box.y - uy * hw - vy * hh,
    box.x + ux * hw - vx * hh,
    box.y + uy * hw - vy * hh,
    box.x + ux * hw + vx * hh,
    box.y + uy * hw + vy * hh,
    box.x - ux * hw + vx * hh,
    box.y - uy * hw + vy * hh
  ];
}

export function getBuildingWorldPolygon(building: BuildingObject): number[] {
  if (building.shape === 'polygon' && building.polygon && building.polygon.length >= 6) {
    const count = Math.floor(building.polygon.length / 2);
    const rad = (building.rotationDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const out = new Array<number>(count * 2);
    for (let i = 0; i < count; i += 1) {
      const lx = building.polygon[i * 2];
      const ly = building.polygon[i * 2 + 1];
      out[i * 2] = building.x + lx * cos - ly * sin;
      out[i * 2 + 1] = building.y + lx * sin + ly * cos;
    }
    return out;
  }
  if (building.shape === 'tower') {
    const r = Math.min(building.width, building.height) * 0.5;
    const out: number[] = [];
    for (let i = 0; i < 8; i += 1) {
      const a = (Math.PI * 2 * i) / 8;
      out.push(building.x + Math.cos(a) * r, building.y + Math.sin(a) * r);
    }
    return out;
  }
  return getOrientedBoxPolygon(building);
}

export function getPlazaWorldPolygon(plaza: PlazaObject): number[] {
  if (plaza.shape === 'polygon' && plaza.polygon && plaza.polygon.length >= 6) {
    const count = Math.floor(plaza.polygon.length / 2);
    const rad = (plaza.rotationDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const out = new Array<number>(count * 2);
    for (let i = 0; i < count; i += 1) {
      const lx = plaza.polygon[i * 2];
      const ly = plaza.polygon[i * 2 + 1];
      out[i * 2] = plaza.x + lx * cos - ly * sin;
      out[i * 2 + 1] = plaza.y + lx * sin + ly * cos;
    }
    return out;
  }
  if (plaza.shape === 'circle' || plaza.shape === 'octagon') {
    const sides = plaza.shape === 'octagon' ? 8 : 12;
    const hw = plaza.width * 0.5;
    const hh = plaza.height * 0.5;
    const rad = (plaza.rotationDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const out: number[] = [];
    for (let i = 0; i < sides; i += 1) {
      const a = (Math.PI * 2 * i) / sides;
      const lx = Math.cos(a) * hw;
      const ly = Math.sin(a) * hh;
      out.push(plaza.x + lx * cos - ly * sin, plaza.y + lx * sin + ly * cos);
    }
    return out;
  }
  return getOrientedBoxPolygon(plaza);
}

function getPolygonBounds(pts: readonly number[]): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
} {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const count = Math.floor(pts.length / 2);
  for (let i = 0; i < count; i += 1) {
    const x = pts[i * 2];
    const y = pts[i * 2 + 1];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

export function doPolygonsOverlap(
  polyA: readonly number[],
  polyB: readonly number[],
  paddingDoc = 0
): boolean {
  const countA = Math.floor(polyA.length / 2);
  const countB = Math.floor(polyB.length / 2);
  if (countA < 3 || countB < 3) return false;

  const bA = getPolygonBounds(polyA);
  const bB = getPolygonBounds(polyB);
  if (
    bA.maxX + paddingDoc < bB.minX ||
    bB.maxX + paddingDoc < bA.minX ||
    bA.maxY + paddingDoc < bB.minY ||
    bB.maxY + paddingDoc < bA.minY
  ) {
    return false;
  }

  for (let i = 0; i < countA; i += 1) {
    const ax = polyA[i * 2];
    const ay = polyA[i * 2 + 1];
    if (isPointInPolygon(ax, ay, polyB)) return true;
    const aNext = (i + 1) % countA;
    const bx = polyA[aNext * 2];
    const by = polyA[aNext * 2 + 1];

    for (let j = 0; j < countB; j += 1) {
      const cx = polyB[j * 2];
      const cy = polyB[j * 2 + 1];
      const bNext = (j + 1) % countB;
      const dx = polyB[bNext * 2];
      const dy = polyB[bNext * 2 + 1];
      if (segmentIntersection(ax, ay, bx, by, cx, cy, dx, dy)) {
        return true;
      }
      if (paddingDoc > 0) {
        if (distPointToSegment(ax, ay, cx, cy, dx, dy).dist <= paddingDoc) {
          return true;
        }
        if (distPointToSegment(cx, cy, ax, ay, bx, by).dist <= paddingDoc) {
          return true;
        }
      }
    }
  }

  for (let j = 0; j < countB; j += 1) {
    if (isPointInPolygon(polyB[j * 2], polyB[j * 2 + 1], polyA)) {
      return true;
    }
  }

  return false;
}

export function isPointInsidePlaza(
  px: number,
  py: number,
  plaza: PlazaObject,
  paddingDoc = 0
): boolean {
  const dx = px - plaza.x;
  const dy = py - plaza.y;
  const rad = (-plaza.rotationDeg * Math.PI) / 180;
  const lx = dx * Math.cos(rad) - dy * Math.sin(rad);
  const ly = dx * Math.sin(rad) + dy * Math.cos(rad);
  const hw = plaza.width * 0.5 + paddingDoc;
  const hh = plaza.height * 0.5 + paddingDoc;
  if (plaza.shape === 'circle') {
    const rx = Math.max(1, hw);
    const ry = Math.max(1, hh);
    return (lx * lx) / (rx * rx) + (ly * ly) / (ry * ry) <= 1;
  }
  return Math.abs(lx) <= hw && Math.abs(ly) <= hh;
}

function segmentIntersectsExpandedAabb(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  halfW: number,
  halfH: number
): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dy = by - ay;

  const clip = (p: number, q: number): boolean => {
    if (Math.abs(p) < 1e-9) {
      return q >= 0;
    }
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };

  return (
    clip(-dx, ax + halfW) &&
    clip(dx, halfW - ax) &&
    clip(-dy, ay + halfH) &&
    clip(dy, halfH - ay)
  );
}

/**
 * Exact Oriented Bounding Box vs polyline corridor check in the building's local rotated frame
 * so long buildings aligned to a street sit cleanly at the curb without wasting block space.
 */
export function doesOrientedBoxTouchPath(
  box: OrientedBox,
  path: PathObject,
  marginDoc = 2.0
): boolean {
  const pts = path.points;
  const count = Math.floor(pts.length / 2);
  if (count < 2) return false;

  const roadHalf = path.strokeWidthDoc * 0.52 + marginDoc;
  const halfW = box.width * 0.5 + roadHalf;
  const halfH = box.height * 0.5 + roadHalf;
  const boxRad = (-box.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(boxRad);
  const sin = Math.sin(boxRad);

  if (Math.abs(path.rotationDeg) < 1e-6) {
    const ox = path.x - box.x;
    const oy = path.y - box.y;
    for (let i = 0; i < count - 1; i += 1) {
      const dx0 = ox + pts[i * 2];
      const dy0 = oy + pts[i * 2 + 1];
      const dx1 = ox + pts[(i + 1) * 2];
      const dy1 = oy + pts[(i + 1) * 2 + 1];
      const lax = dx0 * cos - dy0 * sin;
      const lay = dx0 * sin + dy0 * cos;
      const lbx = dx1 * cos - dy1 * sin;
      const lby = dx1 * sin + dy1 * cos;
      if (segmentIntersectsExpandedAabb(lax, lay, lbx, lby, halfW, halfH)) {
        return true;
      }
    }
    return false;
  }

  const pRad = (path.rotationDeg * Math.PI) / 180;
  const pCos = Math.cos(pRad);
  const pSin = Math.sin(pRad);
  for (let i = 0; i < count - 1; i += 1) {
    const lx0 = pts[i * 2];
    const ly0 = pts[i * 2 + 1];
    const lx1 = pts[(i + 1) * 2];
    const ly1 = pts[(i + 1) * 2 + 1];
    const dx0 = path.x + lx0 * pCos - ly0 * pSin - box.x;
    const dy0 = path.y + lx0 * pSin + ly0 * pCos - box.y;
    const dx1 = path.x + lx1 * pCos - ly1 * pSin - box.x;
    const dy1 = path.y + lx1 * pSin + ly1 * pCos - box.y;
    const lax = dx0 * cos - dy0 * sin;
    const lay = dx0 * sin + dy0 * cos;
    const lbx = dx1 * cos - dy1 * sin;
    const lby = dx1 * sin + dy1 * cos;
    if (segmentIntersectsExpandedAabb(lax, lay, lbx, lby, halfW, halfH)) {
      return true;
    }
  }
  return false;
}

export function isBoxBlockedByExistingFeatures(
  doc: MapDocument,
  candidate: OrientedBox,
  candidateRadiusDoc: number,
  extraBoxes: readonly OrientedBox[] = [],
  paddingDoc = 2.5
): boolean {
  for (const box of extraBoxes) {
    if (doOrientedRectsOverlap(candidate, box, paddingDoc)) {
      return true;
    }
  }

  const candidatePoly =
    extraBoxes.length > 0 ||
    doc.manifest.objects.some((o) => o.type === 'building' && o.shape === 'polygon')
      ? getOrientedBoxPolygon(candidate)
      : null;

  for (const obj of doc.manifest.objects) {
    if (obj.type === 'building') {
      if (obj.shape === 'polygon' && obj.polygon && candidatePoly) {
        if (doPolygonsOverlap(candidatePoly, getBuildingWorldPolygon(obj), paddingDoc)) {
          return true;
        }
      } else if (doOrientedRectsOverlap(candidate, obj, paddingDoc)) {
        return true;
      }
    } else if (obj.type === 'plaza') {
      if (obj.shape === 'polygon' && obj.polygon && candidatePoly) {
        if (
          doPolygonsOverlap(
            candidatePoly,
            getPlazaWorldPolygon(obj),
            candidateRadiusDoc * 0.35 + 4
          )
        ) {
          return true;
        }
      } else if (doOrientedRectsOverlap(candidate, obj, candidateRadiusDoc * 0.35 + 4)) {
        return true;
      }
    } else if (obj.type === 'path' && URBAN_BLOCKING_PATH_KINDS.has(obj.kind)) {
      const roadMargin = obj.kind === 'river' || obj.kind === 'canal' ? 4.5 : 2.0;
      if (doesOrientedBoxTouchPath(candidate, obj, roadMargin)) {
        return true;
      }
    }
  }

  return false;
}

export function findOverlappingBuildingIdsForPlaza(
  doc: MapDocument,
  plaza: PlazaObject,
  marginDoc = 3
): string[] {
  const ids: string[] = [];
  const plazaPoly = plaza.shape === 'polygon' ? getPlazaWorldPolygon(plaza) : null;
  for (const obj of doc.manifest.objects) {
    if (obj.type !== 'building') continue;
    const building = obj as BuildingObject;
    if (plazaPoly || building.shape === 'polygon') {
      if (
        doPolygonsOverlap(
          plazaPoly ?? getPlazaWorldPolygon(plaza),
          getBuildingWorldPolygon(building),
          marginDoc
        )
      ) {
        ids.push(building.id);
      }
    } else if (doOrientedRectsOverlap(plaza, building, marginDoc)) {
      ids.push(building.id);
    }
  }
  return ids;
}

function findSnapPointOnFilteredNetwork(
  doc: MapDocument,
  docX: number,
  docY: number,
  snapRadiusDoc: number,
  allowedKinds: ReadonlySet<PathKind>,
  includePlazas: boolean
): { x: number; y: number; snapped: boolean } {
  let bestDist = snapRadiusDoc;
  let bestX = docX;
  let bestY = docY;
  let snapped = false;

  for (const obj of doc.manifest.objects) {
    if (obj.type === 'path' && allowedKinds.has(obj.kind)) {
      const pts =
        obj.kind === 'river' ? getRiverWorldSpinePoints(obj) : getPathWorldPoints(obj);
      const count = Math.floor(pts.length / 2);
      if (count < 2) continue;
      // Prioritize endpoints first with slight bonus for crisp confluence / junction snaps
      for (const idx of [0, count - 1]) {
        const vx = pts[idx * 2];
        const vy = pts[idx * 2 + 1];
        const d = Math.hypot(docX - vx, docY - vy) * 0.8;
        if (d < bestDist) {
          bestDist = d;
          bestX = vx;
          bestY = vy;
          snapped = true;
        }
      }
      const hit = closestPointOnWorldPoints(docX, docY, pts);
      if (hit && hit.dist < bestDist) {
        bestDist = hit.dist;
        bestX = hit.projX;
        bestY = hit.projY;
        snapped = true;
      }
    } else if (includePlazas && obj.type === 'plaza') {
      const hw = obj.width * 0.5;
      const hh = obj.height * 0.5;
      const rad = (obj.rotationDeg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const toWorld = (lx: number, ly: number) => ({
        x: obj.x + lx * cos - ly * sin,
        y: obj.y + lx * sin + ly * cos
      });
      const cardinals = [
        toWorld(0, -hh + 1.5),
        toWorld(hw - 1.5, 0),
        toWorld(0, hh - 1.5),
        toWorld(-hw + 1.5, 0)
      ];
      for (const pt of cardinals) {
        const d = Math.hypot(docX - pt.x, docY - pt.y) * 0.82;
        if (d < bestDist) {
          bestDist = d;
          bestX = pt.x;
          bestY = pt.y;
          snapped = true;
        }
      }

      // Also project along rotated plaza edges for non-cardinal entering streets
      const dx = docX - obj.x;
      const dy = docY - obj.y;
      const localX = dx * cos + dy * sin;
      const localY = -dx * sin + dy * cos;
      const edges: ReadonlyArray<readonly [number, number, number, number]> = [
        [-hw, -hh, hw, -hh],
        [hw, -hh, hw, hh],
        [hw, hh, -hw, hh],
        [-hw, hh, -hw, -hh]
      ];
      for (const [ax, ay, bx, by] of edges) {
        const edgeHit = distPointToSegment(localX, localY, ax, ay, bx, by);
        if (edgeHit.dist < bestDist) {
          // Nudge 1.5u inward so the street enters cleanly inside the plaza perimeter
          const lenToCenter = Math.hypot(edgeHit.projX, edgeHit.projY) || 1;
          const insetX = edgeHit.projX - (edgeHit.projX / lenToCenter) * 1.5;
          const insetY = edgeHit.projY - (edgeHit.projY / lenToCenter) * 1.5;
          const wp = toWorld(insetX, insetY);
          bestDist = edgeHit.dist;
          bestX = wp.x;
          bestY = wp.y;
          snapped = true;
        }
      }
    }
  }

  return { x: bestX, y: bestY, snapped };
}

const URBAN_SNAP_KINDS = new Set<PathKind>(['avenue', 'road', 'alley', 'canal', 'river', 'wall']);
const ROAD_SNAP_KINDS = new Set<PathKind>(['avenue', 'road', 'alley']);
const RIVER_SNAP_KINDS = new Set<PathKind>(['river', 'canal']);
const CANAL_SNAP_KINDS = new Set<PathKind>(['canal', 'river']);

/**
 * Snaps a point to the nearest endpoint or segment of existing streets/canals/plaza
 * perimeters when drawing roads or walls manually.
 */
export function findSnapPointOnUrbanPaths(
  doc: MapDocument,
  docX: number,
  docY: number,
  snapRadiusDoc = 20
): { x: number; y: number; snapped: boolean } {
  return findSnapPointOnFilteredNetwork(
    doc,
    docX,
    docY,
    snapRadiusDoc,
    URBAN_SNAP_KINDS,
    true
  );
}

/**
 * Context-aware snap for any vector path tool (`river` -> parent river centerlines,
 * `road`/`avenue`/`alley` -> roads & plazas, `canal` -> canals, `wall` -> walls & roads).
 */
export function findSnapPointForPathKind(
  doc: MapDocument,
  docX: number,
  docY: number,
  kind: PathKind,
  snapRadiusDoc?: number
): { x: number; y: number; snapped: boolean } {
  if (kind === 'river') {
    return findSnapPointOnFilteredNetwork(
      doc,
      docX,
      docY,
      snapRadiusDoc ?? 24,
      RIVER_SNAP_KINDS,
      false
    );
  }
  if (kind === 'road' || kind === 'avenue' || kind === 'alley') {
    return findSnapPointOnFilteredNetwork(
      doc,
      docX,
      docY,
      snapRadiusDoc ?? 20,
      ROAD_SNAP_KINDS,
      true
    );
  }
  if (kind === 'canal') {
    return findSnapPointOnFilteredNetwork(
      doc,
      docX,
      docY,
      snapRadiusDoc ?? 20,
      CANAL_SNAP_KINDS,
      false
    );
  }
  if (kind === 'wall') {
    return findSnapPointOnUrbanPaths(doc, docX, docY, snapRadiusDoc ?? 18);
  }
  return { x: docX, y: docY, snapped: false };
}

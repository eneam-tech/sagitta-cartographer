import { clampNumber } from '../model/coordinates';
import {
  BuildingMaterial,
  BuildingObject,
  BuildingRenderStyle,
  BuildingShape,
  BuildingWealthTier,
  DEFAULT_LAYER_BUILDINGS_ID,
  DEFAULT_LAYER_VECTORS_ID,
  MapDocument,
  MapObject,
  PathObject
} from '../model/document';
import {
  createBuildingObject,
  createPolygonBuildingObject,
  createPolygonPlazaObject
} from '../objects/objectCommands';
import {
  OrientedBox,
  closestPointOnWorldPoints,
  createSeededRng,
  distPointToSegment,
  doOrientedRectsOverlap,
  getBuildingWorldPolygon,
  getCityThemePalette,
  getMaterialStyle,
  getPathWorldPoints,
  getPlazaWorldPolygon,
  getWealthTierPalette,
  isPointInPolygon,
  sampleLandMaskAtDoc,
  segmentIntersection
} from './geometry';
import { DistrictPresetId } from './smartDistrictBrush';
import { collectNearbyWaterPaths, isPointInUrbanWater } from './waterCrossings';

export type PolygonBlockType =
  | 'burgage'
  | 'haussmann'
  | 'perimeter-row'
  | 'field'
  | 'sawmill'
  | 'workshop'
  | 'bank'
  | 'plaza-area';

export interface PolygonBlockOptions {
  blockType: PolygonBlockType;
  wealthTier: BuildingWealthTier;
  material: BuildingMaterial;
  wingDepthDoc: number;
  preset: DistrictPresetId;
  density: number;
  buildingScale: number;
  irregularity: number;
  renderStyle: 'auto' | BuildingRenderStyle;
  adaptToSurroundings?: boolean;
  layerId?: string;
  vectorLayerId?: string;
  seed?: number;
  respectWater?: boolean;
}

export function computeSignedPolygonArea(pts: readonly number[]): number {
  const n = Math.floor(pts.length / 2);
  if (n < 3) return 0;
  let sum = 0;
  for (let i = 0; i < n; i += 1) {
    const j = (i + 1) % n;
    sum += pts[i * 2] * pts[j * 2 + 1] - pts[j * 2] * pts[i * 2 + 1];
  }
  return sum * 0.5;
}

export function computePolygonCentroid(pts: readonly number[]): { x: number; y: number } {
  const n = Math.floor(pts.length / 2);
  if (n === 0) return { x: 0, y: 0 };
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < n; i += 1) {
    sx += pts[i * 2];
    sy += pts[i * 2 + 1];
  }
  return { x: sx / n, y: sy / n };
}

function getBounds(pts: readonly number[]): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
} {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const n = Math.floor(pts.length / 2);
  for (let i = 0; i < n; i += 1) {
    const x = pts[i * 2];
    const y = pts[i * 2 + 1];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

/**
 * Deduplicates consecutive vertices, strips near-collinear points, and enforces
 * consistent clockwise winding in screen Y-down coordinates (`signedArea > 0`).
 */
export function cleanPolygonVertices(
  pts: readonly number[],
  minEdgeLen = 4,
  collinearTol = 0.8
): number[] {
  const rawCount = Math.floor(pts.length / 2);
  if (rawCount < 3) return [];

  const deduped: number[] = [];
  for (let i = 0; i < rawCount; i += 1) {
    const px = pts[i * 2];
    const py = pts[i * 2 + 1];
    if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
    if (deduped.length === 0) {
      deduped.push(px, py);
    } else {
      const lx = deduped[deduped.length - 2];
      const ly = deduped[deduped.length - 1];
      if (Math.hypot(px - lx, py - ly) >= minEdgeLen) {
        deduped.push(px, py);
      }
    }
  }
  if (deduped.length >= 6) {
    const fx = deduped[0];
    const fy = deduped[1];
    const lx = deduped[deduped.length - 2];
    const ly = deduped[deduped.length - 1];
    if (Math.hypot(fx - lx, fy - ly) < minEdgeLen) {
      deduped.pop();
      deduped.pop();
    }
  }
  if (deduped.length < 6) return [];

  // Strip collinear vertices
  const simplified: number[] = [];
  const dCount = deduped.length / 2;
  for (let i = 0; i < dCount; i += 1) {
    const prev = (i - 1 + dCount) % dCount;
    const next = (i + 1) % dCount;
    const ax = deduped[prev * 2];
    const ay = deduped[prev * 2 + 1];
    const bx = deduped[i * 2];
    const by = deduped[i * 2 + 1];
    const cx = deduped[next * 2];
    const cy = deduped[next * 2 + 1];
    const hit = distPointToSegment(bx, by, ax, ay, cx, cy);
    if (hit.dist >= collinearTol) {
      simplified.push(bx, by);
    }
  }

  const finalPts = simplified.length >= 6 ? simplified : deduped;
  if (computeSignedPolygonArea(finalPts) < 0) {
    const reversed: number[] = [];
    for (let i = finalPts.length / 2 - 1; i >= 0; i -= 1) {
      reversed.push(finalPts[i * 2], finalPts[i * 2 + 1]);
    }
    return reversed;
  }
  return finalPts;
}

function hasSelfIntersection(pts: readonly number[]): boolean {
  const n = Math.floor(pts.length / 2);
  if (n < 4) return false;
  for (let i = 0; i < n; i += 1) {
    const iNext = (i + 1) % n;
    const ax = pts[i * 2];
    const ay = pts[i * 2 + 1];
    const bx = pts[iNext * 2];
    const by = pts[iNext * 2 + 1];
    for (let j = i + 2; j < n; j += 1) {
      if (i === 0 && j === n - 1) continue;
      const jNext = (j + 1) % n;
      const cx = pts[j * 2];
      const cy = pts[j * 2 + 1];
      const dx = pts[jNext * 2];
      const dy = pts[jNext * 2 + 1];
      if (segmentIntersection(ax, ay, bx, by, cx, cy, dx, dy)) {
        return true;
      }
    }
  }
  return false;
}

function computeInsetAttempt(outer: readonly number[], insetDoc: number): number[] | null {
  const n = Math.floor(outer.length / 2);
  if (n < 3) return null;

  const lines: Array<{
    px: number;
    py: number;
    dx: number;
    dy: number;
    nx: number;
    ny: number;
  }> = [];

  for (let i = 0; i < n; i += 1) {
    const j = (i + 1) % n;
    const ax = outer[i * 2];
    const ay = outer[i * 2 + 1];
    const bx = outer[j * 2];
    const by = outer[j * 2 + 1];
    const ex = bx - ax;
    const ey = by - ay;
    const len = Math.hypot(ex, ey);
    if (len < 1e-4) return null;
    const dx = ex / len;
    const dy = ey / len;
    // With signedArea > 0 in Y-down, inward normal is (-dy, dx)
    const nx = -dy;
    const ny = dx;
    lines.push({
      px: ax + nx * insetDoc,
      py: ay + ny * insetDoc,
      dx,
      dy,
      nx,
      ny
    });
  }

  const miterLimit = insetDoc * 2.3;
  const result: number[] = [];

  for (let i = 0; i < n; i += 1) {
    const prev = lines[(i - 1 + n) % n];
    const curr = lines[i];
    const vx = outer[i * 2];
    const vy = outer[i * 2 + 1];

    const denom = prev.dx * curr.dy - prev.dy * curr.dx;
    let ix: number;
    let iy: number;

    if (Math.abs(denom) < 1e-4) {
      ix = vx + curr.nx * insetDoc;
      iy = vy + curr.ny * insetDoc;
    } else {
      const rx = curr.px - prev.px;
      const ry = curr.py - prev.py;
      const t = (rx * curr.dy - ry * curr.dx) / denom;
      ix = prev.px + t * prev.dx;
      iy = prev.py + t * prev.dy;

      const distFromVertex = Math.hypot(ix - vx, iy - vy);
      if (!Number.isFinite(distFromVertex) || distFromVertex > miterLimit) {
        const avgNx = prev.nx + curr.nx;
        const avgNy = prev.ny + curr.ny;
        const avgLen = Math.hypot(avgNx, avgNy) || 1;
        ix = vx + (avgNx / avgLen) * Math.min(miterLimit, insetDoc * 1.45);
        iy = vy + (avgNy / avgLen) * Math.min(miterLimit, insetDoc * 1.45);
      }
    }

    result.push(Number(ix.toFixed(2)), Number(iy.toFixed(2)));
  }

  if (computeSignedPolygonArea(result) <= 0) {
    return null;
  }

  const cleaned = cleanPolygonVertices(result, 3, 0.5);
  if (cleaned.length < 6) return null;

  const outerArea = computeSignedPolygonArea(outer);
  const innerArea = computeSignedPolygonArea(cleaned);
  if (innerArea < Math.max(140, outerArea * 0.04)) {
    return null;
  }

  if (hasSelfIntersection(cleaned)) {
    return null;
  }

  // Ensure every inner vertex is strictly inside outer polygon and clear of outer edges
  const minClearance = insetDoc * 0.42;
  const cCount = cleaned.length / 2;
  for (let i = 0; i < cCount; i += 1) {
    const px = cleaned[i * 2];
    const py = cleaned[i * 2 + 1];
    if (!isPointInPolygon(px, py, outer)) {
      return null;
    }
    for (let e = 0; e < n; e += 1) {
      const eNext = (e + 1) % n;
      const d = distPointToSegment(
        px,
        py,
        outer[e * 2],
        outer[e * 2 + 1],
        outer[eNext * 2],
        outer[eNext * 2 + 1]
      ).dist;
      if (d < minClearance) {
        return null;
      }
    }
  }

  return cleaned;
}

/**
 * Safely insets a polygon inward by `insetDoc` with miter clamping and
 * self-intersection / topology validation. Returns `null` if the polygon is
 * too narrow for an interior courtyard.
 */
export function insetPolygon(
  pts: readonly number[],
  insetDoc: number
): number[] | null {
  const outer = cleanPolygonVertices(pts, 4, 0.5);
  if (outer.length < 6 || insetDoc <= 1) return null;

  const primary = computeInsetAttempt(outer, insetDoc);
  if (primary) return primary;

  return computeInsetAttempt(outer, insetDoc * 0.72);
}

/**
 * Snaps a polygon block vertex to the nearest street curb line or neighboring
 * building/plaza corner/edge so blocks align flush like Manor Lords plots.
 */
export function snapBlockVertexToSurroundings(
  doc: MapDocument,
  docX: number,
  docY: number,
  snapRadiusDoc = 20
): { x: number; y: number; snapped: boolean; snapKind?: 'road' | 'building' } {
  let bestDist = snapRadiusDoc;
  let bestX = docX;
  let bestY = docY;
  let snapped = false;
  let snapKind: 'road' | 'building' | undefined;

  for (const obj of doc.manifest.objects) {
    if (
      obj.type === 'path' &&
      (obj.kind === 'avenue' || obj.kind === 'road' || obj.kind === 'alley' || obj.kind === 'wall')
    ) {
      const wPts = getPathWorldPoints(obj);
      const hit = closestPointOnWorldPoints(docX, docY, wPts);
      if (!hit) continue;
      const curbOffset = obj.strokeWidthDoc * 0.54 + 2.5;
      const distToCurb = Math.abs(hit.dist - curbOffset);
      if (distToCurb < bestDist && hit.dist > 1e-3) {
        const nx = (docX - hit.projX) / hit.dist;
        const ny = (docY - hit.projY) / hit.dist;
        bestDist = distToCurb;
        bestX = hit.projX + nx * curbOffset;
        bestY = hit.projY + ny * curbOffset;
        snapped = true;
        snapKind = 'road';
      }
    } else if (obj.type === 'building') {
      if (obj.blockStyle === 'burgage-lot' || obj.blockStyle === 'field') continue;
      const poly = getBuildingWorldPolygon(obj);
      const n = Math.floor(poly.length / 2);
      for (let i = 0; i < n; i += 1) {
        const vx = poly[i * 2];
        const vy = poly[i * 2 + 1];
        const d = Math.hypot(docX - vx, docY - vy) * 0.85;
        if (d < bestDist) {
          bestDist = d;
          bestX = vx;
          bestY = vy;
          snapped = true;
          snapKind = 'building';
        }
      }
      const hit = closestPointOnWorldPoints(docX, docY, [...poly, poly[0], poly[1]]);
      if (hit && hit.dist < bestDist) {
        bestDist = hit.dist;
        bestX = hit.projX;
        bestY = hit.projY;
        snapped = true;
        snapKind = 'building';
      }
    }
  }

  return {
    x: Number(bestX.toFixed(2)),
    y: Number(bestY.toFixed(2)),
    snapped,
    snapKind
  };
}

function findDryUnblockedReferencePoint(
  doc: MapDocument,
  poly: readonly number[],
  waterPaths: ReturnType<typeof collectNearbyWaterPaths>,
  respectWater: boolean
): { x: number; y: number } | null {
  const c = computePolygonCentroid(poly);
  const b = getBounds(poly);
  const maxR = Math.max(24, Math.hypot(b.maxX - b.minX, b.maxY - b.minY) * 0.45);

  const isFree = (px: number, py: number) =>
    isPointInPolygon(px, py, poly) &&
    (!respectWater || !isPointInUrbanWater(doc, px, py, waterPaths, true));

  if (isFree(c.x, c.y)) return c;

  for (let r = 8; r <= maxR; r += 10) {
    for (let i = 0; i < 12; i += 1) {
      const a = (Math.PI * 2 * i) / 12;
      const sx = c.x + Math.cos(a) * r;
      const sy = c.y + Math.sin(a) * r;
      if (isFree(sx, sy)) return { x: sx, y: sy };
    }
  }

  const n = Math.floor(poly.length / 2);
  for (let i = 0; i < n; i += 1) {
    const vx = poly[i * 2];
    const vy = poly[i * 2 + 1];
    if (!respectWater || !isPointInUrbanWater(doc, vx, vy, waterPaths, true)) {
      return { x: vx, y: vy };
    }
  }

  return null;
}

/**
 * Manor Lords-style adaptive plot boundary:
 * pulls any perimeter vertices/samples that overlap water, existing streets,
 * or neighboring solid buildings/plazas neatly onto the dry curb / edge.
 */
export function adaptPlotPolygonToSurroundings(
  doc: MapDocument,
  rawWorldPts: readonly number[],
  options?: {
    respectWater?: boolean;
    respectRoads?: boolean;
    respectBuildings?: boolean;
    clearanceDoc?: number;
  }
): number[] | null {
  const cleaned = cleanPolygonVertices(rawWorldPts, 4, 0.6);
  if (cleaned.length < 6) return null;

  const respectWater = options?.respectWater !== false;
  const respectRoads = options?.respectRoads !== false;
  const respectBuildings = options?.respectBuildings !== false;
  const clearance = options?.clearanceDoc ?? 2.5;

  const bounds = getBounds(cleaned);
  const pad = 45;
  const waterPaths = respectWater
    ? collectNearbyWaterPaths(doc, {
        minX: bounds.minX - pad,
        minY: bounds.minY - pad,
        maxX: bounds.maxX + pad,
        maxY: bounds.maxY + pad
      })
    : [];

  const ref = findDryUnblockedReferencePoint(doc, cleaned, waterPaths, respectWater);
  if (!ref) return null;

  // Subdivide edges > 26u so long sides wrap smoothly around curved roads/rivers
  const n = cleaned.length / 2;
  const samples: number[] = [];
  for (let i = 0; i < n; i += 1) {
    const j = (i + 1) % n;
    const ax = cleaned[i * 2];
    const ay = cleaned[i * 2 + 1];
    const bx = cleaned[j * 2];
    const by = cleaned[j * 2 + 1];
    samples.push(ax, ay);
    const len = Math.hypot(bx - ax, by - ay);
    if (len > 28) {
      const segs = Math.min(8, Math.ceil(len / 24));
      for (let s = 1; s < segs; s += 1) {
        const t = s / segs;
        samples.push(ax + (bx - ax) * t, ay + (by - ay) * t);
      }
    }
  }

  // Collect nearby roads & solid buildings
  const nearbyRoads: Array<{ pts: number[]; halfW: number }> = [];
  const nearbyObstacles: Array<{ poly: number[]; closedPoly: number[] }> = [];

  for (const obj of doc.manifest.objects) {
    if (
      respectRoads &&
      obj.type === 'path' &&
      (obj.kind === 'avenue' || obj.kind === 'road' || obj.kind === 'alley' || obj.kind === 'wall')
    ) {
      const pts = getPathWorldPoints(obj);
      const b = getBounds(pts);
      const halfW = obj.strokeWidthDoc * 0.54 + clearance;
      if (
        b.maxX + halfW >= bounds.minX - pad &&
        b.minX - halfW <= bounds.maxX + pad &&
        b.maxY + halfW >= bounds.minY - pad &&
        b.minY - halfW <= bounds.maxY + pad
      ) {
        nearbyRoads.push({ pts, halfW });
      }
    } else if (respectBuildings && obj.type === 'building') {
      if (obj.blockStyle === 'burgage-lot' || obj.blockStyle === 'field') continue;
      const poly = getBuildingWorldPolygon(obj);
      const b = getBounds(poly);
      if (
        b.maxX + clearance >= bounds.minX - pad &&
        b.minX - clearance <= bounds.maxX + pad &&
        b.maxY + clearance >= bounds.minY - pad &&
        b.minY - clearance <= bounds.maxY + pad
      ) {
        nearbyObstacles.push({ poly, closedPoly: [...poly, poly[0], poly[1]] });
      }
    } else if (respectBuildings && obj.type === 'plaza') {
      const poly = getPlazaWorldPolygon(obj);
      const b = getBounds(poly);
      if (
        b.maxX + clearance >= bounds.minX - pad &&
        b.minX - clearance <= bounds.maxX + pad &&
        b.maxY + clearance >= bounds.minY - pad &&
        b.minY - clearance <= bounds.maxY + pad
      ) {
        nearbyObstacles.push({ poly, closedPoly: [...poly, poly[0], poly[1]] });
      }
    }
  }

  const sCount = samples.length / 2;
  const adapted: number[] = [];

  for (let i = 0; i < sCount; i += 1) {
    let px = samples[i * 2];
    let py = samples[i * 2 + 1];

    // 1. Water pullback via binary search toward dry ref
    if (respectWater && isPointInUrbanWater(doc, px, py, waterPaths, true)) {
      let lo = 0;
      let hi = 1;
      for (let step = 0; step < 6; step += 1) {
        const mid = (lo + hi) * 0.5;
        const tx = ref.x + (px - ref.x) * mid;
        const ty = ref.y + (py - ref.y) * mid;
        if (isPointInUrbanWater(doc, tx, ty, waterPaths, true)) {
          hi = mid;
        } else {
          lo = mid;
        }
      }
      const safeT = Math.max(0.05, lo * 0.94);
      px = ref.x + (px - ref.x) * safeT;
      py = ref.y + (py - ref.y) * safeT;
    }

    // 2. Road curb adaptation (push perpendicularly out of road on the side of ref)
    for (const road of nearbyRoads) {
      const hit = closestPointOnWorldPoints(px, py, road.pts);
      if (hit && hit.dist < road.halfW) {
        const rad = (hit.angleDeg * Math.PI) / 180;
        let nx = -Math.sin(rad);
        let ny = Math.cos(rad);
        const toRefX = ref.x - hit.projX;
        const toRefY = ref.y - hit.projY;
        if (toRefX * nx + toRefY * ny < 0) {
          nx = -nx;
          ny = -ny;
        }
        px = hit.projX + nx * road.halfW;
        py = hit.projY + ny * road.halfW;
      }
    }

    // 3. Solid building / plaza adaptation
    for (const obs of nearbyObstacles) {
      if (isPointInPolygon(px, py, obs.poly)) {
        const hit = closestPointOnWorldPoints(px, py, obs.closedPoly);
        if (hit) {
          let nx = hit.projX - px;
          let ny = hit.projY - py;
          const nLen = Math.hypot(nx, ny);
          if (nLen > 1e-4) {
            nx /= nLen;
            ny /= nLen;
          } else {
            nx = ref.x - px;
            ny = ref.y - py;
            const rLen = Math.hypot(nx, ny) || 1;
            nx /= rLen;
            ny /= rLen;
          }
          px = hit.projX + nx * clearance;
          py = hit.projY + ny * clearance;
        }
      }
    }

    adapted.push(Number(px.toFixed(2)), Number(py.toFixed(2)));
  }

  const finalAdapted = cleanPolygonVertices(adapted, 5, 1.35);
  if (finalAdapted.length >= 6 && Math.abs(computeSignedPolygonArea(finalAdapted)) >= 260 && !hasSelfIntersection(finalAdapted)) {
    return finalAdapted;
  }

  // Fallback: water-only clamp if complex surrounding obstacles caused self-intersection
  if (respectRoads || respectBuildings) {
    return adaptPlotPolygonToSurroundings(doc, rawWorldPts, {
      respectWater,
      respectRoads: false,
      respectBuildings: false,
      clearanceDoc: clearance
    });
  }
  return cleaned;
}

function isBoxInsidePolygon(box: OrientedBox, poly: readonly number[]): boolean {
  const rad = (box.rotationDeg * Math.PI) / 180;
  const ux = Math.cos(rad);
  const uy = Math.sin(rad);
  const vx = -uy;
  const vy = ux;
  const hw = box.width * 0.5;
  const hh = box.height * 0.5;

  const corners = [
    { x: box.x - ux * hw - vx * hh, y: box.y - uy * hw - vy * hh },
    { x: box.x + ux * hw - vx * hh, y: box.y + uy * hw - vy * hh },
    { x: box.x + ux * hw + vx * hh, y: box.y + uy * hw + vy * hh },
    { x: box.x - ux * hw + vx * hh, y: box.y - uy * hw + vy * hh }
  ];

  for (const c of corners) {
    if (!isPointInPolygon(c.x, c.y, poly)) {
      return false;
    }
  }
  return isPointInPolygon(box.x, box.y, poly);
}

function findPrimaryStreetFacingEdge(
  doc: MapDocument,
  poly: readonly number[]
): { edgeIndex: number; angleDeg: number; length: number } {
  const n = Math.floor(poly.length / 2);
  let bestIdx = 0;
  let bestScore = -Infinity;
  let bestAngle = 0;
  let bestLen = 0;

  const streetPaths: PathObject[] = [];
  for (const obj of doc.manifest.objects) {
    if (
      obj.type === 'path' &&
      (obj.kind === 'avenue' || obj.kind === 'road' || obj.kind === 'alley')
    ) {
      streetPaths.push(obj);
    }
  }

  for (let i = 0; i < n; i += 1) {
    const j = (i + 1) % n;
    const ax = poly[i * 2];
    const ay = poly[i * 2 + 1];
    const bx = poly[j * 2];
    const by = poly[j * 2 + 1];
    const len = Math.hypot(bx - ax, by - ay);
    const mx = (ax + bx) * 0.5;
    const my = (ay + by) * 0.5;

    let streetBonus = 0;
    for (const sp of streetPaths) {
      const hit = closestPointOnWorldPoints(mx, my, getPathWorldPoints(sp));
      if (hit && hit.dist < 48) {
        streetBonus = Math.max(streetBonus, (48 - hit.dist) * 4);
      }
    }

    const score = len + streetBonus;
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
      bestAngle = (Math.atan2(by - ay, bx - ax) * 180) / Math.PI;
      bestLen = len;
    }
  }

  return { edgeIndex: bestIdx, angleDeg: bestAngle, length: bestLen };
}

function populatePolygonInteriorBuildings(
  doc: MapDocument,
  innerPoly: readonly number[],
  primaryAngleDeg: number,
  placedBoxes: OrientedBox[],
  options: PolygonBlockOptions,
  rng: () => number,
  config?: {
    alleyGap?: number;
    colGap?: number;
    skipChance?: number;
    leaveCentralPocket?: boolean;
  }
): BuildingObject[] {
  const results: BuildingObject[] = [];
  const tier = options.wealthTier;
  const tierPalette = getWealthTierPalette(doc.theme, tier);
  const layerId = options.layerId ?? DEFAULT_LAYER_BUILDINGS_ID;
  const resolvedRenderStyle =
    options.renderStyle === 'auto' ? undefined : options.renderStyle;

  const innerArea = Math.abs(computeSignedPolygonArea(innerPoly));
  if (innerArea < 1800) return results;

  const center = computePolygonCentroid(innerPoly);
  const rad = (primaryAngleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);

  // Transform innerPoly into rotated frame aligned with primaryAngleDeg
  const n = Math.floor(innerPoly.length / 2);
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (let i = 0; i < n; i += 1) {
    const dx = innerPoly[i * 2] - center.x;
    const dy = innerPoly[i * 2 + 1] - center.y;
    const u = dx * cos + dy * sin;
    const v = -dx * sin + dy * cos;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }

  const specByTier: Record<
    BuildingWealthTier,
    { wMin: number; wMax: number; dMin: number; dMax: number }
  > = {
    1: { wMin: 16, wMax: 24, dMin: 13, dMax: 18 },
    2: { wMin: 22, wMax: 30, dMin: 16, dMax: 22 },
    3: { wMin: 26, wMax: 36, dMin: 20, dMax: 26 },
    4: { wMin: 32, wMax: 44, dMin: 22, dMax: 30 }
  };
  const spec = specByTier[tier];
  const rowGap = config?.alleyGap ?? (tier === 1 ? 9 : tier === 4 ? 14 : 11);
  const colGap = config?.colGap ?? (tier === 1 ? 4 : 5.5);
  const skipChance = config?.skipChance ?? 0.08;
  const pocketR =
    config?.leaveCentralPocket !== false && innerArea >= 24000 ? 22 : 0;

  let vCursor = minV + spec.dMin * 0.5 * options.buildingScale + 4;
  while (vCursor < maxV - spec.dMin * 0.4) {
    const rowDepth = clampNumber(
      (spec.dMin + rng() * (spec.dMax - spec.dMin)) * options.buildingScale,
      12,
      36
    );
    let uCursor = minU + 4;

    while (uCursor + spec.wMin * 0.85 <= maxU - 4) {
      const bW = clampNumber(
        (spec.wMin + rng() * (spec.wMax - spec.wMin)) * options.buildingScale,
        14,
        52
      );
      const bD = clampNumber(rowDepth * (0.88 + rng() * 0.2), 12, 36);
      const uMid = uCursor + bW * 0.5;
      const vMid = vCursor + (rng() - 0.5) * (tier === 1 ? 4 : 1.8);

      const wx = center.x + uMid * cos - vMid * sin;
      const wy = center.y + uMid * sin + vMid * cos;

      const inPocket = pocketR > 0 && Math.hypot(wx - center.x, wy - center.y) < pocketR;
      if (!inPocket && rng() >= skipChance) {
        const rotJitter =
          (rng() - 0.5) * (tier === 1 ? 10 : tier === 2 ? 5 : 2) *
          (0.4 + options.irregularity);
        const box: OrientedBox = {
          x: wx,
          y: wy,
          width: bW,
          height: bD,
          rotationDeg: primaryAngleDeg + rotJitter
        };

        const overlaps = placedBoxes.some((b) => doOrientedRectsOverlap(box, b, 3.2));
        if (
          !overlaps &&
          isBoxInsidePolygon(box, innerPoly) &&
          sampleLandMaskAtDoc(doc, wx, wy)
        ) {
          placedBoxes.push(box);
          let shape: BuildingShape = 'rect';
          if (tier === 3 && rng() < 0.3) shape = 'l-shape';
          if (tier === 4) {
            shape = rng() < 0.4 ? 'courtyard' : rng() < 0.7 ? 'l-shape' : 'rect';
          }
          const roofColor =
            tierPalette.roofColors[Math.floor(rng() * tierPalette.roofColors.length)] ??
            tierPalette.roofColors[0];
          results.push(
            createBuildingObject({
              layerId,
              shape,
              x: wx,
              y: wy,
              width: bW,
              height: bD,
              rotationDeg: box.rotationDeg,
              roofColor,
              wallColor: tierPalette.trimColor,
              renderStyle: resolvedRenderStyle,
              districtTag: options.preset,
              seed: Math.floor(rng() * 100000),
              wealthTier: tier
            })
          );
        }
      }

      uCursor += bW + colGap + rng() * 3;
    }

    vCursor += rowDepth + rowGap;
  }

  return results;
}

function buildBurgageLotsInPolygon(
  doc: MapDocument,
  outer: readonly number[],
  options: PolygonBlockOptions
): MapObject[] {
  const results: MapObject[] = [];
  const tier = options.wealthTier;
  const tierPalette = getWealthTierPalette(doc.theme, tier);
  const rng = createSeededRng((options.seed ?? 1337) >>> 0);
  const layerId = options.layerId ?? DEFAULT_LAYER_BUILDINGS_ID;
  const resolvedRenderStyle =
    options.renderStyle === 'auto' ? undefined : options.renderStyle;

  // 1. Yard / fenced burgage lot polygon underneath
  results.push(
    createPolygonBuildingObject(outer, {
      layerId,
      roofColor: tierPalette.yardColor,
      wallColor: tierPalette.trimColor,
      renderStyle: resolvedRenderStyle,
      districtTag: options.preset,
      seed: (options.seed ?? 1) + 3,
      blockStyle: 'burgage-lot',
      wealthTier: tier
    })
  );

  // 2. Place street-facing houses along the primary edges
  const n = outer.length / 2;
  const primary = findPrimaryStreetFacingEdge(doc, outer);
  const placedBoxes: OrientedBox[] = [];

  const lotSizeByTier: Record<BuildingWealthTier, { wMin: number; wMax: number; dMin: number; dMax: number }> = {
    1: { wMin: 18, wMax: 26, dMin: 14, dMax: 20 },
    2: { wMin: 24, wMax: 34, dMin: 18, dMax: 24 },
    3: { wMin: 30, wMax: 42, dMin: 22, dMax: 30 },
    4: { wMin: 38, wMax: 52, dMin: 26, dMax: 36 }
  };
  const spec = lotSizeByTier[tier];

  // Try primary edge first, then secondary long edges if polygon is big
  const edgeOrder: number[] = [primary.edgeIndex];
  for (let i = 0; i < n; i += 1) {
    if (i !== primary.edgeIndex) edgeOrder.push(i);
  }

  for (const eIdx of edgeOrder) {
    const j = (eIdx + 1) % n;
    const ax = outer[eIdx * 2];
    const ay = outer[eIdx * 2 + 1];
    const bx = outer[j * 2];
    const by = outer[j * 2 + 1];
    const edgeLen = Math.hypot(bx - ax, by - ay);
    if (edgeLen < spec.wMin + 6) continue;

    // Only populate additional edges if they are substantial (or primary)
    if (eIdx !== primary.edgeIndex && edgeLen < spec.wMin * 1.6) continue;

    const dx = (bx - ax) / edgeLen;
    const dy = (by - ay) / edgeLen;
    // Inward normal for CW Y-down polygon
    const nx = -dy;
    const ny = dx;
    const angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI;

    let cursor = 5;
    while (cursor + spec.wMin <= edgeLen - 5) {
      const houseW = clampNumber(
        (spec.wMin + rng() * (spec.wMax - spec.wMin)) * options.buildingScale,
        14,
        edgeLen - cursor - 4
      );
      const houseD = clampNumber(
        (spec.dMin + rng() * (spec.dMax - spec.dMin)) * options.buildingScale,
        12,
        44
      );
      const setback = tier >= 3 ? 4.5 : 3.5;
      const cx = ax + dx * (cursor + houseW * 0.5) + nx * (houseD * 0.5 + setback);
      const cy = ay + dy * (cursor + houseW * 0.5) + ny * (houseD * 0.5 + setback);

      const box: OrientedBox = {
        x: cx,
        y: cy,
        width: houseW,
        height: houseD,
        rotationDeg: angleDeg
      };

      const overlaps = placedBoxes.some((b) => doOrientedRectsOverlap(box, b, 3.5));
      if (!overlaps && isBoxInsidePolygon(box, outer) && sampleLandMaskAtDoc(doc, cx, cy)) {
        placedBoxes.push(box);
        let shape: BuildingShape = 'rect';
        if (tier === 3 && rng() < 0.35) shape = 'l-shape';
        if (tier === 4) shape = rng() < 0.45 ? 'courtyard' : rng() < 0.7 ? 'l-shape' : 'rect';

        const roofColor =
          tierPalette.roofColors[Math.floor(rng() * tierPalette.roofColors.length)] ??
          tierPalette.roofColors[0];

        results.push(
          createBuildingObject({
            layerId,
            shape,
            x: cx,
            y: cy,
            width: houseW,
            height: houseD,
            rotationDeg: angleDeg,
            roofColor,
            wallColor: tierPalette.trimColor,
            renderStyle: resolvedRenderStyle,
            districtTag: options.preset,
            seed: Math.floor(rng() * 100000),
            wealthTier: tier
          })
        );
      }

      const gap = tier === 1 ? 5 + rng() * 5 : tier === 4 ? 6 + rng() * 5 : 4 + rng() * 4;
      cursor += houseW + gap;
    }
  }

  // 3. If the block is large, populate its interior cleanly with inner rows & alleys
  const innerInset = clampNumber(spec.dMax * options.buildingScale + 12, 24, 54);
  const innerZone = insetPolygon(outer, innerInset);
  if (innerZone && Math.abs(computeSignedPolygonArea(innerZone)) >= 2000) {
    const interiorBuildings = populatePolygonInteriorBuildings(
      doc,
      innerZone,
      primary.angleDeg,
      placedBoxes,
      options,
      rng,
      { alleyGap: tier === 1 ? 9 : 12, colGap: 5, skipChance: 0.06 }
    );
    results.push(...interiorBuildings);
  }

  return results;
}

function buildPerimeterRowBuildings(
  doc: MapDocument,
  outer: readonly number[],
  options: PolygonBlockOptions
): BuildingObject[] {
  const results: BuildingObject[] = [];
  const tierPalette = getWealthTierPalette(doc.theme, options.wealthTier);
  const rng = createSeededRng((options.seed ?? 2027) >>> 0);
  const layerId = options.layerId ?? DEFAULT_LAYER_BUILDINGS_ID;
  const resolvedRenderStyle =
    options.renderStyle === 'auto' ? undefined : options.renderStyle;
  const placedBoxes: OrientedBox[] = [];
  const n = outer.length / 2;
  const depthBase = clampNumber(options.wingDepthDoc, 16, 46);

  for (let i = 0; i < n; i += 1) {
    const j = (i + 1) % n;
    const ax = outer[i * 2];
    const ay = outer[i * 2 + 1];
    const bx = outer[j * 2];
    const by = outer[j * 2 + 1];
    const edgeLen = Math.hypot(bx - ax, by - ay);
    if (edgeLen < 22) continue;

    const dx = (bx - ax) / edgeLen;
    const dy = (by - ay) / edgeLen;
    const nx = -dy;
    const ny = dx;
    const angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI;

    let cursor = 3;
    while (cursor + 18 <= edgeLen - 3) {
      const lotW = clampNumber(
        (24 + rng() * 18) * options.buildingScale,
        16,
        edgeLen - cursor - 3
      );
      const lotD = clampNumber(depthBase * (0.84 + rng() * 0.22), 14, 48);
      const cx = ax + dx * (cursor + lotW * 0.5) + nx * (lotD * 0.5 + 2);
      const cy = ay + dy * (cursor + lotW * 0.5) + ny * (lotD * 0.5 + 2);

      const box: OrientedBox = {
        x: cx,
        y: cy,
        width: lotW,
        height: lotD,
        rotationDeg: angleDeg
      };

      const overlaps = placedBoxes.some((b) => doOrientedRectsOverlap(box, b, 1.5));
      if (!overlaps && isBoxInsidePolygon(box, outer) && sampleLandMaskAtDoc(doc, cx, cy)) {
        placedBoxes.push(box);
        const roofColor =
          tierPalette.roofColors[Math.floor(rng() * tierPalette.roofColors.length)] ??
          tierPalette.roofColors[0];
        results.push(
          createBuildingObject({
            layerId,
            shape: options.wealthTier >= 3 && rng() < 0.25 ? 'l-shape' : 'rect',
            x: cx,
            y: cy,
            width: lotW,
            height: lotD,
            rotationDeg: angleDeg,
            roofColor,
            wallColor: tierPalette.trimColor,
            renderStyle: resolvedRenderStyle,
            districtTag: options.preset,
            seed: Math.floor(rng() * 100000),
            wealthTier: options.wealthTier
          })
        );
      }
      cursor += lotW + 2.5;
    }
  }

  // On very large perimeter-row blocks, add airy courtyard pavilions inside
  if (Math.abs(computeSignedPolygonArea(outer)) >= 14000) {
    const innerZone = insetPolygon(outer, depthBase + 18);
    if (innerZone && Math.abs(computeSignedPolygonArea(innerZone)) >= 3200) {
      const primary = findPrimaryStreetFacingEdge(doc, outer);
      const interior = populatePolygonInteriorBuildings(
        doc,
        innerZone,
        primary.angleDeg,
        placedBoxes,
        options,
        rng,
        { alleyGap: 16, colGap: 8, skipChance: 0.25, leaveCentralPocket: true }
      );
      results.push(...interior);
    }
  }

  return results;
}

/**
 * Generates adaptive Manor Lords plots, Parisian Haussmann perimeter blocks,
 * agricultural fields, sawmills, workshops, banks, or custom plazas inside
 * a user-drawn polygon boundary.
 */
export function buildPolygonBlockObjects(
  doc: MapDocument,
  rawWorldPolygon: readonly number[],
  options: PolygonBlockOptions
): MapObject[] {
  const outer =
    options.adaptToSurroundings !== false
      ? adaptPlotPolygonToSurroundings(doc, rawWorldPolygon, {
          respectWater: options.respectWater !== false,
          respectRoads: true,
          respectBuildings: true
        })
      : adaptPlotPolygonToSurroundings(doc, rawWorldPolygon, {
          respectWater: options.respectWater !== false,
          respectRoads: false,
          respectBuildings: false
        });

  if (!outer || outer.length < 6) {
    return [];
  }

  const layerId = options.layerId ?? DEFAULT_LAYER_BUILDINGS_ID;
  const vectorLayerId = options.vectorLayerId ?? DEFAULT_LAYER_VECTORS_ID;
  const resolvedRenderStyle =
    options.renderStyle === 'auto' ? undefined : options.renderStyle;
  const rng = createSeededRng((options.seed ?? 42) >>> 0);
  const palette = getCityThemePalette(doc.theme);
  const tierPalette = getWealthTierPalette(doc.theme, options.wealthTier);
  const matStyle = getMaterialStyle(options.material, doc.theme);
  const area = Math.abs(computeSignedPolygonArea(outer));

  if (options.blockType === 'plaza-area') {
    const centerpiece =
      area >= 5500 ? 'fountain' : area >= 2200 ? 'obelisk' : 'none';
    return [
      createPolygonPlazaObject(outer, {
        layerId: vectorLayerId,
        fillColor: palette.plazaFill,
        borderColor: palette.streetBorder,
        centerpiece
      })
    ];
  }

  if (options.blockType === 'burgage') {
    return buildBurgageLotsInPolygon(doc, outer, options);
  }

  if (options.blockType === 'perimeter-row') {
    return buildPerimeterRowBuildings(doc, outer, options);
  }

  if (options.blockType === 'haussmann') {
    const depth = clampNumber(
      options.wingDepthDoc + (options.wealthTier - 2) * 3,
      16,
      54
    );
    const courtyardWorld = insetPolygon(outer, depth) ?? undefined;
    const roofColor =
      tierPalette.roofColors[Math.floor(rng() * tierPalette.roofColors.length)] ??
      tierPalette.roofColors[0];
    const mainBlock = createPolygonBuildingObject(outer, {
      layerId,
      roofColor,
      wallColor: tierPalette.trimColor,
      renderStyle: resolvedRenderStyle,
      districtTag: options.preset,
      seed: options.seed ?? 101,
      courtyardWorld,
      blockStyle: 'haussmann',
      wealthTier: options.wealthTier
    });

    const out: MapObject[] = [mainBlock];

    // For especially large Haussmann blocks, add Parisian interior court pavilions ("pavillons de cour")
    if (courtyardWorld && courtyardWorld.length >= 6) {
      const courtBounds = getBounds(courtyardWorld);
      const courtMinDim = Math.min(
        courtBounds.maxX - courtBounds.minX,
        courtBounds.maxY - courtBounds.minY
      );
      const courtArea = Math.abs(computeSignedPolygonArea(courtyardWorld));

      if (courtArea >= 14000 && courtMinDim >= 120) {
        const pavilionZone = insetPolygon(courtyardWorld, 24);
        if (pavilionZone && Math.abs(computeSignedPolygonArea(pavilionZone)) >= 4800) {
          const subCourt =
            insetPolygon(pavilionZone, clampNumber(depth * 0.72, 16, 30)) ?? undefined;
          if (subCourt && subCourt.length >= 6) {
            const innerRoof =
              tierPalette.roofColors[
                (Math.floor(rng() * tierPalette.roofColors.length) + 1) %
                  tierPalette.roofColors.length
              ] ?? roofColor;
            out.push(
              createPolygonBuildingObject(pavilionZone, {
                layerId,
                roofColor: innerRoof,
                wallColor: tierPalette.trimColor,
                renderStyle: resolvedRenderStyle,
                districtTag: options.preset,
                seed: (options.seed ?? 101) + 7,
                courtyardWorld: subCourt,
                blockStyle: 'haussmann',
                wealthTier: options.wealthTier
              })
            );
          } else {
            const primary = findPrimaryStreetFacingEdge(doc, pavilionZone);
            const pavilions = populatePolygonInteriorBuildings(
              doc,
              pavilionZone,
              primary.angleDeg,
              [],
              options,
              rng,
              { alleyGap: 18, colGap: 12, skipChance: 0.22, leaveCentralPocket: true }
            );
            out.push(...pavilions);
          }
        }
      }
    }

    return out;
  }

  if (options.blockType === 'bank') {
    const courtyardWorld =
      area >= 6500 ? insetPolygon(outer, clampNumber(options.wingDepthDoc * 1.15, 22, 48)) ?? undefined : undefined;
    return [
      createPolygonBuildingObject(outer, {
        layerId,
        roofColor: matStyle.roofColor,
        wallColor: matStyle.wallColor,
        renderStyle: resolvedRenderStyle,
        districtTag: options.preset,
        seed: options.seed ?? 202,
        courtyardWorld,
        blockStyle: 'bank',
        wealthTier: 4,
        material: options.material
      })
    ];
  }

  if (options.blockType === 'field') {
    const out: MapObject[] = [
      createPolygonBuildingObject(outer, {
        layerId,
        roofColor: '#C5AA6B',
        wallColor: '#7C6C54',
        renderStyle: resolvedRenderStyle,
        districtTag: 'farmland',
        seed: options.seed ?? 303,
        blockStyle: 'field',
        wealthTier: 1
      })
    ];
    // Optional small wooden barn near a corner if field is large
    if (area >= 2600) {
      const primary = findPrimaryStreetFacingEdge(doc, outer);
      const n = outer.length / 2;
      const ax = outer[primary.edgeIndex * 2];
      const ay = outer[primary.edgeIndex * 2 + 1];
      const j = (primary.edgeIndex + 1) % n;
      const bx = outer[j * 2];
      const by = outer[j * 2 + 1];
      const len = Math.hypot(bx - ax, by - ay) || 1;
      const dx = (bx - ax) / len;
      const dy = (by - ay) / len;
      const nx = -dy;
      const ny = dx;
      const barnBox: OrientedBox = {
        x: ax + dx * 22 + nx * 16,
        y: ay + dy * 22 + ny * 16,
        width: 24,
        height: 16,
        rotationDeg: primary.angleDeg
      };
      if (isBoxInsidePolygon(barnBox, outer) && sampleLandMaskAtDoc(doc, barnBox.x, barnBox.y)) {
        out.push(
          createBuildingObject({
            layerId,
            shape: 'rect',
            x: barnBox.x,
            y: barnBox.y,
            width: barnBox.width,
            height: barnBox.height,
            rotationDeg: barnBox.rotationDeg,
            roofColor: '#8E6B47',
            wallColor: '#72563A',
            renderStyle: resolvedRenderStyle,
            wealthTier: 1,
            material: 'wood'
          })
        );
      }
    }
    return out;
  }

  // Sawmill / Workshop: yard polygon + main industrial hall aligned to primary edge
  const blockStyle = options.blockType === 'sawmill' ? 'sawmill' : 'workshop';
  const out: MapObject[] = [
    createPolygonBuildingObject(outer, {
      layerId,
      roofColor: matStyle.wallColor,
      wallColor: matStyle.trimColor,
      renderStyle: resolvedRenderStyle,
      districtTag: options.preset,
      seed: options.seed ?? 404,
      blockStyle,
      material: options.material
    })
  ];

  const primary = findPrimaryStreetFacingEdge(doc, outer);
  const c = computePolygonCentroid(outer);
  const hallW = clampNumber(primary.length * 0.5, 24, 58);
  const hallH = clampNumber(hallW * 0.56, 16, 34);
  const hallBox: OrientedBox = {
    x: c.x,
    y: c.y,
    width: hallW,
    height: hallH,
    rotationDeg: primary.angleDeg
  };
  if (isBoxInsidePolygon(hallBox, outer) && sampleLandMaskAtDoc(doc, c.x, c.y)) {
    out.push(
      createBuildingObject({
        layerId,
        shape: options.blockType === 'workshop' ? 'l-shape' : 'rect',
        x: hallBox.x,
        y: hallBox.y,
        width: hallBox.width,
        height: hallBox.height,
        rotationDeg: hallBox.rotationDeg,
        roofColor: matStyle.roofColor,
        wallColor: matStyle.wallColor,
        renderStyle: resolvedRenderStyle,
        districtTag: options.preset,
        seed: (options.seed ?? 404) + 1,
        blockStyle,
        material: options.material
      })
    );
  }

  return out;
}

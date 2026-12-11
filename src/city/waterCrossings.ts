import {
  closestPointOnWorldPoints,
  getPathWorldPoints,
  sampleLandMaskAtDoc
} from './geometry';
import { MapDocument } from '../model/document';
import { getRiverWorldSpinePoints } from '../render/riverRenderer';

export interface CachedWaterPath {
  id: string;
  kind: 'river' | 'canal';
  halfWidthDoc: number;
  points: number[];
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function collectNearbyWaterPaths(
  doc: MapDocument,
  bounds: { minX: number; minY: number; maxX: number; maxY: number },
  excludePathId?: string
): CachedWaterPath[] {
  const result: CachedWaterPath[] = [];
  for (const obj of doc.manifest.objects) {
    if (obj.type !== 'path') continue;
    if (obj.kind !== 'river' && obj.kind !== 'canal') continue;
    if (excludePathId && obj.id === excludePathId) continue;

    const pts = obj.kind === 'river' ? getRiverWorldSpinePoints(obj) : getPathWorldPoints(obj);
    const count = Math.floor(pts.length / 2);
    if (count < 2) continue;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < count; i += 1) {
      const px = pts[i * 2];
      const py = pts[i * 2 + 1];
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
    }

    const halfWidthDoc =
      obj.kind === 'canal'
        ? Math.max(4, obj.strokeWidthDoc * 0.56)
        : Math.max(4, obj.strokeWidthDoc * 0.52);

    if (
      maxX + halfWidthDoc < bounds.minX ||
      minX - halfWidthDoc > bounds.maxX ||
      maxY + halfWidthDoc < bounds.minY ||
      minY - halfWidthDoc > bounds.maxY
    ) {
      continue;
    }

    result.push({
      id: obj.id,
      kind: obj.kind,
      halfWidthDoc,
      points: pts,
      minX: minX - halfWidthDoc,
      minY: minY - halfWidthDoc,
      maxX: maxX + halfWidthDoc,
      maxY: maxY + halfWidthDoc
    });
  }
  return result;
}

export function isPointInUrbanWater(
  doc: MapDocument,
  wx: number,
  wy: number,
  waterPaths: ReadonlyArray<CachedWaterPath>,
  includeTerrainMask = true
): boolean {
  if (includeTerrainMask && !sampleLandMaskAtDoc(doc, wx, wy)) {
    return true;
  }
  for (const wp of waterPaths) {
    if (wx < wp.minX || wx > wp.maxX || wy < wp.minY || wy > wp.maxY) continue;
    const hit = closestPointOnWorldPoints(wx, wy, wp.points);
    if (hit && hit.dist <= wp.halfWidthDoc) {
      return true;
    }
  }
  return false;
}

function resamplePolylineWithOrigins(
  pts: readonly number[],
  stepDoc: number
): number[] {
  const count = Math.floor(pts.length / 2);
  if (count < 2) return [...pts];
  const out: number[] = [pts[0], pts[1]];
  for (let i = 0; i < count - 1; i += 1) {
    const ax = pts[i * 2];
    const ay = pts[i * 2 + 1];
    const bx = pts[(i + 1) * 2];
    const by = pts[(i + 1) * 2 + 1];
    const len = Math.hypot(bx - ax, by - ay);
    const steps = Math.max(1, Math.ceil(len / stepDoc));
    for (let s = 1; s <= steps; s += 1) {
      const t = s / steps;
      out.push(ax + (bx - ax) * t, ay + (by - ay) * t);
    }
  }
  return out;
}

function detectWaterCrossingsCore(
  doc: MapDocument,
  localPts: readonly number[],
  worldOrigin: { x: number; y: number; rotationDeg: number },
  roadWidthDoc: number,
  excludePathId?: string
): number[][] {
  const count = Math.floor(localPts.length / 2);
  if (count < 2) return [];

  const sampled = resamplePolylineWithOrigins(localPts, 4.5);
  const sCount = Math.floor(sampled.length / 2);
  if (sCount < 2) return [];

  const rad = (worldOrigin.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);

  const worldX = new Float64Array(sCount);
  const worldY = new Float64Array(sCount);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (let i = 0; i < sCount; i += 1) {
    const lx = sampled[i * 2];
    const ly = sampled[i * 2 + 1];
    const wx = worldOrigin.x + lx * cos - ly * sin;
    const wy = worldOrigin.y + lx * sin + ly * cos;
    worldX[i] = wx;
    worldY[i] = wy;
    if (wx < minX) minX = wx;
    if (wy < minY) minY = wy;
    if (wx > maxX) maxX = wx;
    if (wy > maxY) maxY = wy;
  }

  const pad = Math.max(24, roadWidthDoc * 2);
  const waterPaths = collectNearbyWaterPaths(
    doc,
    { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad },
    excludePathId
  );

  const inWater = new Uint8Array(sCount);
  let hasWater = false;
  for (let i = 0; i < sCount; i += 1) {
    if (isPointInUrbanWater(doc, worldX[i], worldY[i], waterPaths, true)) {
      inWater[i] = 1;
      hasWater = true;
    }
  }
  if (!hasWater) return [];

  // Merge tiny 1-sample dry islands inside wide crossings to prevent split bridges
  for (let i = 1; i < sCount - 1; i += 1) {
    if (inWater[i] === 0 && inWater[i - 1] === 1 && inWater[i + 1] === 1) {
      inWater[i] = 1;
    }
  }

  const spans: number[][] = [];
  const bankExtendDoc = Math.max(4.5, Math.min(8, roadWidthDoc * 0.55));
  let idx = 0;

  while (idx < sCount) {
    if (inWater[idx] === 0) {
      idx += 1;
      continue;
    }
    const start = idx;
    while (idx + 1 < sCount && inWater[idx + 1] === 1) {
      idx += 1;
    }
    const end = idx;

    let waterLen = 0;
    for (let k = start; k < end; k += 1) {
      waterLen += Math.hypot(
        sampled[(k + 1) * 2] - sampled[k * 2],
        sampled[(k + 1) * 2 + 1] - sampled[k * 2 + 1]
      );
    }

    if (waterLen >= 5.5) {
      let bStart = start;
      let backD = 0;
      while (bStart > 0 && backD < bankExtendDoc) {
        const nextK = bStart - 1;
        backD += Math.hypot(
          sampled[bStart * 2] - sampled[nextK * 2],
          sampled[bStart * 2 + 1] - sampled[nextK * 2 + 1]
        );
        bStart = nextK;
      }

      let bEnd = end;
      let fwdD = 0;
      while (bEnd < sCount - 1 && fwdD < bankExtendDoc) {
        const nextK = bEnd + 1;
        fwdD += Math.hypot(
          sampled[nextK * 2] - sampled[bEnd * 2],
          sampled[nextK * 2 + 1] - sampled[bEnd * 2 + 1]
        );
        bEnd = nextK;
      }

      if (bEnd > bStart) {
        spans.push(sampled.slice(bStart * 2, (bEnd + 1) * 2));
      }
    }

    idx += 1;
  }

  return spans;
}

/**
 * Detects water crossings (terrain water mask, canals, rivers) along a local-space path
 * and returns local-space polylines extended slightly onto both dry banks for bridge abutments.
 */
export function detectWaterCrossingsOnLocalPath(
  doc: MapDocument,
  localPts: readonly number[],
  worldOrigin: { x: number; y: number; rotationDeg: number },
  roadWidthDoc: number,
  excludePathId?: string
): number[][] {
  return detectWaterCrossingsCore(doc, localPts, worldOrigin, roadWidthDoc, excludePathId);
}

/**
 * Detects water crossings along a world-space road polyline (used by live smart road preview).
 */
export function detectWaterCrossingsWorld(
  doc: MapDocument,
  worldPts: readonly number[],
  roadWidthDoc: number
): number[][] {
  return detectWaterCrossingsCore(
    doc,
    worldPts,
    { x: 0, y: 0, rotationDeg: 0 },
    roadWidthDoc
  );
}

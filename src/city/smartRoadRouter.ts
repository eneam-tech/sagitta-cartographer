import { clampNumber } from '../model/coordinates';
import { MapDocument, PathKind } from '../model/document';
import {
  closestPointOnWorldPoints,
  distPointToSegment,
  getBuildingWorldPolygon,
  isPointInPolygon,
  segmentIntersection
} from './geometry';
import { cleanPolygonVertices, computeSignedPolygonArea } from './polygonBlockBuilder';
import { collectNearbyWaterPaths, detectWaterCrossingsWorld } from './waterCrossings';

export interface SmartRoadRouteOptions {
  strokeWidthDoc: number;
  kind: PathKind;
  hugEnabled: boolean;
  hugRadiusDoc?: number;
  curbMarginDoc?: number;
  isFreehand?: boolean;
}

export interface SmartRoadRouteResult {
  points: number[];
  huggedEdgeCount: number;
  bridgeSpans: number[][];
}

interface ExpandedObstacle {
  poly: number[];
  closedPoly: number[];
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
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
 * Expands a polygon outward by `offsetDoc` with miter clamping.
 */
export function expandPolygonOutward(
  rawPts: readonly number[],
  offsetDoc: number
): number[] {
  const poly = cleanPolygonVertices(rawPts, 2, 0.4);
  const n = Math.floor(poly.length / 2);
  if (n < 3 || offsetDoc <= 0.1) return poly;

  // cleanPolygonVertices guarantees signedArea > 0 in Y-down, so outward normal is (dy, -dx)
  const sign = computeSignedPolygonArea(poly) >= 0 ? 1 : -1;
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
    const ax = poly[i * 2];
    const ay = poly[i * 2 + 1];
    const bx = poly[j * 2];
    const by = poly[j * 2 + 1];
    const ex = bx - ax;
    const ey = by - ay;
    const len = Math.hypot(ex, ey) || 1;
    const dx = ex / len;
    const dy = ey / len;
    const nx = dy * sign;
    const ny = -dx * sign;
    lines.push({
      px: ax + nx * offsetDoc,
      py: ay + ny * offsetDoc,
      dx,
      dy,
      nx,
      ny
    });
  }

  const miterLimit = offsetDoc * 2.2;
  const out: number[] = [];
  for (let i = 0; i < n; i += 1) {
    const prev = lines[(i - 1 + n) % n];
    const curr = lines[i];
    const vx = poly[i * 2];
    const vy = poly[i * 2 + 1];

    const denom = prev.dx * curr.dy - prev.dy * curr.dx;
    let ix: number;
    let iy: number;
    if (Math.abs(denom) < 1e-4) {
      ix = vx + curr.nx * offsetDoc;
      iy = vy + curr.ny * offsetDoc;
    } else {
      const rx = curr.px - prev.px;
      const ry = curr.py - prev.py;
      const t = (rx * curr.dy - ry * curr.dx) / denom;
      ix = prev.px + t * prev.dx;
      iy = prev.py + t * prev.dy;
      if (!Number.isFinite(ix) || !Number.isFinite(iy) || Math.hypot(ix - vx, iy - vy) > miterLimit) {
        const avgNx = prev.nx + curr.nx;
        const avgNy = prev.ny + curr.ny;
        const avgLen = Math.hypot(avgNx, avgNy) || 1;
        ix = vx + (avgNx / avgLen) * Math.min(miterLimit, offsetDoc * 1.4);
        iy = vy + (avgNy / avgLen) * Math.min(miterLimit, offsetDoc * 1.4);
      }
    }
    out.push(Number(ix.toFixed(2)), Number(iy.toFixed(2)));
  }

  return out;
}

function pushPointOutsideObstacles(
  px: number,
  py: number,
  obstacles: ReadonlyArray<ExpandedObstacle>
): { x: number; y: number } {
  let x = px;
  let y = py;
  for (const obs of obstacles) {
    if (x < obs.minX || x > obs.maxX || y < obs.minY || y > obs.maxY) continue;
    if (!isPointInPolygon(x, y, obs.poly)) continue;
    const hit = closestPointOnWorldPoints(x, y, obs.closedPoly);
    if (hit) {
      const dx = hit.projX - x;
      const dy = hit.projY - y;
      const len = Math.hypot(dx, dy) || 1;
      x = hit.projX + (dx / len) * 0.6;
      y = hit.projY + (dy / len) * 0.6;
    }
  }
  return { x, y };
}

function findEdgePerimeterDetour(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  obs: ExpandedObstacle
): number[] | null {
  const n = Math.floor(obs.poly.length / 2);
  if (n < 3) return null;

  const hits: Array<{
    t: number;
    edgeIdx: number;
    u: number;
    x: number;
    y: number;
  }> = [];

  for (let i = 0; i < n; i += 1) {
    const j = (i + 1) % n;
    const cx = obs.poly[i * 2];
    const cy = obs.poly[i * 2 + 1];
    const dx = obs.poly[j * 2];
    const dy = obs.poly[j * 2 + 1];
    const inter = segmentIntersection(ax, ay, bx, by, cx, cy, dx, dy);
    if (inter) {
      hits.push({ t: inter.t, edgeIdx: i, u: inter.u, x: inter.x, y: inter.y });
    }
  }

  if (hits.length < 2) return null;
  hits.sort((p, q) => p.t - q.t);
  const entry = hits[0];
  const exit = hits[hits.length - 1];
  if (Math.hypot(exit.x - entry.x, exit.y - entry.y) < 2) return null;

  // Trace forward (CW) around polygon from entry to exit
  const fwd: number[] = [entry.x, entry.y];
  let idx = entry.edgeIdx;
  let guard = 0;
  while (idx !== exit.edgeIdx && guard < n + 1) {
    const nextIdx = (idx + 1) % n;
    fwd.push(obs.poly[nextIdx * 2], obs.poly[nextIdx * 2 + 1]);
    idx = nextIdx;
    guard += 1;
  }
  if (entry.edgeIdx === exit.edgeIdx && exit.u < entry.u) {
    for (let k = 1; k <= n; k += 1) {
      const vIdx = (entry.edgeIdx + k) % n;
      fwd.push(obs.poly[vIdx * 2], obs.poly[vIdx * 2 + 1]);
    }
  }
  fwd.push(exit.x, exit.y);

  // Trace backward (CCW) around polygon from entry to exit
  const bwd: number[] = [entry.x, entry.y];
  idx = entry.edgeIdx;
  guard = 0;
  while (idx !== exit.edgeIdx && guard < n + 1) {
    bwd.push(obs.poly[idx * 2], obs.poly[idx * 2 + 1]);
    idx = (idx - 1 + n) % n;
    guard += 1;
  }
  if (entry.edgeIdx === exit.edgeIdx && exit.u > entry.u) {
    for (let k = 0; k < n; k += 1) {
      const vIdx = (entry.edgeIdx - k + n) % n;
      bwd.push(obs.poly[vIdx * 2], obs.poly[vIdx * 2 + 1]);
    }
  }
  bwd.push(exit.x, exit.y);

  const polyLength = (pts: readonly number[]) => {
    let total = 0;
    const c = Math.floor(pts.length / 2);
    for (let i = 0; i < c - 1; i += 1) {
      total += Math.hypot(pts[(i + 1) * 2] - pts[i * 2], pts[(i + 1) * 2 + 1] - pts[i * 2 + 1]);
    }
    return total;
  };

  return polyLength(fwd) <= polyLength(bwd) ? fwd : bwd;
}

function resampleForHugging(pts: readonly number[], stepDoc = 9.5): number[] {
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

function cleanupRoadPolyline(pts: readonly number[], minSegLen = 3.5, collinearTol = 0.85): number[] {
  const count = Math.floor(pts.length / 2);
  if (count < 2) return [...pts];

  const deduped: number[] = [pts[0], pts[1]];
  for (let i = 1; i < count - 1; i += 1) {
    const px = pts[i * 2];
    const py = pts[i * 2 + 1];
    const lx = deduped[deduped.length - 2];
    const ly = deduped[deduped.length - 1];
    if (Math.hypot(px - lx, py - ly) >= minSegLen) {
      deduped.push(px, py);
    }
  }
  deduped.push(pts[(count - 1) * 2], pts[(count - 1) * 2 + 1]);

  const dCount = Math.floor(deduped.length / 2);
  if (dCount <= 2) return deduped;

  const out: number[] = [deduped[0], deduped[1]];
  for (let i = 1; i < dCount - 1; i += 1) {
    const ax = out[out.length - 2];
    const ay = out[out.length - 1];
    const bx = deduped[i * 2];
    const by = deduped[i * 2 + 1];
    const cx = deduped[(i + 1) * 2];
    const cy = deduped[(i + 1) * 2 + 1];
    const hit = distPointToSegment(bx, by, ax, ay, cx, cy);
    if (hit.dist >= collinearTol) {
      out.push(Number(bx.toFixed(2)), Number(by.toFixed(2)));
    }
  }
  out.push(
    Number(deduped[(dCount - 1) * 2].toFixed(2)),
    Number(deduped[(dCount - 1) * 2 + 1].toFixed(2))
  );
  return out;
}

function angleDiffDeg180(aDeg: number, bDeg: number): number {
  let d = Math.abs((aDeg - bDeg) % 180);
  if (d > 90) d = 180 - d;
  return d;
}

/**
 * Manor Lords-style smart road router:
 * 1. Deflects road segments smoothly around building/block footprints.
 * 2. Magnetically aligns nearby segments flush along adjacent building facades,
 *    lot fences, and river/canal embankments.
 * 3. Detects water crossings so bridges can be rendered automatically.
 */
export function routeManorLordsRoad(
  doc: MapDocument,
  controlPoints: readonly number[],
  options: SmartRoadRouteOptions
): SmartRoadRouteResult {
  const count = Math.floor(controlPoints.length / 2);
  if (count < 2) {
    return { points: [...controlPoints], huggedEdgeCount: 0, bridgeSpans: [] };
  }

  const isWaterPath = options.kind === 'canal' || options.kind === 'river';
  if (!options.hugEnabled || isWaterPath) {
    const cleaned = cleanupRoadPolyline(controlPoints);
    const bridgeSpans = isWaterPath
      ? []
      : detectWaterCrossingsWorld(doc, cleaned, options.strokeWidthDoc);
    return { points: cleaned, huggedEdgeCount: 0, bridgeSpans };
  }

  const hugRadius =
    options.hugRadiusDoc ?? clampNumber(34 + options.strokeWidthDoc * 1.1, 36, 62);
  const clearance = options.strokeWidthDoc * 0.54 + (options.curbMarginDoc ?? 2.8);
  const b = getBounds(controlPoints);
  const searchPad = hugRadius + 80;
  const searchMinX = b.minX - searchPad;
  const searchMinY = b.minY - searchPad;
  const searchMaxX = b.maxX + searchPad;
  const searchMaxY = b.maxY + searchPad;

  const obstacles: ExpandedObstacle[] = [];
  for (const obj of doc.manifest.objects) {
    if (obj.type !== 'building') continue;
    const rawPoly = getBuildingWorldPolygon(obj);
    const rb = getBounds(rawPoly);
    if (
      rb.maxX + clearance + hugRadius < searchMinX ||
      rb.minX - clearance - hugRadius > searchMaxX ||
      rb.maxY + clearance + hugRadius < searchMinY ||
      rb.minY - clearance - hugRadius > searchMaxY
    ) {
      continue;
    }
    const expanded = expandPolygonOutward(rawPoly, clearance);
    if (expanded.length < 6) continue;
    const eb = getBounds(expanded);
    obstacles.push({
      poly: expanded,
      closedPoly: [...expanded, expanded[0], expanded[1]],
      minX: eb.minX,
      minY: eb.minY,
      maxX: eb.maxX,
      maxY: eb.maxY
    });
  }

  const waterPaths = collectNearbyWaterPaths(doc, {
    minX: searchMinX,
    minY: searchMinY,
    maxX: searchMaxX,
    maxY: searchMaxY
  });

  // Phase A: Push all control points out of obstacles & deflect crossing segments around obstacles
  let routed: number[] = [...controlPoints];
  const rcCount = Math.floor(routed.length / 2);
  for (let i = 0; i < rcCount; i += 1) {
    const safe = pushPointOutsideObstacles(routed[i * 2], routed[i * 2 + 1], obstacles);
    routed[i * 2] = safe.x;
    routed[i * 2 + 1] = safe.y;
  }

  let huggedEdgeCount = 0;

  if (obstacles.length > 0) {
    for (let iter = 0; iter < 4; iter += 1) {
      let didDeflect = false;
      const nextPts: number[] = [routed[0], routed[1]];
      const rCount = Math.floor(routed.length / 2);

      for (let i = 0; i < rCount - 1; i += 1) {
        const ax = routed[i * 2];
        const ay = routed[i * 2 + 1];
        const bx = routed[(i + 1) * 2];
        const by = routed[(i + 1) * 2 + 1];
        const segMinX = Math.min(ax, bx);
        const segMaxX = Math.max(ax, bx);
        const segMinY = Math.min(ay, by);
        const segMaxY = Math.max(ay, by);

        let bestObs: ExpandedObstacle | null = null;
        let bestEntryT = Infinity;

        for (const obs of obstacles) {
          if (
            obs.maxX < segMinX ||
            obs.minX > segMaxX ||
            obs.maxY < segMinY ||
            obs.minY > segMaxY
          ) {
            continue;
          }
          const n = Math.floor(obs.poly.length / 2);
          for (let e = 0; e < n; e += 1) {
            const eNext = (e + 1) % n;
            const inter = segmentIntersection(
              ax,
              ay,
              bx,
              by,
              obs.poly[e * 2],
              obs.poly[e * 2 + 1],
              obs.poly[eNext * 2],
              obs.poly[eNext * 2 + 1]
            );
            if (inter && inter.t > 0.01 && inter.t < 0.99 && inter.t < bestEntryT) {
              bestEntryT = inter.t;
              bestObs = obs;
            }
          }
        }

        if (bestObs) {
          const detour = findEdgePerimeterDetour(ax, ay, bx, by, bestObs);
          if (detour && detour.length >= 4) {
            for (let k = 0; k < detour.length; k += 2) {
              nextPts.push(detour[k], detour[k + 1]);
            }
            nextPts.push(bx, by);
            didDeflect = true;
            huggedEdgeCount += 1;
            continue;
          }
        }

        nextPts.push(bx, by);
      }

      routed = nextPts;
      if (!didDeflect) break;
    }
  }

  // Phase B: Magnetic edge hugging along nearby building facades & waterfront embankments
  const sampled = resampleForHugging(routed, options.isFreehand ? 11 : 9.5);
  const sCount = Math.floor(sampled.length / 2);
  const hugged: number[] = [sampled[0], sampled[1]];

  for (let i = 1; i < sCount - 1; i += 1) {
    const px = sampled[i * 2];
    const py = sampled[i * 2 + 1];
    const prevX = sampled[(i - 1) * 2];
    const prevY = sampled[(i - 1) * 2 + 1];
    const nextX = sampled[(i + 1) * 2];
    const nextY = sampled[(i + 1) * 2 + 1];
    const tangentDeg = (Math.atan2(nextY - prevY, nextX - prevX) * 180) / Math.PI;

    let bestDist = hugRadius;
    let targetX = px;
    let targetY = py;
    let foundEdge = false;

    for (const obs of obstacles) {
      if (
        px < obs.minX - hugRadius ||
        px > obs.maxX + hugRadius ||
        py < obs.minY - hugRadius ||
        py > obs.maxY + hugRadius
      ) {
        continue;
      }
      const hit = closestPointOnWorldPoints(px, py, obs.closedPoly);
      if (!hit || hit.dist >= bestDist) continue;
      if (angleDiffDeg180(tangentDeg, hit.angleDeg) <= 40) {
        // Check that target point doesn't invade another obstacle
        const insideOther = obstacles.some(
          (other) => other !== obs && isPointInPolygon(hit.projX, hit.projY, other.poly)
        );
        if (!insideOther) {
          bestDist = hit.dist;
          targetX = hit.projX;
          targetY = hit.projY;
          foundEdge = true;
        }
      }
    }

    if (!foundEdge && waterPaths.length > 0) {
      for (const wp of waterPaths) {
        if (
          px < wp.minX - hugRadius ||
          px > wp.maxX + hugRadius ||
          py < wp.minY - hugRadius ||
          py > wp.maxY + hugRadius
        ) {
          continue;
        }
        const hit = closestPointOnWorldPoints(px, py, wp.points);
        if (!hit || hit.dist <= wp.halfWidthDoc + 2) continue;
        const quayOffset = wp.halfWidthDoc + clearance + 3.5;
        const distToQuay = Math.abs(hit.dist - quayOffset);
        if (distToQuay < bestDist && angleDiffDeg180(tangentDeg, hit.angleDeg) <= 28) {
          const nx = (px - hit.projX) / (hit.dist || 1);
          const ny = (py - hit.projY) / (hit.dist || 1);
          bestDist = distToQuay;
          targetX = hit.projX + nx * quayOffset;
          targetY = hit.projY + ny * quayOffset;
          foundEdge = true;
        }
      }
    }

    if (foundEdge) {
      const ratio = bestDist / hugRadius;
      const blend =
        ratio <= 0.72
          ? 1
          : 1 - clampNumber((ratio - 0.72) / 0.28, 0, 1);
      const smoothBlend = blend * blend * (3 - 2 * blend);
      hugged.push(
        px + (targetX - px) * smoothBlend,
        py + (targetY - py) * smoothBlend
      );
      huggedEdgeCount += 1;
    } else {
      hugged.push(px, py);
    }
  }
  hugged.push(sampled[(sCount - 1) * 2], sampled[(sCount - 1) * 2 + 1]);

  // Phase C: Final obstacle clearance & cleanup
  const finalRaw: number[] = [];
  const hCount = Math.floor(hugged.length / 2);
  for (let i = 0; i < hCount; i += 1) {
    const safe = pushPointOutsideObstacles(hugged[i * 2], hugged[i * 2 + 1], obstacles);
    finalRaw.push(safe.x, safe.y);
  }

  const finalPoints = cleanupRoadPolyline(finalRaw, 3.5, 0.85);
  const bridgeSpans = detectWaterCrossingsWorld(
    doc,
    finalPoints,
    options.strokeWidthDoc
  );

  return {
    points: finalPoints,
    huggedEdgeCount,
    bridgeSpans
  };
}

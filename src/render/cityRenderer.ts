import {
  getCityThemePalette,
  getWealthTierPalette,
  sampleLandMaskAtDoc
} from '../city/geometry';
import {
  collectNearbyWaterPaths,
  detectWaterCrossingsOnLocalPath,
  isPointInUrbanWater
} from '../city/waterCrossings';
import { clampNumber } from '../model/coordinates';
import {
  BuildingObject,
  BuildingRenderStyle,
  MapDocument,
  PathObject,
  PlazaObject
} from '../model/document';
import { MapTheme } from '../theme/theme';
import { RiverWorldOrigin } from './riverRenderer';
import { drawArchitecturalWallToContext } from './wallRenderer';

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.startsWith('#') ? hex.slice(1) : hex;
  const full =
    clean.length === 3
      ? `${clean[0]}${clean[0]}${clean[1]}${clean[1]}${clean[2]}${clean[2]}`
      : clean.slice(0, 6);
  const n = Number.parseInt(full, 16);
  if (!Number.isFinite(n)) return [140, 75, 62];
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

function adjustHexBrightness(hex: string, factor: number): string {
  const [r, g, b] = parseHexRgb(hex);
  const nr = clampNumber(Math.round(r * factor), 0, 255);
  const ng = clampNumber(Math.round(g * factor), 0, 255);
  const nb = clampNumber(Math.round(b * factor), 0, 255);
  return `rgb(${nr}, ${ng}, ${nb})`;
}

function traceLShapePath(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const hw = w * 0.5;
  const hh = h * 0.5;
  const cutX = w * 0.08;
  const cutY = h * 0.06;
  ctx.beginPath();
  ctx.moveTo(-hw, -hh);
  ctx.lineTo(hw, -hh);
  ctx.lineTo(hw, cutY);
  ctx.lineTo(cutX, cutY);
  ctx.lineTo(cutX, hh);
  ctx.lineTo(-hw, hh);
  ctx.closePath();
}

function traceCathedralPath(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const hw = w * 0.5;
  const hh = h * 0.5;
  const naveHalfH = h * 0.23;
  const transeptHalfW = w * 0.16;
  const crossX = w * 0.12;
  ctx.beginPath();
  ctx.moveTo(-hw, -naveHalfH);
  ctx.lineTo(crossX - transeptHalfW, -naveHalfH);
  ctx.lineTo(crossX - transeptHalfW, -hh);
  ctx.lineTo(crossX + transeptHalfW, -hh);
  ctx.lineTo(crossX + transeptHalfW, -naveHalfH);
  ctx.lineTo(hw, -naveHalfH);
  ctx.lineTo(hw, naveHalfH);
  ctx.lineTo(crossX + transeptHalfW, naveHalfH);
  ctx.lineTo(crossX + transeptHalfW, hh);
  ctx.lineTo(crossX - transeptHalfW, hh);
  ctx.lineTo(crossX - transeptHalfW, naveHalfH);
  ctx.lineTo(-hw, naveHalfH);
  ctx.closePath();
}

function tracePlazaShapePath(
  ctx: CanvasRenderingContext2D,
  shape: PlazaObject['shape'],
  w: number,
  h: number,
  polygon?: readonly number[],
  scaleX = 1,
  scaleY = 1
): void {
  const hw = w * 0.5;
  const hh = h * 0.5;
  ctx.beginPath();
  if (shape === 'polygon' && polygon && polygon.length >= 6) {
    const count = Math.floor(polygon.length / 2);
    ctx.moveTo(polygon[0] * scaleX, polygon[1] * scaleY);
    for (let i = 1; i < count; i += 1) {
      ctx.lineTo(polygon[i * 2] * scaleX, polygon[i * 2 + 1] * scaleY);
    }
    ctx.closePath();
    return;
  }
  if (shape === 'circle') {
    if (typeof ctx.ellipse === 'function') {
      ctx.ellipse(0, 0, hw, hh, 0, 0, Math.PI * 2);
    } else {
      ctx.arc(0, 0, Math.min(hw, hh), 0, Math.PI * 2);
    }
    ctx.closePath();
    return;
  }
  if (shape === 'octagon') {
    const cx = hw * 0.42;
    const cy = hh * 0.42;
    ctx.moveTo(-hw + cx, -hh);
    ctx.lineTo(hw - cx, -hh);
    ctx.lineTo(hw, -hh + cy);
    ctx.lineTo(hw, hh - cy);
    ctx.lineTo(hw - cx, hh);
    ctx.lineTo(-hw + cx, hh);
    ctx.lineTo(-hw, hh - cy);
    ctx.lineTo(-hw, -hh + cy);
    ctx.closePath();
    return;
  }
  ctx.rect(-hw, -hh, w, h);
  ctx.closePath();
}

function drawInkHatchingOverlay(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  strokeColor: string,
  lineWidthPx: number
): void {
  const span = w + h;
  const step = clampNumber(Math.min(w, h) * 0.22, 3.5, 7);
  ctx.save();
  ctx.beginPath();
  for (let d = -span; d <= span; d += step) {
    ctx.moveTo(d, -h);
    ctx.lineTo(d - h, h);
  }
  ctx.strokeStyle = strokeColor;
  ctx.globalAlpha *= 0.26;
  ctx.lineWidth = Math.max(0.6, lineWidthPx * 0.55);
  ctx.stroke();
  ctx.restore();
}

function tracePolygonCoords(
  ctx: CanvasRenderingContext2D,
  pts: readonly number[],
  scaleX: number,
  scaleY: number,
  beginNewPath = true
): void {
  const count = Math.floor(pts.length / 2);
  if (count < 3) return;
  if (beginNewPath) ctx.beginPath();
  ctx.moveTo(pts[0] * scaleX, pts[1] * scaleY);
  for (let i = 1; i < count; i += 1) {
    ctx.lineTo(pts[i * 2] * scaleX, pts[i * 2 + 1] * scaleY);
  }
  ctx.closePath();
}

function traceShapeForBuilding(
  ctx: CanvasRenderingContext2D,
  building: BuildingObject,
  w: number,
  h: number,
  scaleX = 1,
  scaleY = 1
): void {
  const hw = w * 0.5;
  const hh = h * 0.5;
  if (building.shape === 'polygon' && building.polygon && building.polygon.length >= 6) {
    tracePolygonCoords(ctx, building.polygon, scaleX, scaleY, true);
  } else if (building.shape === 'tower') {
    const r = Math.min(hw, hh);
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.closePath();
  } else if (building.shape === 'l-shape') {
    traceLShapePath(ctx, w, h);
  } else if (building.shape === 'cathedral') {
    traceCathedralPath(ctx, w, h);
  } else {
    ctx.beginPath();
    ctx.rect(-hw, -hh, w, h);
    ctx.closePath();
  }
}

function computeFacetShadeColor(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  rad: number,
  roofColor: string,
  litRoof: string,
  shadeRoof: string
): string {
  const ex = bx - ax;
  const ey = by - ay;
  const len = Math.hypot(ex, ey) || 1;
  // In CW Y-down, outward normal is (ey / len, -ex / len)
  const lnx = ey / len;
  const lny = -ex / len;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const wnx = lnx * cos - lny * sin;
  const wny = lnx * sin + lny * cos;
  // NW sunlight vector (-0.707, -0.707)
  const dot = wnx * -0.7071 + wny * -0.7071;
  if (dot > 0.18) return litRoof;
  if (dot < -0.18) return shadeRoof;
  return roofColor;
}

function drawPolygonLandPlotToContext(
  ctx: CanvasRenderingContext2D,
  building: BuildingObject,
  theme: MapTheme,
  scaleX: number,
  scaleY: number,
  outlineW: number,
  style: BuildingRenderStyle
): void {
  const poly = building.polygon!;
  const count = Math.floor(poly.length / 2);
  const palette = getCityThemePalette(theme);
  const inkStroke = theme.colors.ink;
  const blockStyle = building.blockStyle ?? 'burgage-lot';
  const tier = building.wealthTier ?? 2;

  // Find longest edge angle for field furrows / timber stacks
  let longestAngle = 0;
  let longestLen = 0;
  let maxExtent = 0;
  for (let i = 0; i < count; i += 1) {
    const j = (i + 1) % count;
    const ax = poly[i * 2] * scaleX;
    const ay = poly[i * 2 + 1] * scaleY;
    const bx = poly[j * 2] * scaleX;
    const by = poly[j * 2 + 1] * scaleY;
    const l = Math.hypot(bx - ax, by - ay);
    if (l > longestLen) {
      longestLen = l;
      longestAngle = Math.atan2(by - ay, bx - ax);
    }
    maxExtent = Math.max(maxExtent, Math.hypot(ax, ay));
  }

  tracePolygonCoords(ctx, poly, scaleX, scaleY, true);
  if (blockStyle === 'field') {
    ctx.fillStyle = style === 'ink-plan' ? theme.colors.land : '#D5BF84';
  } else if (blockStyle === 'sawmill' || blockStyle === 'workshop') {
    ctx.fillStyle = style === 'ink-plan' ? theme.colors.land : '#CBB99B';
  } else {
    const tierPal = getWealthTierPalette(theme, tier);
    ctx.fillStyle = style === 'ink-plan' ? theme.colors.land : tierPal.yardColor;
  }
  ctx.fill();

  if (typeof ctx.clip === 'function') {
    ctx.save();
    tracePolygonCoords(ctx, poly, scaleX, scaleY, true);
    ctx.clip();

    ctx.save();
    ctx.rotate(longestAngle);
    const span = maxExtent * 1.45;
    if (blockStyle === 'field') {
      const furrowStep = clampNumber(8.0 * ((scaleX + scaleY) * 0.5), 4.5, 11);
      ctx.beginPath();
      for (let y = -span; y <= span; y += furrowStep) {
        ctx.moveTo(-span, y);
        ctx.lineTo(span, y);
      }
      ctx.strokeStyle = style === 'ink-plan' ? inkStroke : '#8B6D34';
      ctx.globalAlpha *= style === 'ink-plan' ? 0.28 : 0.58;
      ctx.lineWidth = Math.max(1.1, outlineW * 1.05);
      ctx.stroke();
    } else if (blockStyle === 'burgage-lot') {
      if (tier <= 2) {
        // Kitchen garden rows
        const rowStep = clampNumber(5.2 * ((scaleX + scaleY) * 0.5), 3, 7);
        ctx.beginPath();
        for (let y = -span; y <= span; y += rowStep) {
          ctx.moveTo(-span, y);
          ctx.lineTo(span, y);
        }
        ctx.strokeStyle = style === 'ink-plan' ? inkStroke : '#758A58';
        ctx.globalAlpha *= style === 'ink-plan' ? 0.16 : 0.38;
        ctx.lineWidth = Math.max(0.7, outlineW * 0.75);
        ctx.stroke();
      } else {
        // Formal townhouse courtyard parterre lines
        ctx.strokeStyle = style === 'ink-plan' ? inkStroke : palette.parkGreen;
        ctx.globalAlpha *= style === 'ink-plan' ? 0.18 : 0.45;
        ctx.lineWidth = Math.max(1.2, outlineW * 1.1);
        ctx.beginPath();
        ctx.arc(0, 0, Math.max(4, maxExtent * 0.24), 0, Math.PI * 2);
        ctx.stroke();
      }
    } else if (blockStyle === 'sawmill') {
      // Timber log stacks inside yard
      const logColor = style === 'ink-plan' ? inkStroke : '#7B5434';
      const step = clampNumber(14 * ((scaleX + scaleY) * 0.5), 8, 20);
      ctx.fillStyle = logColor;
      ctx.globalAlpha *= style === 'ink-plan' ? 0.25 : 0.72;
      for (let x = -span * 0.5; x <= span * 0.5; x += step * 1.6) {
        for (let y = -span * 0.4; y <= span * 0.4; y += step) {
          ctx.fillRect(x, y, step * 0.9, step * 0.34);
        }
      }
    } else if (blockStyle === 'workshop') {
      // Flagstone work-yard grid
      const gridStep = clampNumber(9 * ((scaleX + scaleY) * 0.5), 5, 13);
      ctx.beginPath();
      for (let g = -span; g <= span; g += gridStep) {
        ctx.moveTo(-span, g);
        ctx.lineTo(span, g);
        ctx.moveTo(g, -span);
        ctx.lineTo(g, span);
      }
      ctx.strokeStyle = inkStroke;
      ctx.globalAlpha *= 0.15;
      ctx.lineWidth = Math.max(0.5, outlineW * 0.5);
      ctx.stroke();
    }
    ctx.restore();
    ctx.restore();
  }

  // Fence / low dry-stone wall border
  tracePolygonCoords(ctx, poly, scaleX, scaleY, true);
  ctx.strokeStyle =
    blockStyle === 'field'
      ? style === 'ink-plan'
        ? inkStroke
        : '#6F5B40'
      : tier >= 3
        ? palette.wallStone
        : '#6D5840';
  ctx.lineWidth = Math.max(0.9, outlineW * (tier >= 3 ? 1.15 : 0.95));
  if (blockStyle === 'field' || tier === 1) {
    ctx.save();
    if (typeof ctx.setLineDash === 'function') {
      ctx.setLineDash([Math.max(2.5, outlineW * 2.4), Math.max(1.8, outlineW * 1.3)]);
    }
    ctx.stroke();
    ctx.restore();
  } else {
    ctx.stroke();
  }
}

function drawPolygonBuildingToContext(
  ctx: CanvasRenderingContext2D,
  building: BuildingObject,
  theme: MapTheme,
  scaleX: number,
  scaleY: number,
  outlineW: number,
  style: BuildingRenderStyle,
  shLx: number,
  shLy: number
): void {
  const outer = building.polygon!;
  const courtyard = building.courtyardPolygon;
  const oCount = Math.floor(outer.length / 2);
  if (oCount < 3) return;

  const palette = getCityThemePalette(theme);
  const inkStroke = theme.colors.ink;
  const rad = (building.rotationDeg * Math.PI) / 180;

  if (style === 'ink-plan') {
    ctx.save();
    ctx.translate(shLx * 0.35, shLy * 0.35);
    tracePolygonCoords(ctx, outer, scaleX, scaleY, true);
    if (courtyard && courtyard.length >= 6) {
      tracePolygonCoords(ctx, courtyard, scaleX, scaleY, false);
      ctx.fillStyle = palette.roofShadow;
      ctx.fill('evenodd');
    } else {
      ctx.fillStyle = palette.roofShadow;
      ctx.fill();
    }
    ctx.restore();

    tracePolygonCoords(ctx, outer, scaleX, scaleY, true);
    if (courtyard && courtyard.length >= 6) {
      tracePolygonCoords(ctx, courtyard, scaleX, scaleY, false);
      ctx.fillStyle = building.roofColor;
      ctx.fill('evenodd');
    } else {
      ctx.fillStyle = building.roofColor;
      ctx.fill();
    }

    if (typeof ctx.clip === 'function') {
      ctx.save();
      tracePolygonCoords(ctx, outer, scaleX, scaleY, true);
      if (courtyard && courtyard.length >= 6) {
        tracePolygonCoords(ctx, courtyard, scaleX, scaleY, false);
        ctx.clip('evenodd');
      } else {
        ctx.clip();
      }
      drawInkHatchingOverlay(
        ctx,
        building.width * scaleX,
        building.height * scaleY,
        theme.colors.labelHalo,
        outlineW
      );
      ctx.restore();
    }

    tracePolygonCoords(ctx, outer, scaleX, scaleY, true);
    ctx.strokeStyle = inkStroke;
    ctx.lineWidth = outlineW;
    ctx.stroke();

    if (courtyard && courtyard.length >= 6) {
      tracePolygonCoords(ctx, courtyard, scaleX, scaleY, true);
      ctx.strokeStyle = inkStroke;
      ctx.lineWidth = outlineW * 0.85;
      ctx.stroke();
    }
    return;
  }

  // 'roof-25d' mode
  ctx.save();
  ctx.translate(shLx, shLy);
  tracePolygonCoords(ctx, outer, scaleX, scaleY, true);
  if (courtyard && courtyard.length >= 6) {
    tracePolygonCoords(ctx, courtyard, scaleX, scaleY, false);
    ctx.fillStyle = palette.roofShadow;
    ctx.fill('evenodd');
  } else {
    ctx.fillStyle = palette.roofShadow;
    ctx.fill();
  }
  ctx.restore();

  const litRoof = adjustHexBrightness(building.roofColor, 1.14);
  const shadeRoof = adjustHexBrightness(building.roofColor, 0.77);
  const ridgeColor = adjustHexBrightness(building.roofColor, 1.26);

  if (courtyard && courtyard.length >= 6) {
    const cCount = Math.floor(courtyard.length / 2);
    // 1. Courtyard floor + subtle paving/garden + NW interior cast shadow
    tracePolygonCoords(ctx, courtyard, scaleX, scaleY, true);
    ctx.fillStyle = palette.plazaFill;
    ctx.fill();

    if (typeof ctx.clip === 'function') {
      ctx.save();
      tracePolygonCoords(ctx, courtyard, scaleX, scaleY, true);
      ctx.clip();

      let cMinX = Infinity;
      let cMinY = Infinity;
      let cMaxX = -Infinity;
      let cMaxY = -Infinity;
      let courtCx = 0;
      let courtCy = 0;
      for (let i = 0; i < cCount; i += 1) {
        const vx = courtyard[i * 2] * scaleX;
        const vy = courtyard[i * 2 + 1] * scaleY;
        if (vx < cMinX) cMinX = vx;
        if (vy < cMinY) cMinY = vy;
        if (vx > cMaxX) cMaxX = vx;
        if (vy > cMaxY) cMaxY = vy;
        courtCx += vx;
        courtCy += vy;
      }
      courtCx /= cCount;
      courtCy /= cCount;
      const courtMinDim = Math.min(cMaxX - cMinX, cMaxY - cMinY);

      if (courtMinDim >= 36) {
        tracePolygonCoords(ctx, courtyard, scaleX, scaleY, true);
        ctx.strokeStyle = 'rgba(75, 62, 48, 0.14)';
        ctx.lineWidth = Math.max(2, courtMinDim * 0.08);
        ctx.stroke();

        if ((building.wealthTier ?? 2) >= 3 && courtMinDim >= 56) {
          const gr = clampNumber(courtMinDim * 0.14, 5, 16);
          ctx.beginPath();
          ctx.arc(courtCx, courtCy, gr, 0, Math.PI * 2);
          ctx.fillStyle = palette.parkGreen;
          ctx.globalAlpha *= 0.45;
          ctx.fill();
          ctx.strokeStyle = palette.wallStone;
          ctx.lineWidth = Math.max(0.8, outlineW * 0.7);
          ctx.stroke();
          ctx.globalAlpha /= 0.45;
        }
      }

      ctx.translate(shLx * 0.75, shLy * 0.75);
      tracePolygonCoords(ctx, outer, scaleX, scaleY, true);
      tracePolygonCoords(ctx, courtyard, scaleX, scaleY, false);
      ctx.fillStyle = palette.roofShadow;
      ctx.fill('evenodd');
      ctx.restore();
    }

    // 2. Match each outer vertex to nearest courtyard vertex to form pitched wings
    const nearestCourt: Array<{ x: number; y: number }> = [];
    const ridgePts: Array<{ x: number; y: number }> = [];
    for (let i = 0; i < oCount; i += 1) {
      const ox = outer[i * 2] * scaleX;
      const oy = outer[i * 2 + 1] * scaleY;
      let bestCx = courtyard[0] * scaleX;
      let bestCy = courtyard[1] * scaleY;
      let bestD = Infinity;
      if (oCount === cCount) {
        bestCx = courtyard[i * 2] * scaleX;
        bestCy = courtyard[i * 2 + 1] * scaleY;
      } else {
        for (let k = 0; k < cCount; k += 1) {
          const cx = courtyard[k * 2] * scaleX;
          const cy = courtyard[k * 2 + 1] * scaleY;
          const d = Math.hypot(cx - ox, cy - oy);
          if (d < bestD) {
            bestD = d;
            bestCx = cx;
            bestCy = cy;
          }
        }
      }
      nearestCourt.push({ x: bestCx, y: bestCy });
      ridgePts.push({ x: (ox + bestCx) * 0.5, y: (oy + bestCy) * 0.5 });
    }

    // 3. Draw outer and inner pitched roof slopes per wing
    for (let i = 0; i < oCount; i += 1) {
      const j = (i + 1) % oCount;
      const o0x = outer[i * 2] * scaleX;
      const o0y = outer[i * 2 + 1] * scaleY;
      const o1x = outer[j * 2] * scaleX;
      const o1y = outer[j * 2 + 1] * scaleY;
      const r0 = ridgePts[i];
      const r1 = ridgePts[j];
      const c0 = nearestCourt[i];
      const c1 = nearestCourt[j];

      const outerShade = computeFacetShadeColor(
        o0x,
        o0y,
        o1x,
        o1y,
        rad,
        building.roofColor,
        litRoof,
        shadeRoof
      );
      ctx.beginPath();
      ctx.moveTo(o0x, o0y);
      ctx.lineTo(o1x, o1y);
      ctx.lineTo(r1.x, r1.y);
      ctx.lineTo(r0.x, r0.y);
      ctx.closePath();
      ctx.fillStyle = outerShade;
      ctx.fill();

      const innerShade = computeFacetShadeColor(
        r1.x,
        r1.y,
        r0.x,
        r0.y,
        rad,
        building.roofColor,
        litRoof,
        shadeRoof
      );
      ctx.beginPath();
      ctx.moveTo(r0.x, r0.y);
      ctx.lineTo(r1.x, r1.y);
      ctx.lineTo(c1.x, c1.y);
      ctx.lineTo(c0.x, c0.y);
      ctx.closePath();
      ctx.fillStyle = innerShade;
      ctx.fill();

      // Subtle Haussmann party-wall divisions along long wings
      const edgeLen = Math.hypot(o1x - o0x, o1y - o0y);
      const wingPitch = clampNumber(36 * ((scaleX + scaleY) * 0.5), 18, 46);
      if (edgeLen > wingPitch * 1.4) {
        const divs = Math.floor(edgeLen / wingPitch);
        ctx.beginPath();
        for (let d = 1; d < divs; d += 1) {
          const t = d / divs;
          ctx.moveTo(o0x + (o1x - o0x) * t, o0y + (o1y - o0y) * t);
          ctx.lineTo(c0.x + (c1.x - c0.x) * t, c0.y + (c1.y - c0.y) * t);
        }
        ctx.strokeStyle = 'rgba(20, 15, 12, 0.18)';
        ctx.lineWidth = Math.max(0.5, outlineW * 0.5);
        ctx.stroke();
      }
    }

    // 4. Ridge line around the perimeter block
    ctx.beginPath();
    ctx.moveTo(ridgePts[0].x, ridgePts[0].y);
    for (let i = 1; i < ridgePts.length; i += 1) {
      ctx.lineTo(ridgePts[i].x, ridgePts[i].y);
    }
    ctx.closePath();
    ctx.strokeStyle = ridgeColor;
    ctx.lineWidth = Math.max(0.7, outlineW * 0.78);
    ctx.stroke();

    // 5. Crisp outer & inner ink borders
    tracePolygonCoords(ctx, courtyard, scaleX, scaleY, true);
    ctx.strokeStyle = inkStroke;
    ctx.lineWidth = outlineW * 0.85;
    ctx.stroke();

    tracePolygonCoords(ctx, outer, scaleX, scaleY, true);
    ctx.strokeStyle = inkStroke;
    ctx.lineWidth = outlineW;
    ctx.stroke();
    return;
  }

  // Solid polygon building (monument / bank / narrow block) -> hipped facets to centroid
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < oCount; i += 1) {
    cx += outer[i * 2] * scaleX;
    cy += outer[i * 2 + 1] * scaleY;
  }
  cx /= oCount;
  cy /= oCount;

  for (let i = 0; i < oCount; i += 1) {
    const j = (i + 1) % oCount;
    const ax = outer[i * 2] * scaleX;
    const ay = outer[i * 2 + 1] * scaleY;
    const bx = outer[j * 2] * scaleX;
    const by = outer[j * 2 + 1] * scaleY;

    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);
    ctx.lineTo(cx, cy);
    ctx.closePath();
    ctx.fillStyle = computeFacetShadeColor(
      ax,
      ay,
      bx,
      by,
      rad,
      building.roofColor,
      litRoof,
      shadeRoof
    );
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(cx, cy);
    ctx.strokeStyle = ridgeColor;
    ctx.lineWidth = Math.max(0.6, outlineW * 0.65);
    ctx.stroke();
  }

  tracePolygonCoords(ctx, outer, scaleX, scaleY, true);
  ctx.strokeStyle = inkStroke;
  ctx.lineWidth = outlineW;
  ctx.stroke();

  if (building.blockStyle === 'bank' || building.blockStyle === 'monument') {
    const lanternR = clampNumber(
      Math.min(building.width * scaleX, building.height * scaleY) * 0.11,
      2.5,
      9
    );
    ctx.beginPath();
    ctx.arc(cx, cy, lanternR, 0, Math.PI * 2);
    ctx.fillStyle =
      building.material === 'marble'
        ? '#E6C97A'
        : building.wallColor ?? palette.wallStone;
    ctx.fill();
    ctx.strokeStyle = inkStroke;
    ctx.lineWidth = Math.max(0.7, outlineW * 0.75);
    ctx.stroke();
  }
}

/**
 * Renders a single `BuildingObject` either in 2.5D pitched-roof style (`'roof-25d'`)
 * with directional NW sunlight / SE shadows or flat engraved architectural style (`'ink-plan'`).
 */
export function drawBuildingToContext(
  ctx: CanvasRenderingContext2D,
  building: BuildingObject,
  theme: MapTheme,
  scaleX: number,
  scaleY: number,
  options?: { applyTransform?: boolean }
): void {
  const palette = getCityThemePalette(theme);
  const style: BuildingRenderStyle = building.renderStyle ?? palette.renderStyle;
  const w = Math.max(2, building.width * scaleX);
  const h = Math.max(2, building.height * scaleY);
  const hw = w * 0.5;
  const hh = h * 0.5;
  const avgScale = (scaleX + scaleY) * 0.5;
  const rad = (building.rotationDeg * Math.PI) / 180;
  const outlineW = clampNumber(avgScale * 1.15, 0.75, 2.2);

  const shadowMult = building.wealthTier
    ? getWealthTierPalette(theme, building.wealthTier).shadowMult
    : 1.0;

  // Transform world SE shadow vector into rotated local space so shadows always cast consistently to SE
  const rawShadow = Math.min(w, h) * 0.16 * shadowMult;
  const shadowWorld =
    building.shape === 'polygon'
      ? clampNumber(rawShadow * 0.28, 3.5 * avgScale, 13 * avgScale)
      : Math.max(2, rawShadow);
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const shLx = shadowWorld * (cos + sin);
  const shLy = shadowWorld * (-sin + cos);

  ctx.save();
  if (options?.applyTransform !== false) {
    ctx.translate(building.x * scaleX, building.y * scaleY);
    ctx.rotate(rad);
  }
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  if (building.shape === 'polygon' && building.polygon && building.polygon.length >= 6) {
    if (
      building.blockStyle === 'burgage-lot' ||
      building.blockStyle === 'field' ||
      building.blockStyle === 'sawmill' ||
      building.blockStyle === 'workshop'
    ) {
      drawPolygonLandPlotToContext(ctx, building, theme, scaleX, scaleY, outlineW, style);
    } else {
      drawPolygonBuildingToContext(
        ctx,
        building,
        theme,
        scaleX,
        scaleY,
        outlineW,
        style,
        shLx,
        shLy
      );
    }
    ctx.restore();
    return;
  }

  if (style === 'ink-plan') {
    // Architectural plan view (engraved ink fill + crisp border + subtle hatching on larger footprints)
    ctx.save();
    ctx.translate(shLx * 0.35, shLy * 0.35);
    traceShapeForBuilding(ctx, building, w, h);
    ctx.fillStyle = palette.roofShadow;
    ctx.fill();
    ctx.restore();

    traceShapeForBuilding(ctx, building, w, h);
    ctx.fillStyle = building.roofColor;
    ctx.fill();

    if (building.shape === 'courtyard') {
      const cw = w * 0.44;
      const ch = h * 0.44;
      ctx.fillStyle = theme.colors.land;
      ctx.fillRect(-cw * 0.5, -ch * 0.5, cw, ch);
      ctx.strokeStyle = theme.colors.ink;
      ctx.lineWidth = outlineW * 0.85;
      ctx.strokeRect(-cw * 0.5, -ch * 0.5, cw, ch);
    }

    if (Math.min(w, h) >= 9 && typeof ctx.clip === 'function') {
      ctx.save();
      traceShapeForBuilding(ctx, building, w, h);
      ctx.clip();
      drawInkHatchingOverlay(ctx, w, h, theme.colors.labelHalo, outlineW);
      ctx.restore();
    }

    traceShapeForBuilding(ctx, building, w, h);
    ctx.strokeStyle = theme.colors.ink;
    ctx.lineWidth = outlineW;
    ctx.stroke();

    if (building.shape === 'cathedral') {
      ctx.beginPath();
      ctx.arc(w * 0.12, 0, Math.min(w, h) * 0.11, 0, Math.PI * 2);
      ctx.fillStyle = theme.colors.labelHalo;
      ctx.fill();
      ctx.strokeStyle = theme.colors.ink;
      ctx.lineWidth = outlineW * 0.8;
      ctx.stroke();
    }

    ctx.restore();
    return;
  }

  // Style 'roof-25d': SE cast shadow + lit/shaded roof facets + crisp ridge lines
  ctx.save();
  ctx.translate(shLx, shLy);
  traceShapeForBuilding(ctx, building, w, h);
  ctx.fillStyle = palette.roofShadow;
  ctx.fill();
  ctx.restore();

  const litRoof = adjustHexBrightness(building.roofColor, 1.13);
  const shadeRoof = adjustHexBrightness(building.roofColor, 0.78);
  const ridgeColor = adjustHexBrightness(building.roofColor, 1.24);
  const inkStroke = theme.colors.ink;

  if (building.shape === 'tower') {
    const r = Math.min(hw, hh);
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fillStyle = shadeRoof;
    ctx.fill();

    // Sunlit NW half-cone wedge
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, r, Math.PI * 0.72, Math.PI * 1.78, false);
    ctx.closePath();
    ctx.fillStyle = litRoof;
    ctx.fill();

    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.strokeStyle = inkStroke;
    ctx.lineWidth = outlineW;
    ctx.stroke();

    // Conical roof ribs & finial
    ctx.beginPath();
    ctx.moveTo(-r * 0.7, 0);
    ctx.lineTo(r * 0.7, 0);
    ctx.moveTo(0, -r * 0.7);
    ctx.lineTo(0, r * 0.7);
    ctx.strokeStyle = 'rgba(20, 15, 12, 0.28)';
    ctx.lineWidth = Math.max(0.6, outlineW * 0.6);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(0, 0, Math.max(1.2, r * 0.18), 0, Math.PI * 2);
    ctx.fillStyle = inkStroke;
    ctx.fill();
  } else if (building.shape === 'l-shape') {
    traceLShapePath(ctx, w, h);
    ctx.fillStyle = building.roofColor;
    ctx.fill();

    // Shaded lower-right slope
    ctx.beginPath();
    ctx.moveTo(-hw, hh);
    ctx.lineTo(w * 0.08, hh);
    ctx.lineTo(w * 0.08, h * 0.06);
    ctx.lineTo(hw, h * 0.06);
    ctx.lineTo(hw, -hh * 0.44);
    ctx.lineTo(-hw * 0.44, -hh * 0.44);
    ctx.lineTo(-hw * 0.44, hh);
    ctx.closePath();
    ctx.fillStyle = shadeRoof;
    ctx.fill();

    // Ridge lines
    ctx.beginPath();
    ctx.moveTo(-hw * 0.44, -hh * 0.44);
    ctx.lineTo(hw - h * 0.2, -hh * 0.44);
    ctx.moveTo(-hw * 0.44, -hh * 0.44);
    ctx.lineTo(-hw * 0.44, hh - w * 0.16);
    ctx.strokeStyle = ridgeColor;
    ctx.lineWidth = outlineW * 0.9;
    ctx.stroke();

    traceLShapePath(ctx, w, h);
    ctx.strokeStyle = inkStroke;
    ctx.lineWidth = outlineW;
    ctx.stroke();
  } else if (building.shape === 'courtyard') {
    ctx.fillStyle = litRoof;
    ctx.fillRect(-hw, -hh, w, h);

    // Bottom & right wing shading
    ctx.beginPath();
    ctx.moveTo(-hw, hh);
    ctx.lineTo(hw, hh);
    ctx.lineTo(hw, -hh);
    ctx.lineTo(hw * 0.44, -hh * 0.44);
    ctx.lineTo(-hw * 0.44, hh * 0.44);
    ctx.closePath();
    ctx.fillStyle = shadeRoof;
    ctx.fill();

    const cw = w * 0.46;
    const ch = h * 0.46;
    ctx.fillStyle = palette.plazaFill;
    ctx.fillRect(-cw * 0.5, -ch * 0.5, cw, ch);

    // Inner courtyard NW shadow
    ctx.fillStyle = palette.roofShadow;
    ctx.fillRect(-cw * 0.5, -ch * 0.5, cw, Math.max(2, ch * 0.26));
    ctx.fillRect(-cw * 0.5, -ch * 0.5, Math.max(2, cw * 0.24), ch);

    ctx.strokeStyle = inkStroke;
    ctx.lineWidth = outlineW * 0.85;
    ctx.strokeRect(-cw * 0.5, -ch * 0.5, cw, ch);
    ctx.lineWidth = outlineW;
    ctx.strokeRect(-hw, -hh, w, h);
  } else if (building.shape === 'cathedral') {
    traceCathedralPath(ctx, w, h);
    ctx.fillStyle = litRoof;
    ctx.fill();

    // Lower nave + right transept shading
    ctx.beginPath();
    ctx.moveTo(-hw, 0);
    ctx.lineTo(hw, 0);
    ctx.lineTo(hw, h * 0.23);
    ctx.lineTo(w * 0.28, h * 0.23);
    ctx.lineTo(w * 0.28, hh);
    ctx.lineTo(w * 0.12, hh);
    ctx.lineTo(w * 0.12, h * 0.23);
    ctx.lineTo(-hw, h * 0.23);
    ctx.closePath();
    ctx.fillStyle = shadeRoof;
    ctx.fill();

    // Crossing ridges & octagonal lantern tower
    ctx.beginPath();
    ctx.moveTo(-hw + h * 0.12, 0);
    ctx.lineTo(hw - h * 0.12, 0);
    ctx.moveTo(w * 0.12, -hh + w * 0.08);
    ctx.lineTo(w * 0.12, hh - w * 0.08);
    ctx.strokeStyle = ridgeColor;
    ctx.lineWidth = outlineW * 0.95;
    ctx.stroke();

    traceCathedralPath(ctx, w, h);
    ctx.strokeStyle = inkStroke;
    ctx.lineWidth = outlineW;
    ctx.stroke();

    const spireR = Math.max(3, Math.min(w, h) * 0.14);
    ctx.beginPath();
    ctx.arc(w * 0.12, 0, spireR, 0, Math.PI * 2);
    ctx.fillStyle = adjustHexBrightness(building.roofColor, 1.18);
    ctx.fill();
    ctx.strokeStyle = inkStroke;
    ctx.lineWidth = outlineW * 0.85;
    ctx.stroke();
  } else if (building.shape === 'market') {
    ctx.fillStyle = litRoof;
    ctx.fillRect(-hw, -hh, w, h);

    ctx.fillStyle = shadeRoof;
    ctx.fillRect(-hw, 0, w, hh);

    // Striped canopy awning ribs
    const ribs = Math.max(3, Math.floor(w / Math.max(6, h * 0.45)));
    ctx.fillStyle = adjustHexBrightness(building.roofColor, 1.28);
    for (let i = 0; i < ribs; i += 2) {
      const rx = -hw + (w * i) / ribs;
      const rw = w / ribs;
      ctx.fillRect(rx, -hh + outlineW * 0.4, rw * 0.72, h - outlineW * 0.8);
    }

    ctx.beginPath();
    ctx.moveTo(-hw, 0);
    ctx.lineTo(hw, 0);
    ctx.strokeStyle = inkStroke;
    ctx.lineWidth = Math.max(0.6, outlineW * 0.65);
    ctx.stroke();

    ctx.lineWidth = outlineW;
    ctx.strokeRect(-hw, -hh, w, h);
  } else {
    // Standard gabled / hipped rectangle house
    const useVerticalRidge = h > w * 1.15;
    if (useVerticalRidge) {
      ctx.fillStyle = litRoof;
      ctx.fillRect(-hw, -hh, hw, h);
      ctx.fillStyle = shadeRoof;
      ctx.fillRect(0, -hh, hw, h);
      const inset = Math.min(hh * 0.25, hw * 0.7);
      ctx.beginPath();
      ctx.moveTo(-hw, -hh);
      ctx.lineTo(0, -hh + inset);
      ctx.lineTo(hw, -hh);
      ctx.moveTo(0, -hh + inset);
      ctx.lineTo(0, hh - inset);
      ctx.lineTo(-hw, hh);
      ctx.moveTo(0, hh - inset);
      ctx.lineTo(hw, hh);
      ctx.strokeStyle = 'rgba(255, 245, 225, 0.35)';
      ctx.lineWidth = Math.max(0.6, outlineW * 0.65);
      ctx.stroke();
    } else {
      ctx.fillStyle = litRoof;
      ctx.fillRect(-hw, -hh, w, hh);
      ctx.fillStyle = shadeRoof;
      ctx.fillRect(-hw, 0, w, hh);
      const inset = Math.min(hw * 0.28, hh * 0.7);
      ctx.beginPath();
      ctx.moveTo(-hw, -hh);
      ctx.lineTo(-hw + inset, 0);
      ctx.lineTo(-hw, hh);
      ctx.moveTo(-hw + inset, 0);
      ctx.lineTo(hw - inset, 0);
      ctx.lineTo(hw, -hh);
      ctx.moveTo(hw - inset, 0);
      ctx.lineTo(hw, hh);
      ctx.strokeStyle = 'rgba(255, 245, 225, 0.35)';
      ctx.lineWidth = Math.max(0.6, outlineW * 0.65);
      ctx.stroke();
    }

    ctx.strokeStyle = inkStroke;
    ctx.lineWidth = outlineW;
    ctx.strokeRect(-hw, -hh, w, h);

    // Wealth Tier 3 & 4 architectural cornice / trim accents
    if (building.wealthTier && building.wealthTier >= 3 && Math.min(w, h) >= 10) {
      ctx.strokeStyle =
        building.wealthTier === 4 ? 'rgba(232, 224, 204, 0.78)' : 'rgba(210, 200, 180, 0.52)';
      ctx.lineWidth = Math.max(0.7, outlineW * 0.7);
      const insetTrim = Math.max(1.4, outlineW * 1.15);
      ctx.strokeRect(-hw + insetTrim, -hh + insetTrim, w - insetTrim * 2, h - insetTrim * 2);
    }
  }

  ctx.restore();
}

/**
 * Renders a `PlazaObject` (flagstone square with curb border + centerpiece landmark).
 * Supports two-pass rendering (`'casing'` outer curb before streets/plazas fill,
 * `'fill'` flagstone interior + centerpiece on top) so entering roads fuse seamlessly.
 */
export function drawPlazaToContext(
  ctx: CanvasRenderingContext2D,
  plaza: PlazaObject,
  theme: MapTheme,
  scaleX: number,
  scaleY: number,
  options?: { applyTransform?: boolean; pass?: 'full' | 'casing' | 'fill' }
): void {
  const palette = getCityThemePalette(theme);
  const w = Math.max(8, plaza.width * scaleX);
  const h = Math.max(8, plaza.height * scaleY);
  const minDim = Math.min(w, h);
  const avgScale = (scaleX + scaleY) * 0.5;
  const curbW = clampNumber(avgScale * 1.6, 1, 3.2);
  const pass = options?.pass ?? 'full';

  ctx.save();
  if (options?.applyTransform !== false) {
    ctx.translate(plaza.x * scaleX, plaza.y * scaleY);
    ctx.rotate((plaza.rotationDeg * Math.PI) / 180);
  }
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  if (pass === 'casing' || pass === 'full') {
    tracePlazaShapePath(ctx, plaza.shape, w, h, plaza.polygon, scaleX, scaleY);
    ctx.strokeStyle = plaza.borderColor || palette.streetBorder;
    ctx.lineWidth = curbW * 2.1;
    ctx.stroke();
  }

  if (pass === 'fill' || pass === 'full') {
    tracePlazaShapePath(ctx, plaza.shape, w, h, plaza.polygon, scaleX, scaleY);
    ctx.fillStyle = plaza.fillColor || palette.plazaFill;
    ctx.fill();

    // Subtle flagstone cross & concentric center medallion
    ctx.save();
    ctx.strokeStyle = plaza.borderColor || palette.streetBorder;
    ctx.globalAlpha *= 0.22;
    ctx.lineWidth = Math.max(0.6, curbW * 0.5);
    ctx.beginPath();
    ctx.moveTo(-w * 0.34, 0);
    ctx.lineTo(w * 0.34, 0);
    ctx.moveTo(0, -h * 0.34);
    ctx.lineTo(0, h * 0.34);
    if (minDim > 20) {
      ctx.moveTo(minDim * 0.28, 0);
      ctx.arc(0, 0, minDim * 0.28, 0, Math.PI * 2);
    }
    ctx.stroke();
    ctx.restore();

    // Centerpiece landmarks
    if (plaza.centerpiece === 'fountain') {
      const r = Math.max(3.5, minDim * 0.16);
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fillStyle = palette.canalWater;
      ctx.fill();
      ctx.strokeStyle = theme.colors.ink;
      ctx.lineWidth = Math.max(0.8, curbW * 0.75);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(0, 0, r * 0.36, 0, Math.PI * 2);
      ctx.fillStyle = palette.plazaFill;
      ctx.fill();
      ctx.stroke();
    } else if (plaza.centerpiece === 'obelisk') {
      const s = Math.max(3, minDim * 0.14);
      ctx.fillStyle = palette.roofShadow;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(s * 1.4, s * 1.1);
      ctx.lineTo(s * 0.8, s * 1.5);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = palette.wallStone;
      ctx.strokeStyle = theme.colors.ink;
      ctx.lineWidth = Math.max(0.8, curbW * 0.7);
      ctx.fillRect(-s * 0.55, -s * 0.55, s * 1.1, s * 1.1);
      ctx.strokeRect(-s * 0.55, -s * 0.55, s * 1.1, s * 1.1);
    } else if (plaza.centerpiece === 'market-stalls') {
      const colors = [palette.roofPalette[0] ?? '#9E4638', palette.roofPalette[1] ?? '#B35A43', '#D9C28E'];
      const sw = Math.max(3.5, minDim * 0.14);
      const sh = Math.max(2.5, minDim * 0.09);
      const offsets = [
        [-sw * 1.35, -sh * 1.6],
        [sw * 0.35, -sh * 1.6],
        [-sw * 1.35, sh * 0.65],
        [sw * 0.35, sh * 0.65]
      ];
      for (let i = 0; i < offsets.length; i += 1) {
        const [ox, oy] = offsets[i];
        ctx.fillStyle = colors[i % colors.length];
        ctx.fillRect(ox, oy, sw, sh);
        ctx.strokeStyle = theme.colors.ink;
        ctx.lineWidth = Math.max(0.6, curbW * 0.55);
        ctx.strokeRect(ox, oy, sw, sh);
      }
    } else if (plaza.centerpiece === 'tree') {
      const r = Math.max(4, minDim * 0.16);
      ctx.beginPath();
      ctx.arc(r * 0.25, r * 0.25, r, 0, Math.PI * 2);
      ctx.fillStyle = palette.roofShadow;
      ctx.fill();

      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fillStyle = palette.parkGreen;
      ctx.fill();
      ctx.strokeStyle = theme.colors.ink;
      ctx.lineWidth = Math.max(0.8, curbW * 0.7);
      ctx.stroke();
    }
  }

  ctx.restore();
}

/**
 * Renders cartographic stone bridges (SE water drop shadow, flared abutments,
 * stone road deck, double parapets & pilasters) wherever an urban street crosses
 * terrain water, a canal, or a river.
 */
export function drawUrbanBridgesForPath(
  ctx: CanvasRenderingContext2D,
  path: PathObject,
  localPts: readonly number[],
  theme: MapTheme | undefined,
  scaleX: number,
  scaleY: number,
  context?: { doc?: MapDocument; worldOrigin?: RiverWorldOrigin }
): void {
  const doc = context?.doc;
  if (!doc || localPts.length < 4) return;
  const origin = context?.worldOrigin ?? {
    x: path.x,
    y: path.y,
    rotationDeg: path.rotationDeg
  };

  const spans = detectWaterCrossingsOnLocalPath(
    doc,
    localPts,
    origin,
    path.strokeWidthDoc,
    path.id
  );
  if (spans.length === 0) return;

  const avgScale = (scaleX + scaleY) * 0.5;
  const baseWidthPx = Math.max(1.5, path.strokeWidthDoc * avgScale);
  const palette = theme ? getCityThemePalette(theme) : null;
  const stoneColor = palette?.wallStone ?? '#7D756A';
  const deckColor = adjustHexBrightness(path.color || palette?.streetFill || '#EAE0C8', 1.07);
  const inkColor = theme?.colors.ink ?? '#263C40';
  const parapetW = Math.max(1.4, baseWidthPx * 0.24);
  const rad = (origin.rotationDeg * Math.PI) / 180;
  const shLx = Math.max(2, baseWidthPx * 0.22) * (Math.cos(rad) + Math.sin(rad));
  const shLy = Math.max(2, baseWidthPx * 0.22) * (-Math.sin(rad) + Math.cos(rad));

  const traceSpan = (span: readonly number[], ox = 0, oy = 0) => {
    const sc = Math.floor(span.length / 2);
    ctx.beginPath();
    ctx.moveTo(span[0] * scaleX + ox, span[1] * scaleY + oy);
    for (let i = 1; i < sc; i += 1) {
      ctx.lineTo(span[i * 2] * scaleX + ox, span[i * 2 + 1] * scaleY + oy);
    }
  };

  const drawAbutment = (px: number, py: number, nx: number, ny: number) => {
    const angle = Math.atan2(ny - py, nx - px);
    ctx.save();
    ctx.translate(px * scaleX, py * scaleY);
    ctx.rotate(angle);
    const aw = Math.max(3, baseWidthPx * 0.42);
    const ah = baseWidthPx + parapetW * 3.1;
    ctx.fillStyle = stoneColor;
    ctx.strokeStyle = inkColor;
    ctx.lineWidth = Math.max(0.8, avgScale * 0.85);
    ctx.beginPath();
    ctx.rect(-aw * 0.5, -ah * 0.5, aw, ah);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  };

  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'butt';

  for (const span of spans) {
    const sc = Math.floor(span.length / 2);
    if (sc < 2) continue;

    // 1. Cast shadow onto water surface
    ctx.save();
    ctx.globalAlpha *= 0.36;
    traceSpan(span, shLx, shLy);
    ctx.strokeStyle = palette?.roofShadow ?? 'rgba(20, 16, 12, 0.35)';
    ctx.lineWidth = baseWidthPx + parapetW * 2.2;
    ctx.stroke();
    ctx.restore();

    // 2. Dark ink outer parapet edges
    traceSpan(span);
    ctx.strokeStyle = inkColor;
    ctx.lineWidth = baseWidthPx + parapetW * 2.3;
    ctx.stroke();

    // 3. Stone parapet masonry
    traceSpan(span);
    ctx.strokeStyle = stoneColor;
    ctx.lineWidth = baseWidthPx + parapetW * 1.4;
    ctx.stroke();

    // 4. Bridge roadway deck
    traceSpan(span);
    ctx.strokeStyle = deckColor;
    ctx.lineWidth = Math.max(1, baseWidthPx * 0.92);
    ctx.stroke();

    // 5. Flared stone abutments at both banks
    drawAbutment(span[0], span[1], span[2], span[3]);
    drawAbutment(
      span[(sc - 1) * 2],
      span[(sc - 1) * 2 + 1],
      span[(sc - 2) * 2],
      span[(sc - 2) * 2 + 1]
    );
  }

  ctx.restore();
}

/**
 * Renders urban paths (`avenue`, `alley`, `canal`, `wall`).
 * Assumes ctx is ALREADY translated/rotated/alpha-applied by `drawPathToContext`,
 * receiving local coordinates `pts = [x0, y0, ...]`!
 * Returns true if the path kind was handled as an urban path.
 */
export function drawUrbanPathSegmentsToContext(
  ctx: CanvasRenderingContext2D,
  path: PathObject,
  pts: readonly number[],
  theme: MapTheme | undefined,
  scaleX: number,
  scaleY: number,
  pass: 'full' | 'casing' | 'fill' = 'full',
  wallCasingPhase: 'shadow' | 'ink' | 'both' = 'both',
  context?: { doc?: MapDocument; worldOrigin?: RiverWorldOrigin }
): boolean {
  if (
    path.kind !== 'avenue' &&
    path.kind !== 'alley' &&
    path.kind !== 'canal' &&
    path.kind !== 'wall'
  ) {
    return false;
  }

  const vertexCount = Math.floor(pts.length / 2);
  if (vertexCount < 2) return true;

  const avgScale = (scaleX + scaleY) * 0.5;
  const baseWidthPx = Math.max(0.75, path.strokeWidthDoc * avgScale);
  const resolvedTheme = theme;
  const palette = resolvedTheme ? getCityThemePalette(resolvedTheme) : null;
  const inkColor = resolvedTheme?.colors.ink ?? '#263C40';

  const traceLine = () => {
    ctx.beginPath();
    ctx.moveTo(pts[0] * scaleX, pts[1] * scaleY);
    for (let i = 1; i < vertexCount; i += 1) {
      ctx.lineTo(pts[i * 2] * scaleX, pts[i * 2 + 1] * scaleY);
    }
  };

  if (path.kind === 'avenue' || path.kind === 'alley') {
    const casingPx = path.kind === 'avenue' ? Math.max(2.0, avgScale * 2.4) : Math.max(1.2, avgScale * 1.4);
    if (pass === 'casing' || pass === 'full') {
      traceLine();
      ctx.strokeStyle = palette?.streetBorder ?? 'rgba(33, 21, 12, 0.58)';
      ctx.lineWidth = baseWidthPx + casingPx;
      ctx.stroke();
    }
    if (pass === 'fill' || pass === 'full') {
      traceLine();
      ctx.strokeStyle = path.color || palette?.streetFill || '#EAE0C8';
      ctx.lineWidth = baseWidthPx;
      ctx.stroke();
      drawUrbanBridgesForPath(ctx, path, pts, theme, scaleX, scaleY, context);
    }
    return true;
  }

  if (path.kind === 'canal') {
    const doc = context?.doc;
    let canalPts: readonly number[] = pts;
    let hasLandWaterTransition = false;
    let landSlices: number[][] | null = null;
    let fillSlices: number[][] | null = null;

    if (doc && vertexCount >= 2) {
      const origin = context?.worldOrigin ?? {
        x: path.x,
        y: path.y,
        rotationDeg: path.rotationDeg
      };
      const rad = (origin.rotationDeg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);

      // Resample canal locally every ~4 u to detect exact harbor/river shoreline entry
      const sampled: number[] = [pts[0], pts[1]];
      for (let i = 0; i < vertexCount - 1; i += 1) {
        const ax = pts[i * 2];
        const ay = pts[i * 2 + 1];
        const bx = pts[(i + 1) * 2];
        const by = pts[(i + 1) * 2 + 1];
        const segLen = Math.hypot(bx - ax, by - ay);
        const steps = Math.max(1, Math.ceil(segLen / 4.5));
        for (let s = 1; s <= steps; s += 1) {
          const t = s / steps;
          sampled.push(ax + (bx - ax) * t, ay + (by - ay) * t);
        }
      }
      const sCount = Math.floor(sampled.length / 2);
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (let i = 0; i < sCount; i += 1) {
        const lx = sampled[i * 2];
        const ly = sampled[i * 2 + 1];
        const wx = origin.x + lx * cos - ly * sin;
        const wy = origin.y + lx * sin + ly * cos;
        if (wx < minX) minX = wx;
        if (wy < minY) minY = wy;
        if (wx > maxX) maxX = wx;
        if (wy > maxY) maxY = wy;
      }
      const waterPaths = collectNearbyWaterPaths(
        doc,
        { minX: minX - 24, minY: minY - 24, maxX: maxX + 24, maxY: maxY + 24 },
        path.id
      ).filter((wp) => wp.kind === 'river');

      const onLand = new Uint8Array(sCount);
      let anyLand = false;
      let anyWater = false;
      for (let i = 0; i < sCount; i += 1) {
        const lx = sampled[i * 2];
        const ly = sampled[i * 2 + 1];
        const wx = origin.x + lx * cos - ly * sin;
        const wy = origin.y + lx * sin + ly * cos;
        const inRiverOrSea =
          !sampleLandMaskAtDoc(doc, wx, wy) ||
          isPointInUrbanWater(doc, wx, wy, waterPaths, false);
        const land = !inRiverOrSea;
        onLand[i] = land ? 1 : 0;
        if (land) anyLand = true;
        else anyWater = true;
      }

      if (anyLand && anyWater) {
        hasLandWaterTransition = true;
        canalPts = sampled;
        landSlices = [];
        fillSlices = [];

        let i = 0;
        while (i < sCount) {
          if (onLand[i] === 0) {
            i += 1;
            continue;
          }
          const start = i;
          while (i + 1 < sCount && onLand[i + 1] === 1) {
            i += 1;
          }
          const end = i;
          if (end > start) {
            landSlices.push(sampled.slice(start * 2, (end + 1) * 2));
            let fStart = start;
            if (start > 0) {
              let backD = 0;
              for (let k = start - 1; k >= 0; k -= 1) {
                if (onLand[k] === 1) break;
                backD += Math.hypot(sampled[(k + 1) * 2] - sampled[k * 2], sampled[(k + 1) * 2 + 1] - sampled[k * 2 + 1]);
                fStart = k;
                if (backD >= 12) break;
              }
            }
            let fEnd = end;
            if (end < sCount - 1) {
              let fwdD = 0;
              for (let k = end + 1; k < sCount; k += 1) {
                if (onLand[k] === 1) break;
                fwdD += Math.hypot(sampled[k * 2] - sampled[(k - 1) * 2], sampled[k * 2 + 1] - sampled[(k - 1) * 2 + 1]);
                fEnd = k;
                if (fwdD >= 12) break;
              }
            }
            fillSlices.push(sampled.slice(fStart * 2, (fEnd + 1) * 2));
          }
          i += 1;
        }
      }
    }

    const traceSlice = (slice: readonly number[]) => {
      const sc = Math.floor(slice.length / 2);
      ctx.beginPath();
      ctx.moveTo(slice[0] * scaleX, slice[1] * scaleY);
      for (let i = 1; i < sc; i += 1) {
        ctx.lineTo(slice[i * 2] * scaleX, slice[i * 2 + 1] * scaleY);
      }
    };

    const casingPolys = hasLandWaterTransition && landSlices ? landSlices : [canalPts];
    const fillPolys = hasLandWaterTransition && fillSlices ? fillSlices : [canalPts];

    if (pass === 'casing' || pass === 'full') {
      for (const poly of casingPolys) {
        if (poly.length < 4) continue;
        // Masonry embankment along canal edges on land
        traceSlice(poly);
        ctx.strokeStyle = palette?.wallStone ?? '#6E665C';
        ctx.lineWidth = baseWidthPx + Math.max(2.6, avgScale * 3.2);
        ctx.stroke();

        // Dark ink inner rim
        traceSlice(poly);
        ctx.strokeStyle = inkColor;
        ctx.lineWidth = baseWidthPx + Math.max(0.8, avgScale * 0.9);
        ctx.stroke();
      }
    }

    if (pass === 'fill' || pass === 'full') {
      for (const poly of fillPolys) {
        if (poly.length < 4) continue;
        // Water channel core (extending slightly across harbor mouth to cover coastal ink)
        traceSlice(poly);
        ctx.strokeStyle = path.color || palette?.canalWater || '#5F939C';
        ctx.lineWidth = baseWidthPx;
        ctx.stroke();

        // Gentle highlight center filament
        if (baseWidthPx >= 5) {
          ctx.save();
          ctx.globalAlpha *= 0.25;
          traceSlice(poly);
          ctx.strokeStyle = '#EAF6F6';
          ctx.lineWidth = Math.max(1, baseWidthPx * 0.25);
          ctx.stroke();
          ctx.restore();
        }
      }
    }
    return true;
  }

  // City Wall ('wall'): architectural masonry/palisade/bastion/low-wall with gate cutouts
  drawArchitecturalWallToContext(
    ctx,
    path,
    pts,
    theme,
    scaleX,
    scaleY,
    pass,
    wallCasingPhase
  );
  return true;
}

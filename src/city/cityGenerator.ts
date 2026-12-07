import { clampNumber, docToMaskX, docToMaskY } from '../model/coordinates';
import {
  BuildingObject,
  BuildingRenderStyle,
  BuildingShape,
  COVER_FIELDS,
  COVER_FOREST,
  COVER_MEADOW,
  COVER_NATURAL,
  DEFAULT_LAYER_BUILDINGS_ID,
  DEFAULT_LAYER_LABELS_ID,
  DEFAULT_LAYER_VECTORS_ID,
  MapDocument,
  MapObject,
  TerrainBuffers,
  resolveObjectLayerId
} from '../model/document';
import {
  createBuildingObject,
  createLabelObject,
  createPathObject,
  createPlazaObject
} from '../objects/objectCommands';
import { LAND_MASK_THRESHOLD, smoothstepRange } from '../terrain/classifier';
import { fbm2D } from '../terrain/noise';
import {
  CITY_HARBOR_THEME,
  CITY_IMPERIAL_THEME,
  CITY_INKPLAN_THEME,
  CITY_MEDIEVAL_THEME,
  MapTheme,
  getDefaultLabelColor
} from '../theme/theme';
import {
  OrientedBox,
  createSeededRng,
  findNearestUrbanStreet,
  getCityThemePalette,
  isBoxBlockedByExistingFeatures,
  pickDeterministicRoofColor,
  probeCoastlineAtDoc,
  sampleLandMaskAtDoc
} from './geometry';
import { generateDistrictBuildingsAlongStroke } from './smartDistrictBrush';
import {
  buildSmartCityWallObjects,
  generateStreetGridInRect
} from './streetGridTool';

export type CityGeneratorPresetId =
  | 'medieval-town'
  | 'imperial-grid'
  | 'harbor-canals'
  | 'ink-cadastre';

export type CityWaterfrontKind = 'none' | 'river' | 'harbor';

export interface CityGeneratorPresetSpec {
  id: CityGeneratorPresetId;
  label: string;
  description: string;
  theme: MapTheme;
  defaultSizePercent: number;
  defaultDensityPercent: number;
  defaultWaterfront: CityWaterfrontKind;
  defaultHasWalls: boolean;
}

export const CITY_GENERATOR_PRESETS: ReadonlyArray<CityGeneratorPresetSpec> = [
  {
    id: 'medieval-town',
    label: 'Borgo medievale murato',
    description:
      'Cinta muraria poligonale con torri e porte, strade organiche verso la piazza del mercato e cattedrale centrale.',
    theme: CITY_MEDIEVAL_THEME,
    defaultSizePercent: 68,
    defaultDensityPercent: 76,
    defaultWaterfront: 'river',
    defaultHasWalls: true
  },
  {
    id: 'imperial-grid',
    label: 'Città imperiale a griglia',
    description:
      'Impianto ortogonale a cardo e decumano intorno al foro monumentale, isolati ordinati e grandi corsi.',
    theme: CITY_IMPERIAL_THEME,
    defaultSizePercent: 74,
    defaultDensityPercent: 80,
    defaultWaterfront: 'none',
    defaultHasWalls: true
  },
  {
    id: 'harbor-canals',
    label: 'Città portuale e canali',
    description:
      'Baia portuale con darsena, canali navigabili, magazzini allineati alle banchine e moli esterni.',
    theme: CITY_HARBOR_THEME,
    defaultSizePercent: 72,
    defaultDensityPercent: 74,
    defaultWaterfront: 'harbor',
    defaultHasWalls: false
  },
  {
    id: 'ink-cadastre',
    label: 'Pianta catastale antica',
    description:
      'Planimetria storica ad alto contrasto in stile incisione con isolati pieni a inchiostro e campi circostanti.',
    theme: CITY_INKPLAN_THEME,
    defaultSizePercent: 70,
    defaultDensityPercent: 78,
    defaultWaterfront: 'river',
    defaultHasWalls: true
  }
];

export function getCityGeneratorPreset(id: CityGeneratorPresetId): CityGeneratorPresetSpec {
  return CITY_GENERATOR_PRESETS.find((p) => p.id === id) ?? CITY_GENERATOR_PRESETS[0];
}

export interface CityGeneratorOptions {
  preset: CityGeneratorPresetId;
  seed: number;
  citySizePercent: number; // 40..95
  densityPercent: number; // 35..100
  waterfront: CityWaterfrontKind;
  hasWalls: boolean;
}

interface RiverGeomParams {
  yBase: number;
  slope: number;
  amp1: number;
  phase1: number;
  amp2: number;
  phase2: number;
  halfWidth: number;
}

interface HarborGeomParams {
  coastTilt: number;
  bayCenterX: number;
  bayRadiusX: number;
  bayDepthY: number;
  headlandX: number;
}

function buildRiverGeomParams(rng: () => number): RiverGeomParams {
  return {
    yBase: 0.68 + (rng() - 0.5) * 0.1,
    slope: (rng() - 0.5) * 0.22,
    amp1: 0.055 + rng() * 0.045,
    phase1: rng() * Math.PI * 2,
    amp2: 0.02 + rng() * 0.02,
    phase2: rng() * Math.PI * 2,
    halfWidth: 0.032 + rng() * 0.012
  };
}

function evalRiverCenterNy(nx: number, p: RiverGeomParams, noiseSeed: number, ny: number): number {
  const macro =
    p.yBase +
    (nx - 0.5) * p.slope +
    Math.sin(nx * Math.PI * 1.45 + p.phase1) * p.amp1 +
    Math.sin(nx * Math.PI * 3.1 + p.phase2) * p.amp2;
  const micro = (fbm2D(noiseSeed, nx * 3.8, ny * 3.8, 2) * 2 - 1) * 0.016;
  return macro + micro;
}

function buildHarborGeomParams(rng: () => number): HarborGeomParams {
  const bayCenterX = 0.44 + rng() * 0.14;
  return {
    coastTilt: (rng() - 0.5) * 0.11,
    bayCenterX,
    bayRadiusX: 0.19 + rng() * 0.05,
    bayDepthY: 0.15 + rng() * 0.05,
    headlandX: bayCenterX < 0.5 ? bayCenterX + 0.25 : bayCenterX - 0.25
  };
}

function carveWaterChannel(
  mask: Uint8Array,
  height: Uint8Array,
  cover: Uint8Array,
  w: number,
  h: number,
  waterfront: CityWaterfrontKind,
  seed: number,
  riverParams: RiverGeomParams,
  harborParams: HarborGeomParams
): void {
  const noiseSeed = (seed ^ 0x9e3779b9) >>> 0;
  const aaSpan = Math.max(0.004, 1.4 / Math.min(w, h));

  for (let py = 0; py < h; py += 1) {
    const ny = (py + 0.5) / h;
    for (let px = 0; px < w; px += 1) {
      const nx = (px + 0.5) / w;
      const idx = py * w + px;

      let signedLand = 1.0;

      if (waterfront === 'harbor') {
        const edgeJitter = (fbm2D(noiseSeed, nx * 4.2, ny * 4.2, 3) * 2 - 1) * 0.032;
        const baseCoastY =
          0.74 +
          (nx - 0.5) * harborParams.coastTilt +
          Math.sin(nx * Math.PI * 1.3 + 0.3) * 0.035 +
          edgeJitter;

        // Asymmetric inner harbor basin indent
        const bx = (nx - harborParams.bayCenterX) / harborParams.bayRadiusX;
        const bayIndent = Math.exp(-bx * bx * 2.1) * harborParams.bayDepthY;

        // Protective natural headland/peninsula flanking the bay
        const hx = (nx - harborParams.headlandX) / 0.13;
        const headlandPush = Math.exp(-hx * hx * 2.4) * 0.075;

        const coastY = baseCoastY - bayIndent + headlandPush;
        signedLand = coastY - ny;
      } else if (waterfront === 'river') {
        const centerNy = evalRiverCenterNy(nx, riverParams, noiseSeed, ny);
        const widthMod = 1 + 0.18 * Math.sin(nx * Math.PI * 2.4 + riverParams.phase2);
        const halfW = riverParams.halfWidth * widthMod;
        signedLand = Math.abs(ny - centerNy) - halfW;
      }

      if (signedLand <= -aaSpan) {
        mask[idx] = 0;
        height[idx] = 0;
        cover[idx] = COVER_NATURAL;
        continue;
      }

      const nextMask =
        signedLand >= aaSpan
          ? 255
          : Math.min(255, Math.max(0, Math.round(smoothstepRange(-aaSpan, aaSpan, signedLand) * 255)));
      mask[idx] = nextMask;

      if (nextMask < LAND_MASK_THRESHOLD) {
        height[idx] = 0;
        cover[idx] = COVER_NATURAL;
        continue;
      }

      const dx = nx - 0.48;
      const dy = ny - 0.46;
      const dist = Math.hypot(dx, dy);
      const hillF = fbm2D(noiseSeed, nx * 3.8 + 11, ny * 3.8 + 3, 2) * 2 - 1;
      const elev = clampNumber(Math.round(62 + dist * 28 + hillF * 14), 38, 138);
      height[idx] = elev;

      const clearDist =
        dist > 0.22 && dist < 0.44
          ? dist + (fbm2D(noiseSeed + 37, nx * 6.2, ny * 6.2, 2) - 0.5) * 0.18
          : dist;
      if (clearDist > 0.33) {
        const patch = fbm2D(noiseSeed, nx * 6.5, ny * 6.5, 2) * 2 - 1;
        if (patch > 0.30) {
          cover[idx] = COVER_FOREST;
        } else if (patch < -0.10) {
          cover[idx] = COVER_FIELDS;
        } else {
          cover[idx] = COVER_MEADOW;
        }
      } else {
        cover[idx] = COVER_NATURAL;
      }
    }
  }
}

function areCornersOnLand(doc: MapDocument, box: OrientedBox): boolean {
  if (!sampleLandMaskAtDoc(doc, box.x, box.y)) return false;
  const rad = (box.rotationDeg * Math.PI) / 180;
  const ux = Math.cos(rad) * (box.width * 0.48);
  const uy = Math.sin(rad) * (box.width * 0.48);
  const vx = -Math.sin(rad) * (box.height * 0.48);
  const vy = Math.cos(rad) * (box.height * 0.48);

  return (
    sampleLandMaskAtDoc(doc, box.x + ux + vx, box.y + uy + vy) &&
    sampleLandMaskAtDoc(doc, box.x - ux + vx, box.y - uy + vy) &&
    sampleLandMaskAtDoc(doc, box.x - ux - vx, box.y - uy - vy) &&
    sampleLandMaskAtDoc(doc, box.x + ux - vx, box.y + uy - vy)
  );
}

function findDryLandPoint(
  doc: MapDocument,
  targetX: number,
  targetY: number,
  searchRadius = 180
): { x: number; y: number } {
  if (sampleLandMaskAtDoc(doc, targetX, targetY)) {
    return { x: targetX, y: targetY };
  }
  for (let r = 18; r <= searchRadius; r += 18) {
    for (let a = 0; a < 12; a += 1) {
      const theta = (Math.PI * 2 * a) / 12;
      const sx = clampNumber(targetX + Math.cos(theta) * r, 32, doc.manifest.space.width - 32);
      const sy = clampNumber(targetY + Math.sin(theta) * r, 32, doc.manifest.space.height - 32);
      if (sampleLandMaskAtDoc(doc, sx, sy)) {
        return { x: sx, y: sy };
      }
    }
  }
  return { x: targetX, y: targetY };
}

function findWaterfrontPointOnLand(
  doc: MapDocument,
  preferredX: number,
  startY: number,
  endY: number
): { x: number; y: number; shoreAngleDeg: number } | null {
  const { space, terrain } = doc.manifest;
  const { widthPx, heightPx, mask } = doc.terrain;
  const stepY = 12;
  const scanDir = endY >= startY ? 1 : -1;

  for (const dxOff of [0, -60, 60, -120, 120]) {
    const sx = clampNumber(preferredX + dxOff, 48, space.width - 48);
    for (let y = startY; scanDir > 0 ? y <= endY : y >= endY; y += stepY * scanDir) {
      const px = clampNumber(Math.floor(docToMaskX(sx, space, terrain)), 0, widthPx - 1);
      const py = clampNumber(Math.floor(docToMaskY(y, space, terrain)), 0, heightPx - 1);
      if (mask[py * widthPx + px] < LAND_MASK_THRESHOLD) {
        // Step back inland ~36 u onto dry land
        const landY = clampNumber(y - scanDir * 36, 40, space.height - 40);
        if (sampleLandMaskAtDoc(doc, sx, landY)) {
          const probe = probeCoastlineAtDoc(doc, sx, landY, 48);
          return {
            x: sx,
            y: landY,
            shoreAngleDeg: probe.shoreAngleDeg ?? 0
          };
        }
        break;
      }
    }
  }
  return null;
}

function traceShorelineQuayRoad(
  doc: MapDocument,
  startX: number,
  endX: number,
  yMin: number,
  yMax: number,
  setbackDoc = 26
): number[] {
  const pts: number[] = [];
  const stepX = 36;
  for (let x = startX; x <= endX; x += stepX) {
    let shoreY: number | null = null;
    for (let y = yMin; y <= yMax; y += 8) {
      if (!sampleLandMaskAtDoc(doc, x, y)) {
        shoreY = y - setbackDoc;
        break;
      }
    }
    if (shoreY !== null && sampleLandMaskAtDoc(doc, x, shoreY)) {
      pts.push(clampNumber(x, 24, doc.manifest.space.width - 24), shoreY);
    }
  }
  return pts;
}

function tryPlaceValidatedMonument(
  doc: MapDocument,
  opts: {
    layerId: string;
    shape: BuildingShape;
    candidates: ReadonlyArray<{ x: number; y: number; rot?: number }>;
    width: number;
    height: number;
    roofColor: string;
    wallColor: string;
    renderStyle?: BuildingRenderStyle;
  }
): BuildingObject | null {
  const radius = Math.hypot(opts.width * 0.5, opts.height * 0.5);
  for (const cand of opts.candidates) {
    const nearStreet = findNearestUrbanStreet(doc, cand.x, cand.y, 120);
    const rot = cand.rot ?? nearStreet?.angleDeg ?? 0;
    const box: OrientedBox = {
      x: cand.x,
      y: cand.y,
      width: opts.width,
      height: opts.height,
      rotationDeg: rot
    };
    if (!areCornersOnLand(doc, box)) continue;
    if (isBoxBlockedByExistingFeatures(doc, box, radius, [], 4.0)) continue;
    return createBuildingObject({
      layerId: opts.layerId,
      shape: opts.shape,
      x: cand.x,
      y: cand.y,
      width: opts.width,
      height: opts.height,
      rotationDeg: rot,
      roofColor: opts.roofColor,
      wallColor: opts.wallColor,
      ...(opts.renderStyle ? { renderStyle: opts.renderStyle } : {}),
      districtTag: 'landmark'
    });
  }
  return null;
}

/**
 * Generates a complete procedural fantasy city (waterfront terrain, organic or grid street
 * network with river bridges, waterfront quays, fortified walls anchored to shores, validated
 * plazas & monuments, zoned building districts, and Italian cartographic labels).
 */
export function generateProceduralCity(
  doc: MapDocument,
  options: CityGeneratorOptions,
  themeOverride?: MapTheme
): { terrain: TerrainBuffers; objects: MapObject[]; theme: MapTheme } {
  const activeTheme = themeOverride ?? doc.theme;
  const seed = (Math.floor(options.seed) || 1) >>> 0;
  const rng = createSeededRng(seed);

  const sizeFactor = clampNumber(options.citySizePercent / 100, 0.4, 0.95);
  const densityFactor = clampNumber(options.densityPercent / 100, 0.35, 1.0);

  const widthPx = doc.terrain.widthPx;
  const heightPx = doc.terrain.heightPx;
  const totalCells = widthPx * heightPx;
  const mask = new Uint8Array(totalCells);
  const height = new Uint8Array(totalCells);
  const cover = new Uint8Array(totalCells);

  const riverParams = buildRiverGeomParams(rng);
  const harborParams = buildHarborGeomParams(rng);
  carveWaterChannel(
    mask,
    height,
    cover,
    widthPx,
    heightPx,
    options.waterfront,
    seed,
    riverParams,
    harborParams
  );

  const terrain: TerrainBuffers = {
    widthPx,
    heightPx,
    mask,
    height,
    cover
  };

  const docW = doc.manifest.space.width;
  const docH = doc.manifest.space.height;
  const cityPalette = getCityThemePalette(activeTheme);
  const renderStyleOverride: BuildingRenderStyle | undefined =
    options.preset === 'ink-cadastre' && cityPalette.renderStyle !== 'ink-plan'
      ? 'ink-plan'
      : undefined;

  const layerVec = resolveObjectLayerId(
    { type: 'path', layerId: DEFAULT_LAYER_VECTORS_ID },
    doc.manifest.layers
  );
  const layerBldg = resolveObjectLayerId(
    { type: 'building', layerId: DEFAULT_LAYER_BUILDINGS_ID },
    doc.manifest.layers
  );
  const layerLabels = resolveObjectLayerId(
    { type: 'label', layerId: DEFAULT_LAYER_LABELS_ID },
    doc.manifest.layers
  );

  const rawCenterX = docW * (0.47 + (rng() - 0.5) * 0.08);
  const rawCenterY =
    options.waterfront === 'harbor'
      ? docH * 0.42
      : options.waterfront === 'river'
        ? docH * 0.44
        : docH * 0.48;
  const coreRadiusX = docW * 0.34 * sizeFactor;
  const coreRadiusY = docH * 0.32 * sizeFactor;

  const virtualDoc: MapDocument = {
    ...doc,
    terrain,
    theme: activeTheme,
    manifest: {
      ...doc.manifest,
      objects: []
    }
  };

  const hubPt = findDryLandPoint(virtualDoc, rawCenterX, rawCenterY);
  const centerX = hubPt.x;
  const centerY = hubPt.y;

  // 1. Plazas (Main Market / Forum + Waterfront Quay Plaza if water exists)
  const mainPlazaSize = clampNumber(Math.min(docW, docH) * 0.068, 72, 118);
  const plazaRot = options.preset === 'imperial-grid' ? 0 : Math.round((rng() - 0.5) * 24);
  const mainPlaza = createPlazaObject({
    layerId: layerVec,
    shape: options.preset === 'imperial-grid' ? 'octagon' : 'rect',
    x: centerX,
    y: centerY,
    width: mainPlazaSize,
    height: options.preset === 'imperial-grid' ? mainPlazaSize : mainPlazaSize * 0.78,
    rotationDeg: plazaRot,
    fillColor: cityPalette.plazaFill,
    borderColor: cityPalette.streetBorder,
    centerpiece:
      options.preset === 'imperial-grid'
        ? 'obelisk'
        : options.preset === 'harbor-canals'
          ? 'market-stalls'
          : 'fountain'
  });
  virtualDoc.manifest.objects.push(mainPlaza);

  let quayPlaza: ReturnType<typeof createPlazaObject> | null = null;
  if (options.waterfront === 'harbor' || options.waterfront === 'river') {
    const targetShoreX =
      options.waterfront === 'harbor'
        ? docW * harborParams.bayCenterX
        : centerX + (rng() - 0.5) * coreRadiusX * 0.35;
    const shoreSpot = findWaterfrontPointOnLand(
      virtualDoc,
      targetShoreX,
      centerY + 40,
      docH - 60
    );
    if (shoreSpot) {
      quayPlaza = createPlazaObject({
        layerId: layerVec,
        shape: 'rect',
        x: shoreSpot.x,
        y: shoreSpot.y,
        width: mainPlazaSize * 1.12,
        height: mainPlazaSize * 0.52,
        rotationDeg: Math.round(shoreSpot.shoreAngleDeg),
        fillColor: cityPalette.plazaFill,
        borderColor: cityPalette.streetBorder,
        centerpiece: 'market-stalls'
      });
      virtualDoc.manifest.objects.push(quayPlaza);
    }
  }

  // 2. Navigable canals in harbor mode (flowing smoothly into the harbor basin)
  if (options.waterfront === 'harbor') {
    const c1x = docW * (harborParams.bayCenterX - 0.14);
    const c2x = docW * (harborParams.bayCenterX + 0.15);
    const canalLeft = createPathObject({
      layerId: layerVec,
      kind: 'canal',
      points: [
        c1x - 30,
        docH * 0.22,
        c1x - 10,
        docH * 0.46,
        c1x + 28,
        docH * 0.76
      ],
      strokeWidthDoc: 15,
      color: cityPalette.canalWater,
      theme: activeTheme,
      smooth: true
    });
    const canalRight = createPathObject({
      layerId: layerVec,
      kind: 'canal',
      points: [
        c2x + 24,
        docH * 0.24,
        c2x + 4,
        docH * 0.48,
        c2x - 22,
        docH * 0.78
      ],
      strokeWidthDoc: 15,
      color: cityPalette.canalWater,
      theme: activeTheme,
      smooth: true
    });
    virtualDoc.manifest.objects.push(canalLeft, canalRight);
  }

  // 3. Street Network tailored to preset (organic for medieval/harbor/cadastre, orthogonal for imperial)
  const gridRect = {
    x: clampNumber(centerX - coreRadiusX, 24, docW - 120),
    y: clampNumber(centerY - coreRadiusY, 24, docH - 120),
    width: Math.min(coreRadiusX * 2, docW - 48),
    height: Math.min(coreRadiusY * 2, docH - 48)
  };
  const gridStyle = options.preset === 'imperial-grid' ? 'orthogonal' : 'organic';
  const gridPaths = generateStreetGridInRect(virtualDoc, gridRect, {
    style: gridStyle,
    spacingDoc: options.preset === 'imperial-grid' ? 104 : 114,
    angleDeg: plazaRot,
    autoFillBuildings: false,
    districtPreset: 'residential',
    density: densityFactor,
    buildingScale: 1,
    irregularity: 0.35,
    ...(renderStyleOverride ? { renderStyle: renderStyleOverride } : {}),
    vectorLayerId: layerVec,
    buildingsLayerId: layerBldg,
    seed
  });
  virtualDoc.manifest.objects.push(...gridPaths);

  // Waterfront quay road tracing the actual harbor or river bank
  if (options.waterfront !== 'none') {
    const quayPts = traceShorelineQuayRoad(
      virtualDoc,
      Math.max(40, centerX - coreRadiusX * 0.92),
      Math.min(docW - 40, centerX + coreRadiusX * 0.92),
      centerY + 24,
      docH - 40,
      24
    );
    if (quayPts.length >= 4) {
      virtualDoc.manifest.objects.push(
        createPathObject({
          layerId: layerVec,
          kind: 'road',
          points: quayPts,
          strokeWidthDoc: 10,
          color: cityPalette.streetFill,
          theme: activeTheme,
          smooth: true
        })
      );
    }
  }

  // Outward regional highways & river bridges so gates and bridges connect cleanly
  const highwayAngles =
    options.preset === 'imperial-grid'
      ? [plazaRot, plazaRot + 90, plazaRot + 180, plazaRot + 270]
      : [18 + (rng() - 0.5) * 20, 148 + (rng() - 0.5) * 22, 212 + (rng() - 0.5) * 22, 326 + (rng() - 0.5) * 22];

  for (const deg of highwayAngles) {
    const rad = (deg * Math.PI) / 180;
    const dirX = Math.cos(rad);
    const dirY = Math.sin(rad);
    if (options.waterfront === 'harbor' && dirY > 0.38) continue;

    const r0 = mainPlazaSize * 0.44;
    const r1 = Math.min(docW, docH) * 0.47;
    const midBend = options.preset === 'imperial-grid' ? 0 : (rng() - 0.5) * 58;
    const endBend = options.preset === 'imperial-grid' ? 0 : (rng() - 0.5) * 72;
    const px0 = clampNumber(centerX + dirX * r0, 16, docW - 16);
    const py0 = clampNumber(centerY + dirY * r0, 16, docH - 16);
    const pxMid = clampNumber(
      centerX + dirX * (r0 + r1) * 0.52 - dirY * midBend,
      16,
      docW - 16
    );
    const pyMid = clampNumber(
      centerY + dirY * (r0 + r1) * 0.52 + dirX * midBend,
      16,
      docH - 16
    );
    const px1 = clampNumber(centerX + dirX * r1 - dirY * endBend, 16, docW - 16);
    const py1 = clampNumber(centerY + dirY * r1 + dirX * endBend, 16, docH - 16);

    // Stop highway cleanly before entering open harbor sea
    let endX = px1;
    let endY = py1;
    if (options.waterfront === 'harbor' && !sampleLandMaskAtDoc(virtualDoc, endX, endY)) {
      for (let t = 0.92; t >= 0.2; t -= 0.06) {
        const tx = px0 + (px1 - px0) * t;
        const ty = py0 + (py1 - py0) * t;
        if (sampleLandMaskAtDoc(virtualDoc, tx, ty)) {
          endX = tx;
          endY = ty;
          break;
        }
      }
    }

    if (Math.hypot(endX - px0, endY - py0) >= 48) {
      virtualDoc.manifest.objects.push(
        createPathObject({
          layerId: layerVec,
          kind: 'avenue',
          points: [px0, py0, pxMid, pyMid, endX, endY],
          strokeWidthDoc: 15,
          color: cityPalette.streetFill,
          theme: activeTheme,
          smooth: options.preset !== 'imperial-grid'
        })
      );
    }
  }

  // 4. Organic Fortified Perimeter Wall anchored strictly to dry land / shores
  if (options.hasWalls) {
    const wallVertices: number[] = [];
    const wallSides = options.preset === 'imperial-grid' ? 4 : 9;
    const startAngle = options.preset === 'imperial-grid' ? (plazaRot * Math.PI) / 180 + Math.PI * 0.25 : 0;
    const wallRx = coreRadiusX * 0.94;
    const wallRy = coreRadiusY * 0.92;
    const isHarbor = options.waterfront === 'harbor';
    const rawWallPts: Array<{ x: number; y: number }> = [];

    for (let i = 0; i < wallSides; i += 1) {
      const theta = startAngle + (Math.PI * 2 * i) / wallSides;
      const jitterR = options.preset === 'imperial-grid' ? 1 : 0.90 + rng() * 0.18;
      const wx = clampNumber(centerX + Math.cos(theta) * wallRx * jitterR, 28, docW - 28);
      const wy = clampNumber(centerY + Math.sin(theta) * wallRy * jitterR, 28, docH - 28);
      rawWallPts.push({ x: wx, y: wy });
    }

    // Pull any vertex that falls into water back inland onto the shore so walls never float in sea/river
    const dryWallPts: Array<{ x: number; y: number }> = [];
    for (const pt of rawWallPts) {
      if (sampleLandMaskAtDoc(virtualDoc, pt.x, pt.y)) {
        dryWallPts.push(pt);
      } else if (!isHarbor) {
        // Pull towards center until on shore
        let pulled: { x: number; y: number } | null = null;
        for (let t = 0.85; t >= 0.25; t -= 0.08) {
          const px = centerX + (pt.x - centerX) * t;
          const py = centerY + (pt.y - centerY) * t;
          if (sampleLandMaskAtDoc(virtualDoc, px, py)) {
            pulled = { x: px, y: py };
            break;
          }
        }
        if (pulled) dryWallPts.push(pulled);
      }
    }

    if (dryWallPts.length >= 3) {
      for (const pt of dryWallPts) {
        wallVertices.push(pt.x, pt.y);
      }
      const wallObjects = buildSmartCityWallObjects(virtualDoc, wallVertices, {
        strokeWidthDoc: options.preset === 'imperial-grid' ? 15 : 13,
        towerSpacingDoc: 112,
        autoTowers: true,
        autoGates: true,
        wallStyle: options.preset === 'imperial-grid' ? 'bastion' : 'stone',
        towerShape: options.preset === 'imperial-grid' ? 'square' : 'round',
        wallClosed: !isHarbor,
        vectorLayerId: layerVec,
        buildingsLayerId: layerBldg,
        ...(renderStyleOverride ? { renderStyle: renderStyleOverride } : {})
      });
      virtualDoc.manifest.objects.push(...wallObjects);
    }
  }

  // 5. Validated Monumental Landmarks (Cathedral, Noble Palace Courtyard, Covered Market)
  const cathedral = tryPlaceValidatedMonument(virtualDoc, {
    layerId: layerBldg,
    shape: 'cathedral',
    width: 66,
    height: 42,
    roofColor: pickDeterministicRoofColor(activeTheme, 0),
    wallColor: cityPalette.wallStone,
    renderStyle: renderStyleOverride,
    candidates: [
      { x: centerX - mainPlazaSize * 1.12, y: centerY - mainPlazaSize * 0.28 },
      { x: centerX - mainPlazaSize * 1.18, y: centerY + mainPlazaSize * 0.35 },
      { x: centerX - mainPlazaSize * 0.85, y: centerY - mainPlazaSize * 0.95 },
      { x: centerX + mainPlazaSize * 1.15, y: centerY - mainPlazaSize * 0.42 }
    ]
  });
  if (cathedral) virtualDoc.manifest.objects.push(cathedral);

  const marketHall = tryPlaceValidatedMonument(virtualDoc, {
    layerId: layerBldg,
    shape: 'market',
    width: 56,
    height: 34,
    roofColor: pickDeterministicRoofColor(activeTheme, 1),
    wallColor: cityPalette.wallStone,
    renderStyle: renderStyleOverride,
    candidates: [
      { x: centerX + mainPlazaSize * 1.08, y: centerY + 10 },
      { x: centerX + mainPlazaSize * 0.95, y: centerY - mainPlazaSize * 0.82 },
      { x: centerX - mainPlazaSize * 0.2, y: centerY + mainPlazaSize * 1.05 }
    ]
  });
  if (marketHall) virtualDoc.manifest.objects.push(marketHall);

  const citadelPalace = tryPlaceValidatedMonument(virtualDoc, {
    layerId: layerBldg,
    shape: 'courtyard',
    width: 64,
    height: 52,
    roofColor: pickDeterministicRoofColor(activeTheme, 2),
    wallColor: cityPalette.wallStone,
    renderStyle: renderStyleOverride,
    candidates: [
      { x: centerX + 12, y: centerY - mainPlazaSize * 1.12 },
      { x: centerX - mainPlazaSize * 0.72, y: centerY - coreRadiusY * 0.48 },
      { x: centerX + mainPlazaSize * 0.88, y: centerY - coreRadiusY * 0.42 }
    ]
  });
  if (citadelPalace) virtualDoc.manifest.objects.push(citadelPalace);

  // 6. Zoned Urban Districts (Harbor Docks, Market Core, Noble Quarter, Residential/Slums)
  const zoneBuckets: Record<
    'harbor-docks' | 'market-quarter' | 'noble-manors' | 'residential' | 'dense-slums',
    Array<{ x: number; y: number }>
  > = {
    'harbor-docks': [],
    'market-quarter': [],
    'noble-manors': [],
    residential: [],
    'dense-slums': []
  };

  const stepY = 72;
  for (let y = centerY - coreRadiusY * 0.88; y <= centerY + coreRadiusY * 0.88; y += stepY) {
    const x0 = centerX - coreRadiusX * 0.88;
    const x1 = centerX + coreRadiusX * 0.88;
    for (let s = 0; s <= 5; s += 1) {
      const px = x0 + ((x1 - x0) * s) / 5;
      const normDist = Math.hypot((px - centerX) / (coreRadiusX * 0.94), (y - centerY) / (coreRadiusY * 0.94));
      if (normDist > 1.0) continue;
      if (!sampleLandMaskAtDoc(virtualDoc, px, y)) continue;

      const distToCenter = Math.hypot(px - centerX, y - centerY);
      const coastProbe =
        options.waterfront !== 'none' ? probeCoastlineAtDoc(virtualDoc, px, y, 56) : { nearWater: false };

      if (coastProbe.nearWater && options.waterfront !== 'none') {
        zoneBuckets['harbor-docks'].push({ x: px, y });
      } else if (distToCenter < mainPlazaSize * 1.65) {
        zoneBuckets['market-quarter'].push({ x: px, y });
      } else if (y < centerY - coreRadiusY * 0.25 && normDist < 0.75) {
        zoneBuckets['noble-manors'].push({ x: px, y });
      } else if (options.preset === 'imperial-grid') {
        zoneBuckets.residential.push({ x: px, y });
      } else {
        zoneBuckets[normDist < 0.65 ? 'dense-slums' : 'residential'].push({ x: px, y });
      }
    }
  }

  const zoneOrder: ReadonlyArray<keyof typeof zoneBuckets> = [
    'market-quarter',
    'noble-manors',
    'harbor-docks',
    'residential',
    'dense-slums'
  ];

  for (let zIdx = 0; zIdx < zoneOrder.length; zIdx += 1) {
    const presetKey = zoneOrder[zIdx];
    const pts = zoneBuckets[presetKey];
    if (pts.length === 0) continue;
    const bldgs = generateDistrictBuildingsAlongStroke(virtualDoc, pts, {
      diameterDoc: 118,
      density: densityFactor,
      buildingScale: options.preset === 'medieval-town' ? 0.95 : 1.0,
      irregularity: options.preset === 'imperial-grid' ? 0.12 : 0.34,
      preset: presetKey,
      ...(renderStyleOverride ? { renderStyle: renderStyleOverride } : {}),
      layerId: layerBldg,
      seed: seed + 77 + zIdx * 31
    });
    virtualDoc.manifest.objects.push(...bldgs);
  }

  // 7. Cartographic City Labels in Italian anchored to real placed features
  const labelColor = getDefaultLabelColor(activeTheme);
  const titleFont = activeTheme.fonts.defaultFontId;
  const subFont = activeTheme.fonts.presets['spectral-italic']
    ? 'spectral-italic'
    : titleFont;

  const labels: Array<{ text: string; x: number; y: number; scale: number; italic?: boolean }> = [
    {
      text: options.preset === 'imperial-grid' ? 'Foro Imperiale' : 'Piazza del Mercato',
      x: mainPlaza.x - 58,
      y: mainPlaza.y + mainPlaza.height * 0.5 + 8,
      scale: 0.95
    },
    {
      text: options.preset === 'imperial-grid' ? 'Quartiere dei Patrizi' : 'Borgo Vecchio',
      x: centerX - coreRadiusX * 0.54,
      y: centerY - coreRadiusY * 0.58,
      scale: 0.86
    }
  ];

  if (cathedral) {
    labels.push({
      text: 'Cattedrale',
      x: cathedral.x - 34,
      y: cathedral.y + cathedral.height * 0.5 + 8,
      scale: 0.82
    });
  }

  if (quayPlaza) {
    labels.push({
      text: options.waterfront === 'harbor' ? 'Darsena del Porto' : 'Riva del Fiume',
      x: quayPlaza.x - 48,
      y: quayPlaza.y + quayPlaza.height * 0.5 + 10,
      scale: 0.88,
      italic: true
    });
  } else {
    labels.push({
      text: 'Quartiere degli Artigiani',
      x: centerX + coreRadiusX * 0.14,
      y: centerY + coreRadiusY * 0.44,
      scale: 0.86
    });
  }

  for (const item of labels) {
    virtualDoc.manifest.objects.push(
      createLabelObject(
        item.text,
        clampNumber(item.x, 24, docW - 140),
        clampNumber(item.y, 20, docH - 42),
        activeTheme,
        undefined,
        {
          layerId: layerLabels,
          fontId: item.italic ? subFont : titleFont,
          scale: item.scale,
          color: labelColor
        }
      )
    );
  }

  return {
    terrain,
    objects: virtualDoc.manifest.objects,
    theme: activeTheme
  };
}

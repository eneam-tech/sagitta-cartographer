import { DirtyRectPx } from '../model/commands';
import {
  COVER_BRICK,
  COVER_FIELDS,
  COVER_FOREST,
  COVER_LAVA,
  COVER_MEADOW,
  COVER_NATURAL,
  COVER_ROCK,
  COVER_SAND,
  COVER_SNOW,
  COVER_SWAMP,
  MapDocument
} from '../model/document';
import { MapTheme } from '../theme/theme';
import {
  BiomeWeights,
  EdtScratch,
  LAND_MASK_THRESHOLD,
  clampRectToBounds,
  classifyLandWeightsInto,
  computeCliffFactor,
  computeGradientStepPx,
  computeLocalDistanceFieldInto,
  createEdtScratch,
  expandAndClampRect,
  smoothstepRange
} from './classifier';
import { cellJitter, hash2DBipolar, hash2D, hash2DFloat, valueNoise2D } from './noise';
import { ITerrainRenderer } from './types';

const CHUNK_SIZE_PX = 256;
const TREE_CELL_DOC = 8.4;
const MAX_TREE_FOOTPRINT_DOC = 9.0;
const FIELD_CELL_DOC = 28;
const COVER_FEATHER_DOC = 5.5;

interface RgbColor {
  r: number;
  g: number;
  b: number;
}

interface FieldShadeOut {
  r: number;
  g: number;
  b: number;
  alpha: number;
}

interface ElevationLut {
  low: Float32Array;
  plain: Float32Array;
  hill: Float32Array;
  mountain: Float32Array;
  inlandR: Float32Array;
  inlandG: Float32Array;
  inlandB: Float32Array;
}

function buildElevationLut(
  theme: MapTheme,
  palette: ParsedThemePalette,
  out: ElevationLut
): void {
  const weights: BiomeWeights = { sea: 0, beach: 0, plain: 0, hill: 0, mountain: 0 };
  const farDist = theme.elevation.beachMaxCoastDistDoc + 100;

  for (let h = 0; h < 256; h += 1) {
    // Inland (coastalFactor === 0)
    classifyLandWeightsInto(h, farDist, theme, weights);
    const inlandPlain = weights.plain;
    const hillW = weights.hill;
    const mtnW = weights.mountain;

    // Coastal (coastalFactor === 1)
    classifyLandWeightsInto(h, 0, theme, weights);
    const lowW = weights.beach;

    out.low[h] = lowW;
    out.plain[h] = Math.max(0, inlandPlain - lowW);
    out.hill[h] = hillW;
    out.mountain[h] = mtnW;

    out.inlandR[h] =
      palette.land.r * inlandPlain + palette.hill.r * hillW + palette.mountain.r * mtnW;
    out.inlandG[h] =
      palette.land.g * inlandPlain + palette.hill.g * hillW + palette.mountain.g * mtnW;
    out.inlandB[h] =
      palette.land.b * inlandPlain + palette.hill.b * hillW + palette.mountain.b * mtnW;
  }
}

interface ParsedThemePalette {
  sea: RgbColor;
  seaShallow: RgbColor;
  seaBathymetry: RgbColor;
  beach: RgbColor;
  land: RgbColor;
  hill: RgbColor;
  mountain: RgbColor;
  mountainCrest: RgbColor;
  ink: RgbColor;
  forest: RgbColor;
  forestShadow: RgbColor;
  fields: RgbColor;
  fieldsFurrow: RgbColor;
  stone: RgbColor;
  sand: RgbColor;
  sandShadow: RgbColor;
  brick: RgbColor;
  brickMortar: RgbColor;
  snow: RgbColor;
  snowShadow: RgbColor;
  swamp: RgbColor;
  swampWater: RgbColor;
  rock: RgbColor;
  rockShadow: RgbColor;
  meadow: RgbColor;
  meadowAccent: RgbColor;
  lava: RgbColor;
  lavaGlow: RgbColor;
}

function parseHexRgb(hex: string): RgbColor {
  const clean = hex.startsWith('#') ? hex.slice(1) : hex;
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16) || 0;
    const g = parseInt(clean[1] + clean[1], 16) || 0;
    const b = parseInt(clean[2] + clean[2], 16) || 0;
    return { r, g, b };
  }
  const n = parseInt(clean.slice(0, 6), 16);
  if (!Number.isFinite(n)) {
    return { r: 0, g: 0, b: 0 };
  }
  return {
    r: (n >> 16) & 0xff,
    g: (n >> 8) & 0xff,
    b: n & 0xff
  };
}

function parsePalette(theme: MapTheme): ParsedThemePalette {
  const c = theme.colors;
  return {
    sea: parseHexRgb(c.sea),
    seaShallow: parseHexRgb(c.seaShallow),
    seaBathymetry: parseHexRgb(c.seaBathymetry),
    beach: parseHexRgb(c.beach),
    land: parseHexRgb(c.land),
    hill: parseHexRgb(c.hill),
    mountain: parseHexRgb(c.mountain),
    mountainCrest: parseHexRgb(c.mountainCrest),
    ink: parseHexRgb(c.ink),
    forest: parseHexRgb(c.forest),
    forestShadow: parseHexRgb(c.forestShadow),
    fields: parseHexRgb(c.fields),
    fieldsFurrow: parseHexRgb(c.fieldsFurrow),
    stone: parseHexRgb(c.stone),
    sand: parseHexRgb(c.sand),
    sandShadow: parseHexRgb(c.sandShadow),
    brick: parseHexRgb(c.brick),
    brickMortar: parseHexRgb(c.brickMortar),
    snow: parseHexRgb(c.snow),
    snowShadow: parseHexRgb(c.snowShadow),
    swamp: parseHexRgb(c.swamp),
    swampWater: parseHexRgb(c.swampWater),
    rock: parseHexRgb(c.rock),
    rockShadow: parseHexRgb(c.rockShadow),
    meadow: parseHexRgb(c.meadow),
    meadowAccent: parseHexRgb(c.meadowAccent),
    lava: parseHexRgb(c.lava),
    lavaGlow: parseHexRgb(c.lavaGlow)
  };
}

function clampByte(v: number): number {
  if (v <= 0) return 0;
  if (v >= 255) return 255;
  return v | 0;
}

function buildThemeSignature(theme: MapTheme): string {
  const c = theme.colors;
  const e = theme.elevation;
  return [
    theme.id,
    theme.version,
    theme.mode,
    c.sea,
    c.seaShallow,
    c.seaBathymetry,
    c.beach,
    c.land,
    c.hill,
    c.mountain,
    c.mountainCrest,
    c.ink,
    c.forest,
    c.forestShadow,
    c.fields,
    c.fieldsFurrow,
    c.stone,
    c.sand,
    c.sandShadow,
    c.brick,
    c.brickMortar,
    c.snow,
    c.snowShadow,
    c.swamp,
    c.swampWater,
    c.rock,
    c.rockShadow,
    c.meadow,
    c.meadowAccent,
    c.lava,
    c.lavaGlow,
    theme.coast.strokeWidthDoc,
    theme.coast.bathymetryOffsetDoc,
    e.beachMaxHeight,
    e.beachMaxCoastDistDoc,
    e.plainMaxHeight,
    e.hillMaxHeight,
    e.mountainMaxHeight,
    e.blendWidth
  ].join('|');
}

/**
 * Bitmask flags indicating which terrain buffer layers changed in a dirty rect,
 * enabling tighter output padding in `renderRegion` while staying bit-identical to `renderFull`.
 */
export const TERRAIN_DIRTY_MASK = 1;
export const TERRAIN_DIRTY_HEIGHT = 2;
export const TERRAIN_DIRTY_COVER = 4;
export const TERRAIN_DIRTY_FOREST = 8;
export const TERRAIN_DIRTY_ALL =
  TERRAIN_DIRTY_MASK | TERRAIN_DIRTY_HEIGHT | TERRAIN_DIRTY_COVER | TERRAIN_DIRTY_FOREST;

/**
 * Deterministic incremental terrain raster renderer.
 * Always keeps an RGBA Uint8ClampedArray available in Node/Vitest and browsers,
 * maintains an on-demand 256x256 HTMLCanvasElement tile grid for low-latency
 * interactive drawing, and lazily blits dirty tiles onto the full canvas on `getCanvas()`.
 */
export class TerrainRenderer implements ITerrainRenderer {
  private widthPx = 0;
  private heightPx = 0;
  private rgba: Uint8ClampedArray = new Uint8ClampedArray(0);
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;

  private tilesX = 0;
  private tilesY = 0;
  private tileCanvases: (HTMLCanvasElement | null)[] = [];
  private tileCtxs: (CanvasRenderingContext2D | null)[] = [];
  private tileNeedsSync: Uint8Array = new Uint8Array(0);
  private dirtyFullTiles: Uint8Array = new Uint8Array(0);
  private fullCanvasDirty = false;
  private tileImageData: ImageData | null = null;

  private renderedDocId: string | null = null;
  private renderedTerrainVersion = -1;
  private renderedThemeKey = '';

  private edtScratch: EdtScratch = createEdtScratch(CHUNK_SIZE_PX + 128);
  private distWaterBuf: Float32Array = new Float32Array(0);
  private distLandBuf: Float32Array = new Float32Array(0);
  private readonly tmpWeights: BiomeWeights = {
    sea: 0,
    beach: 0,
    plain: 0,
    hill: 0,
    mountain: 0
  };
  private readonly tmpFieldOut: FieldShadeOut = { r: 0, g: 0, b: 0, alpha: 0 };
  private readonly tmpPlainRgb: RgbColor = { r: 0, g: 0, b: 0 };
  private readonly elevLut: ElevationLut = {
    low: new Float32Array(256),
    plain: new Float32Array(256),
    hill: new Float32Array(256),
    mountain: new Float32Array(256),
    inlandR: new Float32Array(256),
    inlandG: new Float32Array(256),
    inlandB: new Float32Array(256)
  };
  private disposed = false;

  /**
   * Returns true if this renderer's RGBA buffer and tile caches match the given
   * document dimensions, ID, terrainVersion, and theme terrain parameters.
   */
  matchesDocument(doc: MapDocument): boolean {
    if (this.disposed) return false;
    if (this.widthPx <= 0 || this.heightPx <= 0) return false;
    if (doc.terrain.widthPx !== this.widthPx || doc.terrain.heightPx !== this.heightPx) {
      return false;
    }
    if (this.renderedDocId !== doc.manifest.id) {
      return false;
    }
    if (this.renderedTerrainVersion !== doc.terrainVersion) {
      return false;
    }
    return this.renderedThemeKey === buildThemeSignature(doc.theme);
  }

  /**
   * Marks the current document's incremented `terrainVersion` as synchronized
   * without re-rasterizing already rendered stroke tiles.
   */
  syncTerrainVersion(doc: MapDocument): void {
    if (this.disposed) return;
    if (
      this.renderedDocId === doc.manifest.id &&
      this.widthPx === doc.terrain.widthPx &&
      this.heightPx === doc.terrain.heightPx
    ) {
      this.renderedTerrainVersion = doc.terrainVersion;
    }
  }

  /**
   * Draws only the 256x256 tiles intersecting `visibleDocRect` (or all tiles if
   * omitted) directly into `ctx` mapped onto `docSpace`, avoiding monolithic
   * full-canvas texture uploads during interactive strokes.
   */
  drawToCanvasContext(
    ctx: CanvasRenderingContext2D,
    docSpace: { width: number; height: number },
    visibleDocRect?: { x: number; y: number; width: number; height: number }
  ): void {
    if (
      this.disposed ||
      this.widthPx <= 0 ||
      this.heightPx <= 0 ||
      this.tilesX <= 0 ||
      this.tilesY <= 0 ||
      typeof document === 'undefined'
    ) {
      return;
    }

    if (
      !Number.isFinite(docSpace.width) ||
      !Number.isFinite(docSpace.height) ||
      docSpace.width <= 0 ||
      docSpace.height <= 0
    ) {
      return;
    }

    const scaleX = docSpace.width / this.widthPx;
    const scaleY = docSpace.height / this.heightPx;

    let tx0 = 0;
    let ty0 = 0;
    let tx1 = this.tilesX - 1;
    let ty1 = this.tilesY - 1;

    if (visibleDocRect) {
      if (
        !Number.isFinite(visibleDocRect.x) ||
        !Number.isFinite(visibleDocRect.y) ||
        !Number.isFinite(visibleDocRect.width) ||
        !Number.isFinite(visibleDocRect.height) ||
        visibleDocRect.width <= 0 ||
        visibleDocRect.height <= 0
      ) {
        return;
      }

      const visMinX = Math.max(0, Math.floor(visibleDocRect.x / scaleX));
      const visMinY = Math.max(0, Math.floor(visibleDocRect.y / scaleY));
      const visMaxX = Math.min(
        this.widthPx,
        Math.ceil((visibleDocRect.x + visibleDocRect.width) / scaleX)
      );
      const visMaxY = Math.min(
        this.heightPx,
        Math.ceil((visibleDocRect.y + visibleDocRect.height) / scaleY)
      );

      if (visMaxX <= visMinX || visMaxY <= visMinY) {
        return;
      }

      tx0 = Math.floor(visMinX / CHUNK_SIZE_PX);
      tx1 = Math.floor((visMaxX - 1) / CHUNK_SIZE_PX);
      ty0 = Math.floor(visMinY / CHUNK_SIZE_PX);
      ty1 = Math.floor((visMaxY - 1) / CHUNK_SIZE_PX);
    }

    let seamPadDocX = 0;
    let seamPadDocY = 0;
    const maybeTransform = (ctx as { getTransform?: () => { a: number; b: number; c: number; d: number } }).getTransform;
    if (typeof maybeTransform === 'function') {
      const m = maybeTransform.call(ctx);
      const pxPerDocX = Math.hypot(m.a, m.b);
      const pxPerDocY = Math.hypot(m.c, m.d);
      if (pxPerDocX > 0 && (Math.abs(pxPerDocX - 1) > 1e-3 || pxPerDocX < 2)) {
        seamPadDocX = Math.min(CHUNK_SIZE_PX * scaleX * 0.04, 0.75 / pxPerDocX);
      }
      if (pxPerDocY > 0 && (Math.abs(pxPerDocY - 1) > 1e-3 || pxPerDocY < 2)) {
        seamPadDocY = Math.min(CHUNK_SIZE_PX * scaleY * 0.04, 0.75 / pxPerDocY);
      }
    }

    for (let ty = ty0; ty <= ty1; ty += 1) {
      const tileY = ty * CHUNK_SIZE_PX;
      const tileH = Math.min(CHUNK_SIZE_PX, this.heightPx - tileY);
      const dy = tileY * scaleY;
      const dh = (tileY + tileH) * scaleY - dy + (ty < this.tilesY - 1 ? seamPadDocY : 0);

      for (let tx = tx0; tx <= tx1; tx += 1) {
        const tileX = tx * CHUNK_SIZE_PX;
        const tileW = Math.min(CHUNK_SIZE_PX, this.widthPx - tileX);
        const tileCanvas = this.ensureTileSynced(tx, ty, tileX, tileY, tileW, tileH);
        if (!tileCanvas) continue;

        const dx = tileX * scaleX;
        const dw = (tileX + tileW) * scaleX - dx + (tx < this.tilesX - 1 ? seamPadDocX : 0);
        ctx.drawImage(tileCanvas, dx, dy, dw, dh);
      }
    }
  }

  /**
   * Lazily synchronizes only dirty tiles onto the monolithic offscreen canvas
   * (used for PDF export / fallback) and returns it, or null without DOM.
   */
  getCanvas(): HTMLCanvasElement | null {
    if (
      this.disposed ||
      this.widthPx <= 0 ||
      this.heightPx <= 0 ||
      typeof document === 'undefined'
    ) {
      return null;
    }

    if (!this.canvas) {
      this.canvas = document.createElement('canvas');
      this.canvas.width = this.widthPx;
      this.canvas.height = this.heightPx;
      this.ctx = this.canvas.getContext('2d');
      this.dirtyFullTiles.fill(1);
      this.fullCanvasDirty = true;
    } else if (this.canvas.width !== this.widthPx || this.canvas.height !== this.heightPx) {
      this.canvas.width = this.widthPx;
      this.canvas.height = this.heightPx;
      this.ctx = this.canvas.getContext('2d');
      this.dirtyFullTiles.fill(1);
      this.fullCanvasDirty = true;
    }

    if (this.fullCanvasDirty && this.ctx) {
      for (let ty = 0; ty < this.tilesY; ty += 1) {
        const tileY = ty * CHUNK_SIZE_PX;
        const tileH = Math.min(CHUNK_SIZE_PX, this.heightPx - tileY);
        const rowOff = ty * this.tilesX;

        for (let tx = 0; tx < this.tilesX; tx += 1) {
          const idx = rowOff + tx;
          if (this.dirtyFullTiles[idx] === 0) continue;
          const tileX = tx * CHUNK_SIZE_PX;
          const tileW = Math.min(CHUNK_SIZE_PX, this.widthPx - tileX);
          this.putRgbaSubrect(this.ctx, tileX, tileY, tileW, tileH, tileX, tileY);
          this.dirtyFullTiles[idx] = 0;
        }
      }
      this.fullCanvasDirty = false;
    }

    return this.canvas;
  }

  getPixelData(): { width: number; height: number; rgba: Uint8ClampedArray } {
    return {
      width: this.widthPx,
      height: this.heightPx,
      rgba: this.rgba
    };
  }

  dispose(): void {
    this.disposed = true;
    this.disposeTileCanvases();
    this.disposeFullCanvas();
    this.tileImageData = null;
    this.rgba = new Uint8ClampedArray(0);
    this.distWaterBuf = new Float32Array(0);
    this.distLandBuf = new Float32Array(0);
    this.edtScratch = {
      v: new Int32Array(0),
      z: new Float32Array(0),
      rowIn: new Float32Array(0),
      sqDist: new Float32Array(0)
    };
    this.widthPx = 0;
    this.heightPx = 0;
    this.renderedDocId = null;
    this.renderedTerrainVersion = -1;
    this.renderedThemeKey = '';
  }

  renderFull(doc: MapDocument): void {
    if (this.disposed) return;

    const { widthPx, heightPx, mask } = doc.terrain;
    if (widthPx <= 0 || heightPx <= 0) return;
    this.ensureBackingBuffers(widthPx, heightPx);

    const palette = parsePalette(doc.theme);

    // Fast path for empty sea document
    let hasLandAny = false;
    for (let i = 0, len = mask.length; i < len; i += 1) {
      if (mask[i] > 0) {
        hasLandAny = true;
        break;
      }
    }

    if (!hasLandAny) {
      this.fillSeaRect(doc, { x: 0, y: 0, width: widthPx, height: heightPx }, palette.sea);
      this.markAllTilesDirty();
      this.markDocumentRendered(doc);
      return;
    }

    const fullRect: DirtyRectPx = { x: 0, y: 0, width: widthPx, height: heightPx };
    this.renderOutputRectInChunks(doc, fullRect, palette);
    this.markAllTilesDirty();
    this.markDocumentRendered(doc);
  }

  renderRegion(
    doc: MapDocument,
    dirtyRect: DirtyRectPx,
    dirtyChannels: number = TERRAIN_DIRTY_ALL
  ): void {
    if (this.disposed) return;

    const { widthPx, heightPx } = doc.terrain;
    const themeKey = buildThemeSignature(doc.theme);
    const docMismatch =
      this.widthPx !== widthPx ||
      this.heightPx !== heightPx ||
      this.renderedDocId !== doc.manifest.id ||
      this.renderedThemeKey !== themeKey;
    if (docMismatch) {
      this.renderFull(doc);
      return;
    }

    const clamped = clampRectToBounds(dirtyRect, widthPx, heightPx);
    if (!clamped) {
      this.renderedTerrainVersion = doc.terrainVersion;
      return;
    }

    const { padPx, treePadPx, coverFeatherPx } = this.computeInfluencePadding(doc);
    let outPadPx: number;
    if ((dirtyChannels & TERRAIN_DIRTY_MASK) !== 0) {
      outPadPx = Math.max(padPx, coverFeatherPx);
    } else if ((dirtyChannels & TERRAIN_DIRTY_HEIGHT) !== 0) {
      const gradStepPx = computeGradientStepPx(doc.manifest.space, doc.terrain);
      outPadPx = Math.max(gradStepPx + 1, treePadPx, coverFeatherPx);
    } else if ((dirtyChannels & TERRAIN_DIRTY_FOREST) !== 0) {
      outPadPx = Math.max(1, treePadPx, coverFeatherPx);
    } else if ((dirtyChannels & TERRAIN_DIRTY_COVER) !== 0) {
      outPadPx = Math.max(1, coverFeatherPx);
    } else {
      outPadPx = 1;
    }

    const outRect = expandAndClampRect(clamped, outPadPx, widthPx, heightPx);
    if (!outRect) {
      this.renderedTerrainVersion = doc.terrainVersion;
      return;
    }

    const palette = parsePalette(doc.theme);
    this.renderOutputRectInChunks(doc, outRect, palette);
    this.syncCanvasRect(outRect);
    this.markDocumentRendered(doc, themeKey);
  }

  private markDocumentRendered(doc: MapDocument, themeKey = buildThemeSignature(doc.theme)): void {
    this.renderedDocId = doc.manifest.id;
    this.renderedTerrainVersion = doc.terrainVersion;
    this.renderedThemeKey = themeKey;
  }

  private markAllTilesDirty(): void {
    this.tileNeedsSync.fill(1);
    this.dirtyFullTiles.fill(1);
    this.fullCanvasDirty = true;
  }

  private disposeTileCanvases(): void {
    for (let i = 0; i < this.tileCanvases.length; i += 1) {
      const tc = this.tileCanvases[i];
      if (tc) {
        tc.width = 0;
        tc.height = 0;
        this.tileCanvases[i] = null;
      }
      this.tileCtxs[i] = null;
    }
    this.tileCanvases = [];
    this.tileCtxs = [];
    this.tileNeedsSync = new Uint8Array(0);
    this.dirtyFullTiles = new Uint8Array(0);
    this.tilesX = 0;
    this.tilesY = 0;
    this.fullCanvasDirty = false;
  }

  private disposeFullCanvas(): void {
    if (this.canvas) {
      this.canvas.width = 0;
      this.canvas.height = 0;
      this.canvas = null;
    }
    this.ctx = null;
  }

  private ensureBackingBuffers(widthPx: number, heightPx: number): void {
    if (this.widthPx !== widthPx || this.heightPx !== heightPx) {
      this.disposeTileCanvases();
      this.disposeFullCanvas();
      this.tileImageData = null;
      this.distWaterBuf = new Float32Array(0);
      this.distLandBuf = new Float32Array(0);
      this.renderedDocId = null;
      this.renderedTerrainVersion = -1;
      this.renderedThemeKey = '';

      this.widthPx = widthPx;
      this.heightPx = heightPx;
      this.rgba = new Uint8ClampedArray(widthPx * heightPx * 4);

      this.tilesX = Math.ceil(widthPx / CHUNK_SIZE_PX);
      this.tilesY = Math.ceil(heightPx / CHUNK_SIZE_PX);
      const tileCount = this.tilesX * this.tilesY;
      this.tileCanvases = new Array<HTMLCanvasElement | null>(tileCount).fill(null);
      this.tileCtxs = new Array<CanvasRenderingContext2D | null>(tileCount).fill(null);
      this.tileNeedsSync = new Uint8Array(tileCount);
      this.dirtyFullTiles = new Uint8Array(tileCount);
      this.fullCanvasDirty = false;
    }
  }

  private ensureTileContext(
    idx: number,
    tileW: number,
    tileH: number
  ): CanvasRenderingContext2D | null {
    let tileCanvas = this.tileCanvases[idx];
    let tileCtx = this.tileCtxs[idx];

    if (!tileCanvas) {
      tileCanvas = document.createElement('canvas');
      tileCanvas.width = tileW;
      tileCanvas.height = tileH;
      tileCtx = tileCanvas.getContext('2d');
      if (!tileCtx) {
        tileCanvas.width = 0;
        tileCanvas.height = 0;
        return null;
      }
      this.tileCanvases[idx] = tileCanvas;
      this.tileCtxs[idx] = tileCtx;
      return tileCtx;
    }

    if (tileCanvas.width !== tileW || tileCanvas.height !== tileH) {
      tileCanvas.width = tileW;
      tileCanvas.height = tileH;
      tileCtx = tileCanvas.getContext('2d');
      this.tileCtxs[idx] = tileCtx;
    }

    return tileCtx;
  }

  private ensureTileSynced(
    tx: number,
    ty: number,
    tileX: number,
    tileY: number,
    tileW: number,
    tileH: number
  ): HTMLCanvasElement | null {
    const idx = ty * this.tilesX + tx;
    const existing = this.tileCanvases[idx];
    if (existing && this.tileNeedsSync[idx] === 0) {
      return existing;
    }

    const tileCtx = this.ensureTileContext(idx, tileW, tileH);
    if (!tileCtx) return null;

    this.putRgbaSubrect(tileCtx, tileX, tileY, tileW, tileH, 0, 0);
    this.tileNeedsSync[idx] = 0;
    return this.tileCanvases[idx];
  }

  private putRgbaSubrect(
    targetCtx: CanvasRenderingContext2D,
    srcX: number,
    srcY: number,
    w: number,
    h: number,
    destX: number,
    destY: number
  ): void {
    if (w <= 0 || h <= 0) return;
    const maxW = Math.min(CHUNK_SIZE_PX, this.widthPx);
    const maxH = Math.min(CHUNK_SIZE_PX, this.heightPx);
    if (
      !this.tileImageData ||
      this.tileImageData.width !== maxW ||
      this.tileImageData.height !== maxH
    ) {
      this.tileImageData = targetCtx.createImageData(maxW, maxH);
    }

    const imgData = this.tileImageData;
    const dst = imgData.data;
    const src = this.rgba;
    const dstStride = maxW * 4;
    const srcStride = this.widthPx * 4;
    const rowBytes = w * 4;

    for (let row = 0; row < h; row += 1) {
      const srcStart = (srcY + row) * srcStride + srcX * 4;
      dst.set(src.subarray(srcStart, srcStart + rowBytes), row * dstStride);
    }

    if (w === maxW && h === maxH) {
      targetCtx.putImageData(imgData, destX, destY);
    } else {
      targetCtx.putImageData(imgData, destX, destY, 0, 0, w, h);
    }
  }

  private computeInfluencePadding(doc: MapDocument): {
    influenceDoc: number;
    padPx: number;
    treePadPx: number;
    coverFeatherPx: number;
    maxTreeFootprintDoc: number;
  } {
    const { space } = doc.manifest;
    const { widthPx, heightPx } = doc.terrain;
    const maxPxPerDoc = Math.max(widthPx / space.width, heightPx / space.height);
    const avgDocPerPx = 0.5 * (space.width / widthPx + space.height / heightPx);

    const influenceDoc = Math.max(
      doc.theme.elevation.beachMaxCoastDistDoc + 3,
      doc.theme.coast.bathymetryOffsetDoc + 3,
      doc.manifest.kind === 'city' ? 18 : 14
    );
    const maxTreeFootprintDoc = Math.max(MAX_TREE_FOOTPRINT_DOC, avgDocPerPx * 1.4);
    const padPx = Math.ceil(influenceDoc * maxPxPerDoc) + 2;
    const treePadPx = Math.ceil(maxTreeFootprintDoc * maxPxPerDoc) + 1;
    const coverFeatherPx = Math.max(1, Math.ceil(COVER_FEATHER_DOC * maxPxPerDoc) + 1);
    return { influenceDoc, padPx, treePadPx, coverFeatherPx, maxTreeFootprintDoc };
  }

  private fillSeaRect(doc: MapDocument, rect: DirtyRectPx, sea: RgbColor): void {
    const { widthPx, rgba } = this;
    const isWitcherSea = doc.theme.id === 'regni-del-nord' && doc.theme.mode !== 'flat';
    const sr = sea.r;
    const sg = sea.g;
    const sb = sea.b;

    if (!isWitcherSea) {
      for (let y = rect.y, yEnd = rect.y + rect.height; y < yEnd; y += 1) {
        let off = (y * widthPx + rect.x) * 4;
        for (let x = 0; x < rect.width; x += 1) {
          rgba[off] = sr;
          rgba[off + 1] = sg;
          rgba[off + 2] = sb;
          rgba[off + 3] = 255;
          off += 4;
        }
      }
      return;
    }

    const { space } = doc.manifest;
    const { heightPx } = doc.terrain;
    const seed = doc.manifest.terrain.seed >>> 0;
    const seaSeed = (seed ^ 0x534541) >>> 0;
    const microSeed = (seed ^ 0x6d6963) >>> 0;
    const docPerPxX = space.width / widthPx;
    const docPerPxY = space.height / heightPx;

    for (let y = rect.y, yEnd = rect.y + rect.height; y < yEnd; y += 1) {
      const docY = (y + 0.5) * docPerPxY;
      const floorY = Math.floor(docY);
      let off = (y * widthPx + rect.x) * 4;
      for (let x = rect.x, xEnd = rect.x + rect.width; x < xEnd; x += 1) {
        const docX = (x + 0.5) * docPerPxX;
        const wash =
          (valueNoise2D(seaSeed, docX * 0.0085, docY * 0.0085) - 0.5) * 24 +
          hash2DBipolar(microSeed, Math.floor(docX), floorY) * 3.0;
        rgba[off] = clampByte(sr + wash);
        rgba[off + 1] = clampByte(sg + wash * 0.92);
        rgba[off + 2] = clampByte(sb + wash * 0.85);
        rgba[off + 3] = 255;
        off += 4;
      }
    }
  }

  private syncCanvasRect(rect: DirtyRectPx): void {
    if (rect.width <= 0 || rect.height <= 0 || this.tilesX <= 0 || this.tilesY <= 0) {
      return;
    }

    const x0 = Math.max(0, rect.x);
    const y0 = Math.max(0, rect.y);
    const x1 = Math.min(this.widthPx, rect.x + rect.width);
    const y1 = Math.min(this.heightPx, rect.y + rect.height);
    if (x1 <= x0 || y1 <= y0) return;

    const tx0 = Math.floor(x0 / CHUNK_SIZE_PX);
    const tx1 = Math.floor((x1 - 1) / CHUNK_SIZE_PX);
    const ty0 = Math.floor(y0 / CHUNK_SIZE_PX);
    const ty1 = Math.floor((y1 - 1) / CHUNK_SIZE_PX);
    const hasDom = typeof document !== 'undefined';

    for (let ty = ty0; ty <= ty1; ty += 1) {
      const tileY = ty * CHUNK_SIZE_PX;
      const tileH = Math.min(CHUNK_SIZE_PX, this.heightPx - tileY);
      const iy0 = Math.max(y0, tileY);
      const iy1 = Math.min(y1, tileY + tileH);
      const copyH = iy1 - iy0;
      const localY = iy0 - tileY;

      for (let tx = tx0; tx <= tx1; tx += 1) {
        const idx = ty * this.tilesX + tx;
        this.dirtyFullTiles[idx] = 1;
        this.fullCanvasDirty = true;

        if (!hasDom) continue;

        const tileX = tx * CHUNK_SIZE_PX;
        const tileW = Math.min(CHUNK_SIZE_PX, this.widthPx - tileX);
        const existing = this.tileCanvases[idx];

        if (!existing || this.tileNeedsSync[idx] === 1) {
          const tileCtx = this.ensureTileContext(idx, tileW, tileH);
          if (tileCtx) {
            this.putRgbaSubrect(tileCtx, tileX, tileY, tileW, tileH, 0, 0);
            this.tileNeedsSync[idx] = 0;
          }
        } else {
          const tileCtx = this.tileCtxs[idx];
          if (tileCtx) {
            const ix0 = Math.max(x0, tileX);
            const ix1 = Math.min(x1, tileX + tileW);
            const copyW = ix1 - ix0;
            const localX = ix0 - tileX;
            this.putRgbaSubrect(tileCtx, ix0, iy0, copyW, copyH, localX, localY);
          }
        }
      }
    }
  }

  private renderOutputRectInChunks(
    doc: MapDocument,
    outRect: DirtyRectPx,
    palette: ParsedThemePalette
  ): void {
    const { padPx, treePadPx, maxTreeFootprintDoc } = this.computeInfluencePadding(doc);
    if (doc.theme.mode !== 'flat') {
      buildElevationLut(doc.theme, palette, this.elevLut);
    }
    const xEnd = outRect.x + outRect.width;
    const yEnd = outRect.y + outRect.height;

    for (let cy = outRect.y; cy < yEnd; cy += CHUNK_SIZE_PX) {
      const ch = Math.min(CHUNK_SIZE_PX, yEnd - cy);
      for (let cx = outRect.x; cx < xEnd; cx += CHUNK_SIZE_PX) {
        const cw = Math.min(CHUNK_SIZE_PX, xEnd - cx);
        const chunkRect: DirtyRectPx = { x: cx, y: cy, width: cw, height: ch };
        this.renderChunk(doc, chunkRect, padPx, treePadPx, maxTreeFootprintDoc, palette);
      }
    }
  }

  private renderChunk(
    doc: MapDocument,
    chunkOutRect: DirtyRectPx,
    padPx: number,
    treePadPx: number,
    maxTreeFootprintDoc: number,
    palette: ParsedThemePalette
  ): void {
    const { space } = doc.manifest;
    const seed = doc.manifest.terrain.seed >>> 0;
    const { widthPx, heightPx, mask, height, cover } = doc.terrain;
    const theme = doc.theme;
    const isFlat = theme.mode === 'flat';

    const distOutRect = expandAndClampRect(chunkOutRect, treePadPx, widthPx, heightPx)!;
    const sampleRect = expandAndClampRect(distOutRect, padPx, widthPx, heightPx)!;

    // Scan sampleRect to see what terrain features exist locally
    let anyMaskNonZero = false;
    let anyWater = false;
    let anyLand = false;
    let anyForest = false;

    for (let sy = sampleRect.y, syEnd = sampleRect.y + sampleRect.height; sy < syEnd; sy += 1) {
      const rowOff = sy * widthPx;
      for (let sx = sampleRect.x, sxEnd = sampleRect.x + sampleRect.width; sx < sxEnd; sx += 1) {
        const idx = rowOff + sx;
        const m = mask[idx];
        if (m > 0) anyMaskNonZero = true;
        if (m < LAND_MASK_THRESHOLD) {
          anyWater = true;
        } else {
          anyLand = true;
          if (cover[idx] === COVER_FOREST) {
            anyForest = true;
          }
        }
      }
    }

    if (!anyMaskNonZero) {
      this.fillSeaRect(doc, chunkOutRect, palette.sea);
      return;
    }

    const distOutCells = distOutRect.width * distOutRect.height;
    if (this.distWaterBuf.length < distOutCells) {
      this.distWaterBuf = new Float32Array(distOutCells);
    }
    const chunkCells = chunkOutRect.width * chunkOutRect.height;
    if (this.distLandBuf.length < chunkCells) {
      this.distLandBuf = new Float32Array(chunkCells);
    }

    if (anyWater) {
      computeLocalDistanceFieldInto(
        mask,
        widthPx,
        heightPx,
        sampleRect,
        distOutRect,
        true,
        this.distWaterBuf,
        this.edtScratch
      );
    } else {
      this.distWaterBuf.fill(Number.POSITIVE_INFINITY, 0, distOutCells);
    }

    if (anyLand && anyWater) {
      const landSampleRect = expandAndClampRect(chunkOutRect, padPx, widthPx, heightPx)!;
      computeLocalDistanceFieldInto(
        mask,
        widthPx,
        heightPx,
        landSampleRect,
        chunkOutRect,
        false,
        this.distLandBuf,
        this.edtScratch
      );
    } else if (anyLand) {
      this.distLandBuf.fill(0, 0, chunkCells);
    } else {
      this.distLandBuf.fill(Number.POSITIVE_INFINITY, 0, chunkCells);
    }

    const docPerPxX = space.width / widthPx;
    const docPerPxY = space.height / heightPx;
    const avgDocPerPx = 0.5 * (docPerPxX + docPerPxY);
    const gradStepPx = computeGradientStepPx(space, doc.terrain);

    const bathyOffsetDoc = theme.coast.bathymetryOffsetDoc;
    const maxSeaGlowDoc = bathyOffsetDoc * 1.15 + 2;
    const halfStrokeDoc = Math.max(theme.coast.strokeWidthDoc * 0.5, 0.75 * avgDocPerPx);
    const strokeAaDoc = Math.max(0.8 * avgDocPerPx, 0.45);
    const strokeOuterDoc = halfStrokeDoc + strokeAaDoc;
    const strokeInnerDoc = Math.max(0, halfStrokeDoc - strokeAaDoc);
    const strokeLowResAtten =
      theme.coast.strokeWidthDoc < 1.5 * avgDocPerPx
        ? Math.max(0.45, theme.coast.strokeWidthDoc / (1.5 * avgDocPerPx))
        : 1.0;

    const paperSeed = (seed ^ 0x706170) >>> 0;
    const microSeed = (seed ^ 0x6d6963) >>> 0;
    const seaSeed = (seed ^ 0x534541) >>> 0;
    const bathySeed = (seed ^ 0x626174) >>> 0;
    const parcelSeed = (seed ^ 0x706172) >>> 0;
    const warpSeed = (seed ^ 0x777270) >>> 0;
    const terraceSeed = (seed ^ 0x746572) >>> 0;
    const cliffSeed = (seed ^ 0x636c69) >>> 0;
    const coverEdgeSeed = (seed ^ 0x656467) >>> 0;
    const coverFeatherRadiusPx = Math.min(8, Math.max(1, Math.round(COVER_FEATHER_DOC / avgDocPerPx)));
    const isWitcherSea = theme.id === 'regni-del-nord' && !isFlat;
    const isCityMap = doc.manifest.kind === 'city' && !isFlat;
    const cityRippleReachDoc = 16.5;

    const beachMaxCoastDistDoc = theme.elevation.beachMaxCoastDistDoc;
    const hasBlendWidth = theme.elevation.blendWidth > 0;
    const distHw = Math.min(2.5, Math.max(0.5, beachMaxCoastDistDoc * 0.25));
    const coastBlendEdge0 = beachMaxCoastDistDoc - distHw + 0.05;
    const coastBlendEdge1 = beachMaxCoastDistDoc + distHw + 0.05;
    const maxBeachCheckDoc = hasBlendWidth ? coastBlendEdge1 : beachMaxCoastDistDoc;
    const lutLow = this.elevLut.low;
    const lutPlain = this.elevLut.plain;
    const lutHill = this.elevLut.hill;
    const lutMtn = this.elevLut.mountain;
    const lutInlandR = this.elevLut.inlandR;
    const lutInlandG = this.elevLut.inlandG;
    const lutInlandB = this.elevLut.inlandB;

    const bathyR1 = bathyOffsetDoc * 0.45;
    const bathyR2 = bathyOffsetDoc;
    const bathyLineW = Math.max(0.9, avgDocPerPx * 1.1);
    const bathyReach = bathyLineW + 0.85;

    const ox0 = chunkOutRect.x;
    const oy0 = chunkOutRect.y;
    const ow = chunkOutRect.width;
    const oh = chunkOutRect.height;
    const dw = distOutRect.width;
    const dOffX = ox0 - distOutRect.x;
    const dOffY = oy0 - distOutRect.y;

    const rgba = this.rgba;
    const seaR = palette.sea.r;
    const seaG = palette.sea.g;
    const seaB = palette.sea.b;

    for (let ly = 0; ly < oh; ly += 1) {
      const py = oy0 + ly;
      const docY = (py + 0.5) * docPerPxY;
      const docRow = py * widthPx;
      const distWRow = (dOffY + ly) * dw + dOffX;
      const distLRow = ly * ow;

      for (let lx = 0; lx < ow; lx += 1) {
        const px = ox0 + lx;
        const idx = docRow + px;
        const maskVal = mask[idx];
        const distLandDoc = this.distLandBuf[distLRow + lx] * avgDocPerPx;

        // Fast deep-sea path
        if (maskVal === 0 && distLandDoc > (isCityMap ? cityRippleReachDoc : maxSeaGlowDoc)) {
          const off = idx * 4;
          if (isWitcherSea || isCityMap) {
            const docX = (px + 0.5) * docPerPxX;
            const wash =
              (valueNoise2D(seaSeed, docX * (isCityMap ? 0.015 : 0.0085), docY * (isCityMap ? 0.015 : 0.0085)) - 0.5) *
                (isCityMap ? 12 : 24) +
              hash2DBipolar(microSeed, Math.floor(docX), Math.floor(docY)) * (isCityMap ? 2.2 : 3.0);
            rgba[off] = clampByte(seaR + wash);
            rgba[off + 1] = clampByte(seaG + wash * 0.92);
            rgba[off + 2] = clampByte(seaB + wash * 0.85);
          } else {
            rgba[off] = seaR;
            rgba[off + 1] = seaG;
            rgba[off + 2] = seaB;
          }
          rgba[off + 3] = 255;
          continue;
        }

        const docX = (px + 0.5) * docPerPxX;
        const distWaterDoc = this.distWaterBuf[distWRow + lx] * avgDocPerPx;

        // Sea contribution
        let sr = seaR;
        let sg = seaG;
        let sb = seaB;
        if (isWitcherSea || isCityMap) {
          const wash =
            (valueNoise2D(seaSeed, docX * (isCityMap ? 0.015 : 0.0085), docY * (isCityMap ? 0.015 : 0.0085)) - 0.5) *
              (isCityMap ? 12 : 24) +
            hash2DBipolar(microSeed, Math.floor(docX), Math.floor(docY)) * (isCityMap ? 2.2 : 3.0);
          sr += wash;
          sg += wash * 0.92;
          sb += wash * 0.85;
        }

        if (isCityMap && maskVal < 255 && distLandDoc <= cityRippleReachDoc) {
          // Urban harbor/river water: shallow quay wash + embankment cast shadow + engraved cartographic water ripples
          const shallowT = 1 - smoothstepRange(0, 14.0, distLandDoc);
          if (shallowT > 0) {
            const st = shallowT * 0.62;
            sr += (palette.seaShallow.r - sr) * st;
            sg += (palette.seaShallow.g - sg) * st;
            sb += (palette.seaShallow.b - sb) * st;
          }

          if (distLandDoc <= 6.2) {
            const quayShadowT = (1 - smoothstepRange(0, 6.2, distLandDoc)) * 0.34;
            sr += (palette.ink.r - sr) * quayShadowT;
            sg += (palette.ink.g - sg) * quayShadowT;
            sb += (palette.ink.b - sb) * quayShadowT;
          }

          const rippleLineW = Math.max(0.7, avgDocPerPx * 0.85);
          const r1 = 1 - smoothstepRange(0, rippleLineW, Math.abs(distLandDoc - 3.6));
          const r2 = 1 - smoothstepRange(0, rippleLineW, Math.abs(distLandDoc - 8.4));
          const r3 = 1 - smoothstepRange(0, rippleLineW, Math.abs(distLandDoc - 13.8));
          const rippleAlpha = Math.max(r1 * 0.34, r2 * 0.24, r3 * 0.14);
          if (rippleAlpha > 0) {
            sr += (palette.seaBathymetry.r - sr) * rippleAlpha;
            sg += (palette.seaBathymetry.g - sg) * rippleAlpha;
            sb += (palette.seaBathymetry.b - sb) * rippleAlpha;
          }
        } else if (maskVal < 255 && distLandDoc <= maxSeaGlowDoc) {
          const shallowT = 1 - smoothstepRange(0, bathyOffsetDoc * 1.1, distLandDoc);
          if (shallowT > 0) {
            const st = shallowT * 0.85;
            sr += (palette.seaShallow.r - sr) * st;
            sg += (palette.seaShallow.g - sg) * st;
            sb += (palette.seaShallow.b - sb) * st;
          }

          if (
            bathyOffsetDoc > 2 &&
            (Math.abs(distLandDoc - bathyR1) <= bathyReach ||
              Math.abs(distLandDoc - bathyR2) <= bathyReach)
          ) {
            const wobble = (valueNoise2D(bathySeed, docX * 0.05, docY * 0.05) - 0.5) * 1.6;
            const dW = distLandDoc + wobble;
            const ring1 = 1 - smoothstepRange(0, bathyLineW, Math.abs(dW - bathyR1));
            const ring2 = 1 - smoothstepRange(0, bathyLineW, Math.abs(dW - bathyR2));
            const ringAlpha = Math.max(ring1 * 0.38, ring2 * 0.25);
            if (ringAlpha > 0) {
              sr += (palette.seaBathymetry.r - sr) * ringAlpha;
              sg += (palette.seaBathymetry.g - sg) * ringAlpha;
              sb += (palette.seaBathymetry.b - sb) * ringAlpha;
            }
          }
        }

        // Land contribution
        let lr = palette.land.r;
        let lg = palette.land.g;
        let lb = palette.land.b;

        if (maskVal > 0) {
          const hVal = height[idx];
          const cVal = cover[idx];

          if (isFlat) {
            const grain =
              (valueNoise2D(paperSeed, docX * 0.24, docY * 0.24) - 0.5) * 8 +
              hash2DBipolar(microSeed, Math.floor(docX), Math.floor(docY)) * 2.5;
            lr += grain;
            lg += grain;
            lb += grain;

            if (maskVal >= LAND_MASK_THRESHOLD) {
              if (cVal === COVER_FIELDS) {
                const edgeAlpha = computeCoverEdgeAlpha(
                  cover,
                  mask,
                  widthPx,
                  heightPx,
                  px,
                  py,
                  cVal,
                  docX,
                  docY,
                  coverFeatherRadiusPx,
                  coverEdgeSeed
                );
                evaluatePlainFieldsInto(
                  docX,
                  docY,
                  parcelSeed,
                  warpSeed,
                  palette,
                  this.tmpPlainRgb
                );
                const fa = 0.78 * edgeAlpha;
                lr += (this.tmpPlainRgb.r - lr) * fa;
                lg += (this.tmpPlainRgb.g - lg) * fa;
                lb += (this.tmpPlainRgb.b - lb) * fa;
              } else if (
                evaluateSurfaceCoverInto(
                  cVal,
                  px,
                  py,
                  docX,
                  docY,
                  avgDocPerPx,
                  0,
                  seed,
                  palette,
                  this.tmpFieldOut
                )
              ) {
                const edgeAlpha =
                  cVal === COVER_BRICK
                    ? 1
                    : computeCoverEdgeAlpha(
                        cover,
                        mask,
                        widthPx,
                        heightPx,
                        px,
                        py,
                        cVal,
                        docX,
                        docY,
                        coverFeatherRadiusPx,
                        coverEdgeSeed
                      );
                const ma = this.tmpFieldOut.alpha * edgeAlpha;
                lr += (this.tmpFieldOut.r - lr) * ma;
                lg += (this.tmpFieldOut.g - lg) * ma;
                lb += (this.tmpFieldOut.b - lb) * ma;
              }
            }
          } else {
            const lowW = lutLow[hVal];
            let wBeach = 0;
            let wPlain = lutPlain[hVal] + lowW;
            const wHill = lutHill[hVal];
            const wMtn = lutMtn[hVal];

            if (!isCityMap && lowW > 0 && distWaterDoc <= maxBeachCheckDoc) {
              const coastalFactor = hasBlendWidth
                ? beachMaxCoastDistDoc <= 0
                  ? 0
                  : 1 - smoothstepRange(coastBlendEdge0, coastBlendEdge1, distWaterDoc)
                : 1;
              wBeach = lowW * coastalFactor;
              wPlain = lutPlain[hVal] + lowW * (1 - coastalFactor);
              lr =
                palette.beach.r * wBeach +
                palette.land.r * wPlain +
                palette.hill.r * wHill +
                palette.mountain.r * wMtn;
              lg =
                palette.beach.g * wBeach +
                palette.land.g * wPlain +
                palette.hill.g * wHill +
                palette.mountain.g * wMtn;
              lb =
                palette.beach.b * wBeach +
                palette.land.b * wPlain +
                palette.hill.b * wHill +
                palette.mountain.b * wMtn;
            } else {
              lr = lutInlandR[hVal];
              lg = lutInlandG[hVal];
              lb = lutInlandB[hVal];
            }

            // Fine rag-paper texture anchored to document coordinates
            const grain =
              (valueNoise2D(paperSeed, docX * 0.24, docY * 0.24) - 0.5) * 9 +
              hash2DBipolar(microSeed, Math.floor(docX), Math.floor(docY)) * 3;
            lr += grain;
            lg += grain * 0.95;
            lb += grain * 0.85;

            // Inline Sobel 3x3 gradient (zero allocation + flat fast path)
            const xm = px - gradStepPx >= 0 ? px - gradStepPx : 0;
            const xp = px + gradStepPx < widthPx ? px + gradStepPx : widthPx - 1;
            const ym = py - gradStepPx >= 0 ? py - gradStepPx : 0;
            const yp = py + gradStepPx < heightPx ? py + gradStepPx : heightPx - 1;

            const rM = ym * widthPx;
            const rC = py * widthPx;
            const rP = yp * widthPx;

            const h00 = height[rM + xm];
            const h10 = height[rM + px];
            const h20 = height[rM + xp];
            const h01 = height[rC + xm];
            const h21 = height[rC + xp];
            const h02 = height[rP + xm];
            const h12 = height[rP + px];
            const h22 = height[rP + xp];

            const dxRaw = h20 + 2 * h21 + h22 - (h00 + 2 * h01 + h02);
            const dyRaw = h02 + 2 * h12 + h22 - (h00 + 2 * h10 + h20);

            let slope = 0;
            let shade = 0;

            if (dxRaw !== 0 || dyRaw !== 0) {
              const spanDocX = (xp - xm) * docPerPxX;
              const spanDocY = (yp - ym) * docPerPxY;
              const gx = spanDocX > 0 ? dxRaw / (4 * spanDocX) : 0;
              const gy = spanDocY > 0 ? dyRaw / (4 * spanDocY) : 0;
              slope = Math.sqrt(gx * gx + gy * gy);
              const lightDot = (gx + gy) * 0.7071;
              shade = Math.tanh(lightDot * 0.28);

              // Suppress 8-bit height quantization stepping ("ridges") on flat/gently rolling plains
              const gradMagRaw = Math.abs(dxRaw) + Math.abs(dyRaw);
              const quantFade = wHill + wMtn > 0.25 ? 1 : smoothstepRange(4.5, 11.0, gradMagRaw);
              const reliefStrength = 0.10 * quantFade + 0.56 * wHill + 0.84 * wMtn;
              if (shade > 0) {
                const litT = shade * reliefStrength * 0.46;
                lr += (palette.mountainCrest.r - lr) * litT;
                lg += (palette.mountainCrest.g - lg) * litT;
                lb += (palette.mountainCrest.b - lb) * litT;
              } else if (shade < 0) {
                const shadowT = -shade * reliefStrength * 0.68;
                lr += (palette.stone.r - lr) * shadowT;
                lg += (palette.stone.g - lg) * shadowT;
                lb += (palette.stone.b - lb) * shadowT;

                if (wMtn > 0.2 && slope > 0.85 && shade < -0.18) {
                  const inkT = Math.min(
                    0.36,
                    smoothstepRange(0.85, 2.4, slope) * smoothstepRange(-0.18, -0.65, shade) * wMtn * 0.36
                  );
                  lr += (palette.ink.r - lr) * inkT;
                  lg += (palette.ink.g - lg) * inkT;
                  lb += (palette.ink.b - lb) * inkT;
                }
              }

              // Ridge-spine catchlight & concave valley/col shading for chiseled peaks
              if (wHill + wMtn > 0.15) {
                const curv = hVal - (h10 + h12 + h01 + h21) * 0.25;
                const ridgeReliefW = wHill * 0.45 + wMtn;
                if (curv > 0.8 && hVal > 115) {
                  const ridgeCatch = Math.min(
                    0.42,
                    ((curv - 0.8) / 14) * ridgeReliefW * smoothstepRange(115, 200, hVal)
                  );
                  lr += (palette.mountainCrest.r - lr) * ridgeCatch;
                  lg += (palette.mountainCrest.g - lg) * ridgeCatch;
                  lb += (palette.mountainCrest.b - lb) * ridgeCatch;
                } else if (curv < -0.8) {
                  const valleyShade = Math.min(0.32, ((-curv - 0.8) / 14) * ridgeReliefW);
                  lr += (palette.stone.r - lr) * valleyShade;
                  lg += (palette.stone.g - lg) * valleyShade;
                  lb += (palette.stone.b - lb) * valleyShade;
                }
              }

              // Subtle hand-engraved slope hachures on steep shaded mountain flanks
              if (wMtn > 0.18 && slope > 0.72 && shade < -0.15) {
                const hachCoord =
                  (docX * 0.65 - docY * 0.76) * 1.45 +
                  valueNoise2D(cliffSeed, docX * 0.12, docY * 0.12) * 3.0;
                const hachLine = Math.pow(0.5 + 0.5 * Math.sin(hachCoord), 4.0);
                const hachT =
                  hachLine *
                  smoothstepRange(0.72, 1.8, slope) *
                  smoothstepRange(-0.15, -0.55, shade) *
                  wMtn *
                  0.28;
                if (hachT > 0.01) {
                  lr += (palette.ink.r - lr) * hachT;
                  lg += (palette.ink.g - lg) * hachT;
                  lb += (palette.ink.b - lb) * hachT;
                }
              }
            }

            // Illuminated mountain ridges and crests
            if (hVal > 184 && shade > -0.15) {
              const crestT =
                smoothstepRange(184, 240, hVal) *
                smoothstepRange(-0.15, 0.28, shade) *
                0.6;
              lr += (palette.mountainCrest.r - lr) * crestT;
              lg += (palette.mountainCrest.g - lg) * crestT;
              lb += (palette.mountainCrest.b - lb) * crestT;
            }

            let handledSurfaceCover = false;
            if (maskVal >= LAND_MASK_THRESHOLD) {
              if (cVal === COVER_FIELDS) {
                // Contextual fields cover (Voronoi plots, hill contour furrows, mountain terraces)
                const w = this.tmpWeights;
                w.beach = wBeach;
                w.plain = wPlain;
                w.hill = wHill;
                w.mountain = wMtn;
                evaluateReactiveFieldsInto(
                  docX,
                  docY,
                  hVal,
                  distWaterDoc,
                  slope,
                  w,
                  parcelSeed,
                  warpSeed,
                  terraceSeed,
                  palette,
                  this.tmpPlainRgb,
                  this.tmpFieldOut
                );
                const fieldBaseAlpha = this.tmpFieldOut.alpha;
                if (fieldBaseAlpha > 0) {
                  const edgeAlpha = computeCoverEdgeAlpha(
                    cover,
                    mask,
                    widthPx,
                    heightPx,
                    px,
                    py,
                    cVal,
                    docX,
                    docY,
                    coverFeatherRadiusPx,
                    coverEdgeSeed
                  );
                  const fieldAlpha = fieldBaseAlpha * edgeAlpha;
                  if (fieldAlpha > 0) {
                    const shadeMul = 1 + shade * 0.12;
                    const fr = this.tmpFieldOut.r * shadeMul;
                    const fg = this.tmpFieldOut.g * shadeMul;
                    const fb = this.tmpFieldOut.b * shadeMul;
                    lr += (fr - lr) * fieldAlpha;
                    lg += (fg - lg) * fieldAlpha;
                    lb += (fb - lb) * fieldAlpha;
                  }
                }
              } else if (
                evaluateSurfaceCoverInto(
                  cVal,
                  px,
                  py,
                  docX,
                  docY,
                  avgDocPerPx,
                  shade,
                  seed,
                  palette,
                  this.tmpFieldOut
                )
              ) {
                let matR = this.tmpFieldOut.r;
                let matG = this.tmpFieldOut.g;
                let matB = this.tmpFieldOut.b;
                const edgeAlpha =
                  cVal === COVER_BRICK
                    ? 1
                    : computeCoverEdgeAlpha(
                        cover,
                        mask,
                        widthPx,
                        heightPx,
                        px,
                        py,
                        cVal,
                        docX,
                        docY,
                        coverFeatherRadiusPx,
                        coverEdgeSeed
                      );
                if (cVal === COVER_LAVA && edgeAlpha < 0.72) {
                  const coolT = smoothstepRange(0.72, 0.25, edgeAlpha) * 0.72;
                  matR += (palette.rockShadow.r - matR) * coolT;
                  matG += (palette.rockShadow.g - matG) * coolT;
                  matB += (palette.rockShadow.b - matB) * coolT;
                }
                const mixAlpha = this.tmpFieldOut.alpha * edgeAlpha;
                lr += (matR - lr) * mixAlpha;
                lg += (matG - lg) * mixAlpha;
                lb += (matB - lb) * mixAlpha;
                handledSurfaceCover = mixAlpha > 0.65;
              }
            }

            // Urban stone quay / embankment along waterfronts, or coastal cliffs on continent maps
            if (isCityMap && maskVal >= LAND_MASK_THRESHOLD && distWaterDoc <= 5.2 && cVal !== COVER_BRICK) {
              const quayT = (1 - smoothstepRange(2.4, 5.2, distWaterDoc)) * 0.82;
              const blockMod = (Math.floor((docX + docY) / 9.5) & 1) === 0 ? 5 : -5;
              const qr = palette.stone.r * 0.65 + palette.land.r * 0.35 + blockMod;
              const qg = palette.stone.g * 0.65 + palette.land.g * 0.35 + blockMod;
              const qb = palette.stone.b * 0.65 + palette.land.b * 0.35 + blockMod;
              lr += (qr - lr) * quayT;
              lg += (qg - lg) * quayT;
              lb += (qb - lb) * quayT;
            } else if (
              !isCityMap &&
              !handledSurfaceCover &&
              (cVal === COVER_NATURAL || cVal === COVER_FOREST || cVal === COVER_FIELDS) &&
              distWaterDoc <= 5.5 &&
              hVal >= 40
            ) {
              const cliff = computeCliffFactor(hVal, distWaterDoc, slope);
              if (cliff > 0.02) {
                const striation = valueNoise2D(cliffSeed, docX * 0.35, docY * 0.35);
                const rockMix = cliff * (0.55 + 0.3 * striation);
                const targetR = shade < 0 ? palette.ink.r : palette.stone.r;
                const targetG = shade < 0 ? palette.ink.g : palette.stone.g;
                const targetB = shade < 0 ? palette.ink.b : palette.stone.b;
                lr += (targetR - lr) * rockMix;
                lg += (targetG - lg) * rockMix;
                lb += (targetB - lb) * rockMix;
              }
            }
          }
        }

        // Composite land & sea with mask antialiasing
        let outR: number;
        let outG: number;
        let outB: number;
        if (maskVal === 255) {
          outR = lr;
          outG = lg;
          outB = lb;
        } else if (maskVal === 0) {
          outR = sr;
          outG = sg;
          outB = sb;
        } else {
          const t = maskVal / 255;
          outR = sr + (lr - sr) * t;
          outG = sg + (lg - sg) * t;
          outB = sb + (lb - sb) * t;
        }

        // Coastline contour ink stroke (only where sea meets land, never at page borders)
        const signedCoastDist =
          maskVal >= LAND_MASK_THRESHOLD ? distWaterDoc : distLandDoc;
        if (signedCoastDist <= strokeOuterDoc) {
          const strokeT =
            (1 - smoothstepRange(strokeInnerDoc, strokeOuterDoc, signedCoastDist)) *
            0.88 *
            strokeLowResAtten;
          if (strokeT > 0) {
            outR += (palette.ink.r - outR) * strokeT;
            outG += (palette.ink.g - outG) * strokeT;
            outB += (palette.ink.b - outB) * strokeT;
          }
        }

        const off = idx * 4;
        rgba[off] = clampByte(outR);
        rgba[off + 1] = clampByte(outG);
        rgba[off + 2] = clampByte(outB);
        rgba[off + 3] = 255;
      }
    }

    // Forest canopies rendered deterministically in South-over-North painter's order
    if (anyForest) {
      this.renderForestCanopies(
        doc,
        chunkOutRect,
        distOutRect,
        docPerPxX,
        docPerPxY,
        avgDocPerPx,
        maxTreeFootprintDoc,
        palette
      );
    }
  }

  private renderForestCanopies(
    doc: MapDocument,
    chunkOutRect: DirtyRectPx,
    distOutRect: DirtyRectPx,
    docPerPxX: number,
    docPerPxY: number,
    avgDocPerPx: number,
    maxTreeFootprintDoc: number,
    palette: ParsedThemePalette
  ): void {
    const { space } = doc.manifest;
    const seed = doc.manifest.terrain.seed >>> 0;
    const { widthPx, heightPx, mask, height, cover } = doc.terrain;
    const theme = doc.theme;
    const isFlat = theme.mode === 'flat';
    const rgba = this.rgba;

    const ox0 = chunkOutRect.x;
    const oy0 = chunkOutRect.y;
    const ox1 = ox0 + chunkOutRect.width - 1;
    const oy1 = oy0 + chunkOutRect.height - 1;

    const minDocX = ox0 * docPerPxX - maxTreeFootprintDoc;
    const maxDocX = (ox1 + 1) * docPerPxX + maxTreeFootprintDoc;
    const minDocY = oy0 * docPerPxY - maxTreeFootprintDoc;
    const maxDocY = (oy1 + 1) * docPerPxY + maxTreeFootprintDoc;

    const gx0 = Math.floor(minDocX / TREE_CELL_DOC);
    const gx1 = Math.floor(maxDocX / TREE_CELL_DOC);
    const gy0 = Math.floor(minDocY / TREE_CELL_DOC);
    const gy1 = Math.floor(maxDocY / TREE_CELL_DOC);

    const gladeSeed = (seed ^ 0x474c44) >>> 0;
    const forestSalt = 0x464f52;
    const dw = distOutRect.width;

    for (let gy = gy0; gy <= gy1; gy += 1) {
      for (let gx = gx0; gx <= gx1; gx += 1) {
        const j = cellJitter(seed, gx, gy, forestSalt);
        const cxDoc = (gx + 0.16 + j.dx * 0.68) * TREE_CELL_DOC;
        const cyDoc = (gy + 0.16 + j.dy * 0.68) * TREE_CELL_DOC;

        if (
          cxDoc < minDocX ||
          cxDoc > maxDocX ||
          cyDoc < minDocY ||
          cyDoc > maxDocY ||
          cxDoc < 0 ||
          cxDoc >= space.width ||
          cyDoc < 0 ||
          cyDoc >= space.height
        ) {
          continue;
        }

        const cpx = Math.min(widthPx - 1, Math.max(0, Math.floor(cxDoc / docPerPxX)));
        const cpy = Math.min(heightPx - 1, Math.max(0, Math.floor(cyDoc / docPerPxY)));
        if (
          cpx < distOutRect.x ||
          cpx >= distOutRect.x + distOutRect.width ||
          cpy < distOutRect.y ||
          cpy >= distOutRect.y + distOutRect.height
        ) {
          continue;
        }
        const cIdx = cpy * widthPx + cpx;

        if (mask[cIdx] < LAND_MASK_THRESHOLD || cover[cIdx] !== COVER_FOREST) {
          continue;
        }

        const distIdx = (cpy - distOutRect.y) * dw + (cpx - distOutRect.x);
        const distWaterDoc = this.distWaterBuf[distIdx] * avgDocPerPx;
        const cHeight = height[cIdx];

        let density: number;
        let radiusDoc: number;
        let darkTint = 0;
        let isConifer = false;

        const glade = valueNoise2D(gladeSeed, cxDoc * 0.032, cyDoc * 0.032);

        if (isFlat) {
          density = 0.84 * (0.64 + 0.36 * glade);
          radiusDoc = 4.3 + j.r * 1.5;
        } else {
          const w = this.tmpWeights;
          classifyLandWeightsInto(cHeight, distWaterDoc, theme, w);

          const beachAllowed = distWaterDoc < 1.1 ? 0 : 0.48;
          const mountainAllowed = cHeight > 236 ? 0 : 0.38;

          density =
            (w.plain * 0.94 +
              w.hill * 0.74 +
              w.mountain * mountainAllowed +
              w.beach * beachAllowed) *
            (0.64 + 0.36 * glade);

          radiusDoc =
            w.plain * (4.2 + j.r * 1.5) +
            w.hill * (3.6 + j.r * 1.3) +
            w.mountain * (2.8 + j.r * 1.0) +
            w.beach * (2.6 + j.r * 1.1);

          darkTint = w.mountain * 0.25 + w.hill * 0.08;
          isConifer = w.mountain > 0.35 || (w.hill > 0.4 && j.r > 0.55);
        }

        if (j.v >= density) {
          continue;
        }

        const effRadiusDoc = Math.max(radiusDoc, avgDocPerPx * 0.8);
        const rxPx = effRadiusDoc / docPerPxX;
        const ryPx = effRadiusDoc / docPerPxY;
        const shOffDoc = Math.min(1.45, effRadiusDoc * 0.28);
        const maxExtentDoc = effRadiusDoc * 1.28 + shOffDoc;

        const pMinX = Math.max(ox0, Math.floor((cxDoc - maxExtentDoc) / docPerPxX));
        const pMaxX = Math.min(ox1, Math.ceil((cxDoc + maxExtentDoc) / docPerPxX));
        const pMinY = Math.max(oy0, Math.floor((cyDoc - maxExtentDoc) / docPerPxY));
        const pMaxY = Math.min(oy1, Math.ceil((cyDoc + maxExtentDoc) / docPerPxY));

        if (pMinX > pMaxX || pMinY > pMaxY) continue;

        const treeToneShift = (j.dx - 0.5) * 16 - darkTint * 14;
        const crownR = palette.forest.r * (isConifer ? 0.88 : 1) + treeToneShift;
        const crownG = palette.forest.g * (isConifer ? 0.95 : 1) + treeToneShift * 0.9;
        const crownB = palette.forest.b * (isConifer ? 0.92 : 1) + treeToneShift * 0.7;

        const shR = palette.forestShadow.r - darkTint * 10;
        const shG = palette.forestShadow.g - darkTint * 10;
        const shB = palette.forestShadow.b - darkTint * 8;

        const lobePhase1 = j.r * 6.28318;
        const lobePhase2 = j.v * 6.28318;
        const cosP1 = Math.cos(lobePhase1);
        const sinP1 = Math.sin(lobePhase1);
        const cosP2 = Math.cos(lobePhase2);
        const sinP2 = Math.sin(lobePhase2);
        const canModulateLobes = rxPx >= 2.0 && ryPx >= 2.0;
        const drawTrunk = rxPx >= 2.2;
        const maxCrownR = effRadiusDoc * 1.24;
        const maxCrownRSq = maxCrownR * maxCrownR;
        const maxShadowR = effRadiusDoc * 0.92;
        const maxShadowRSq = maxShadowR * maxShadowR;

        for (let py = pMinY; py <= pMaxY; py += 1) {
          const docY = (py + 0.5) * docPerPxY;
          const dy = docY - cyDoc;
          const dySq = dy * dy;
          const sdy = dy - shOffDoc;
          const sdySq = sdy * sdy;
          const docRow = py * widthPx;

          for (let px = pMinX; px <= pMaxX; px += 1) {
            const idx = docRow + px;
            if (mask[idx] < LAND_MASK_THRESHOLD) {
              continue;
            }

            const docX = (px + 0.5) * docPerPxX;
            const dx = docX - cxDoc;
            const distSq = dx * dx + dySq;
            const sdx = dx - shOffDoc;
            const sDistSq = sdx * sdx + sdySq;

            if (distSq > maxCrownRSq && sDistSq > maxShadowRSq) {
              continue;
            }

            const off = idx * 4;
            let r = rgba[off];
            let g = rgba[off + 1];
            let b = rgba[off + 2];

            // SE ground shadow beneath canopy directly on natural terrain
            if (sDistSq < maxShadowRSq) {
              const sDist = Math.sqrt(sDistSq);
              const sAlpha = (1 - smoothstepRange(effRadiusDoc * 0.42, maxShadowR, sDist)) * 0.24;
              r += (shR - r) * sAlpha;
              g += (shG - g) * sAlpha;
              b += (shB - b) * sAlpha;
            }

            // Tiny trunk tick beneath southern rim of tree
            if (
              drawTrunk &&
              Math.abs(dx) <= effRadiusDoc * 0.16 &&
              dy >= effRadiusDoc * 0.62 &&
              dy <= effRadiusDoc * 1.08
            ) {
              const trunkR = (palette.ink.r * 0.65 + palette.stone.r * 0.35);
              const trunkG = (palette.ink.g * 0.65 + palette.stone.g * 0.35);
              const trunkB = (palette.ink.b * 0.65 + palette.stone.b * 0.35);
              r += (trunkR - r) * 0.72;
              g += (trunkG - g) * 0.72;
              b += (trunkB - b) * 0.72;
            }

            // Canopy body: pointed alpine conifer vs multi-lobed broadleaf tree
            if (isConifer) {
              const yNorm = (dy + effRadiusDoc * 1.2) / (effRadiusDoc * 1.9);
              if (yNorm >= 0 && yNorm <= 1.0) {
                const tierCycle = (yNorm * 3.0) % 1;
                const tierWave = 1 + 0.18 * (1 - Math.abs(tierCycle * 2 - 1));
                const halfW = Math.max(
                  avgDocPerPx * 0.45,
                  effRadiusDoc * 0.84 * Math.pow(yNorm, 0.76) * tierWave
                );
                const xNorm = Math.abs(dx) / halfW;
                if (xNorm <= 1.0) {
                  const alphaX = 1 - smoothstepRange(0.7, 1.0, xNorm);
                  const alphaY = 1 - smoothstepRange(0.86, 1.0, yNorm);
                  const alpha = alphaX * alphaY;
                  let tr = crownR;
                  let tg = crownG;
                  let tb = crownB;

                  if (dx < 0) {
                    const lit = Math.min(1, (-dx / halfW) * 0.75 + (1 - yNorm) * 0.25) * 15;
                    tr += lit * 0.85;
                    tg += lit;
                    tb += lit * 0.65;
                  } else {
                    const shT = Math.min(0.78, (dx / halfW) * 0.68 + 0.14);
                    tr += (shR - tr) * shT;
                    tg += (shG - tg) * shT;
                    tb += (shB - tb) * shT;
                  }

                  if (xNorm > 0.68 && dx > 0) {
                    const rimT = smoothstepRange(0.68, 0.98, xNorm) * 0.32;
                    tr += (palette.ink.r - tr) * rimT;
                    tg += (palette.ink.g - tg) * rimT;
                    tb += (palette.ink.b - tb) * rimT;
                  }

                  r += (tr - r) * alpha;
                  g += (tg - g) * alpha;
                  b += (tb - b) * alpha;
                }
              }
            } else if (distSq <= maxCrownRSq) {
              const dist = Math.sqrt(distSq);
              let localR = effRadiusDoc;
              if (canModulateLobes && dist > 1e-4) {
                const invD = 1 / dist;
                const ux = dx * invD;
                const uy = dy * invD;
                const ux2 = ux * ux;
                const uy2 = uy * uy;
                const cos3 = 4 * ux2 * ux - 3 * ux;
                const sin3 = 3 * uy - 4 * uy2 * uy;
                const cos5 = (16 * ux2 * ux2 - 20 * ux2 + 5) * ux;
                const sin5 = (16 * uy2 * uy2 - 20 * uy2 + 5) * uy;
                const lobe3 = sin3 * cosP1 + cos3 * sinP1;
                const lobe5 = cos5 * cosP2 + sin5 * sinP2;
                localR *= 1 + 0.10 * lobe3 + 0.05 * lobe5;
              }

              const rNorm = dist / localR;
              if (rNorm <= 1.0) {
                const alpha = 1 - smoothstepRange(0.76, 1.0, rNorm);
                const nwDot = (-dx - dy) / (localR * 1.414);

                let tr = crownR;
                let tg = crownG;
                let tb = crownB;

                if (nwDot > 0.08) {
                  const hi = smoothstepRange(0.08, 0.85, nwDot) * 18;
                  tr += hi * 0.9;
                  tg += hi;
                  tb += hi * 0.65;
                } else if (nwDot < 0) {
                  const shT = smoothstepRange(0, -0.75, nwDot) * 0.80;
                  tr += (shR - tr) * shT;
                  tg += (shG - tg) * shT;
                  tb += (shB - tb) * shT;
                }

                // Subtle ink contour on SE lower rim of canopy
                if (rNorm > 0.68 && nwDot < 0.16) {
                  const rimT = smoothstepRange(0.68, 0.96, rNorm) * 0.30;
                  tr += (palette.ink.r - tr) * rimT;
                  tg += (palette.ink.g - tg) * rimT;
                  tb += (palette.ink.b - tb) * rimT;
                }

                r += (tr - r) * alpha;
                g += (tg - g) * alpha;
                b += (tb - b) * alpha;
              }
            }

            rgba[off] = clampByte(r);
            rgba[off + 1] = clampByte(g);
            rgba[off + 2] = clampByte(b);
          }
        }
      }
    }
  }
}

function isMatchingCoverAt(
  cover: Uint8Array,
  mask: Uint8Array,
  widthPx: number,
  heightPx: number,
  tx: number,
  ty: number,
  cVal: number
): number {
  const cx = tx < 0 ? 0 : tx >= widthPx ? widthPx - 1 : tx;
  const cy = ty < 0 ? 0 : ty >= heightPx ? heightPx - 1 : ty;
  const tIdx = cy * widthPx + cx;
  if (mask[tIdx] < LAND_MASK_THRESHOLD) return 1;
  return cover[tIdx] === cVal ? 1 : 0;
}

function computeCoverEdgeAlpha(
  cover: Uint8Array,
  mask: Uint8Array,
  widthPx: number,
  heightPx: number,
  px: number,
  py: number,
  cVal: number,
  docX: number,
  docY: number,
  rOuterPx: number,
  edgeSeed: number
): number {
  const rDiagPx = Math.max(1, Math.round(rOuterPx * 0.7071));

  const outerMatches =
    isMatchingCoverAt(cover, mask, widthPx, heightPx, px - rOuterPx, py, cVal) +
    isMatchingCoverAt(cover, mask, widthPx, heightPx, px + rOuterPx, py, cVal) +
    isMatchingCoverAt(cover, mask, widthPx, heightPx, px, py - rOuterPx, cVal) +
    isMatchingCoverAt(cover, mask, widthPx, heightPx, px, py + rOuterPx, cVal) +
    isMatchingCoverAt(cover, mask, widthPx, heightPx, px - rDiagPx, py - rDiagPx, cVal) +
    isMatchingCoverAt(cover, mask, widthPx, heightPx, px + rDiagPx, py - rDiagPx, cVal) +
    isMatchingCoverAt(cover, mask, widthPx, heightPx, px - rDiagPx, py + rDiagPx, cVal) +
    isMatchingCoverAt(cover, mask, widthPx, heightPx, px + rDiagPx, py + rDiagPx, cVal);

  if (outerMatches === 8) {
    return 1.0;
  }

  const rInPx = Math.max(1, Math.round(rOuterPx * 0.45));
  const rInDiagPx = Math.max(1, Math.round(rInPx * 0.7071));
  const innerMatches =
    isMatchingCoverAt(cover, mask, widthPx, heightPx, px - rInPx, py, cVal) +
    isMatchingCoverAt(cover, mask, widthPx, heightPx, px + rInPx, py, cVal) +
    isMatchingCoverAt(cover, mask, widthPx, heightPx, px, py - rInPx, cVal) +
    isMatchingCoverAt(cover, mask, widthPx, heightPx, px, py + rInPx, cVal) +
    isMatchingCoverAt(cover, mask, widthPx, heightPx, px - rInDiagPx, py - rInDiagPx, cVal) +
    isMatchingCoverAt(cover, mask, widthPx, heightPx, px + rInDiagPx, py - rInDiagPx, cVal) +
    isMatchingCoverAt(cover, mask, widthPx, heightPx, px - rInDiagPx, py + rInDiagPx, cVal) +
    isMatchingCoverAt(cover, mask, widthPx, heightPx, px + rInDiagPx, py + rInDiagPx, cVal);

  const sameRatio = (outerMatches * 0.42 + innerMatches * 0.58) * 0.125;
  const noiseOff = (valueNoise2D(edgeSeed, docX * 0.14, docY * 0.14) - 0.5) * 0.32;
  return smoothstepRange(0.14, 0.92, sameRatio + noiseOff);
}

const PLOW_COS = new Float64Array(16);
const PLOW_SIN = new Float64Array(16);
for (let i = 0; i < 16; i += 1) {
  const ang = (i * Math.PI) / 16;
  PLOW_COS[i] = Math.cos(ang);
  PLOW_SIN[i] = Math.sin(ang);
}

function evaluatePlainFieldsInto(
  docX: number,
  docY: number,
  parcelSeed: number,
  warpSeed: number,
  palette: ParsedThemePalette,
  out: RgbColor
): void {
  const wx = docX + (valueNoise2D(warpSeed, docX * 0.042, docY * 0.042) - 0.5) * 3.5;
  const wy = docY + (valueNoise2D((warpSeed + 17) >>> 0, docX * 0.042, docY * 0.042) - 0.5) * 3.5;

  const cxCell = Math.floor(wx / FIELD_CELL_DOC);
  const cyCell = Math.floor(wy / FIELD_CELL_DOC);

  let d1Sq = 1e9;
  let d2Sq = 1e9;
  let bestHash = 0;

  for (let dy = -1; dy <= 1; dy += 1) {
    const gy = cyCell + dy;
    for (let dx = -1; dx <= 1; dx += 1) {
      const gx = cxCell + dx;
      const h = hash2D(parcelSeed, gx, gy);
      const px = (gx + 0.16 + ((h & 0xffff) / 65536) * 0.68) * FIELD_CELL_DOC;
      const py = (gy + 0.16 + (((h >>> 16) & 0xffff) / 65536) * 0.68) * FIELD_CELL_DOC;
      const distSq = (wx - px) * (wx - px) + (wy - py) * (wy - py);
      if (distSq < d1Sq) {
        d2Sq = d1Sq;
        d1Sq = distSq;
        bestHash = hash2D((parcelSeed + 31) >>> 0, gx, gy);
      } else if (distSq < d2Sq) {
        d2Sq = distSq;
      }
    }
  }

  const edgeDist = (Math.sqrt(d2Sq) - Math.sqrt(d1Sq)) * 0.5;
  const tintBucket = bestHash & 7;
  let baseR = palette.fields.r;
  let baseG = palette.fields.g;
  let baseB = palette.fields.b;
  if (tintBucket === 1 || tintBucket === 2) {
    // Pale fallow earth
    baseR += (palette.land.r - baseR) * 0.38;
    baseG += (palette.land.g - baseG) * 0.38;
    baseB += (palette.land.b - baseB) * 0.38;
  } else if (tintBucket === 3 || tintBucket === 6) {
    // Warm ochre / tilled crop
    baseR += (palette.fieldsFurrow.r - baseR) * 0.28;
    baseG += (palette.fieldsFurrow.g - baseG) * 0.28;
    baseB += (palette.fieldsFurrow.b - baseB) * 0.28;
  } else if (tintBucket === 4) {
    // Soft sage pasture plot
    baseR += (palette.meadow.r - baseR) * 0.34;
    baseG += (palette.meadow.g - baseG) * 0.34;
    baseB += (palette.meadow.b - baseB) * 0.34;
  }

  const toneShift = (((bestHash >>> 8) & 0xff) / 255 - 0.5) * 14;
  baseR += toneShift;
  baseG += toneShift * 0.85;
  baseB += toneShift * 0.6;

  // Delicate hand-inked plow lines fading cleanly before plot edges
  const angleIdx = (bestHash >>> 4) & 15;
  const proj = docX * PLOW_COS[angleIdx] + docY * PLOW_SIN[angleIdx];
  const wave = 0.5 + 0.5 * Math.sin(proj * ((Math.PI * 2) / 3.8));
  const furrowFade = smoothstepRange(1.2, 3.0, edgeDist);
  const furrowT = wave * wave * wave * 0.38 * furrowFade;

  // Broken organic hedgerow / stone-wall dots along plot seams
  let hedgeT = 0;
  if (edgeDist < 1.35) {
    const hedgeBreak = valueNoise2D((warpSeed + 73) >>> 0, docX * 0.32, docY * 0.32);
    if (hedgeBreak > 0.34) {
      hedgeT = (1 - smoothstepRange(0.2, 1.35, edgeDist)) * smoothstepRange(0.34, 0.7, hedgeBreak) * 0.56;
    }
  }

  let r = baseR + (palette.fieldsFurrow.r - baseR) * furrowT;
  let g = baseG + (palette.fieldsFurrow.g - baseG) * furrowT;
  let b = baseB + (palette.fieldsFurrow.b - baseB) * furrowT;

  if (hedgeT > 0) {
    const hr = palette.forestShadow.r * 0.55 + palette.fieldsFurrow.r * 0.45;
    const hg = palette.forestShadow.g * 0.55 + palette.fieldsFurrow.g * 0.45;
    const hb = palette.forestShadow.b * 0.55 + palette.fieldsFurrow.b * 0.45;
    r += (hr - r) * hedgeT;
    g += (hg - g) * hedgeT;
    b += (hb - b) * hedgeT;
  }

  out.r = r;
  out.g = g;
  out.b = b;
}

function evaluateReactiveFieldsInto(
  docX: number,
  docY: number,
  heightVal: number,
  distWaterDoc: number,
  slope: number,
  w: BiomeWeights,
  parcelSeed: number,
  warpSeed: number,
  terraceSeed: number,
  palette: ParsedThemePalette,
  plainRgb: RgbColor,
  out: FieldShadeOut
): void {
  evaluatePlainFieldsInto(docX, docY, parcelSeed, warpSeed, palette, plainRgb);

  // Gentle slope modulation on hills while preserving coherent Voronoi field plots
  let hillR = plainRgb.r;
  let hillG = plainRgb.g;
  let hillB = plainRgb.b;
  if (w.hill > 0.01) {
    const slopeWeight = smoothstepRange(0.18, 0.75, slope);
    const contourNoise = (valueNoise2D((warpSeed + 99) >>> 0, docX * 0.04, docY * 0.04) - 0.5) * 1.4;
    const contourWave = 0.5 + 0.5 * Math.sin(heightVal * 0.72 + contourNoise);
    const furrowLine = contourWave * contourWave * 0.34;
    const cR = plainRgb.r + (palette.fieldsFurrow.r - plainRgb.r) * furrowLine;
    const cG = plainRgb.g + (palette.fieldsFurrow.g - plainRgb.g) * furrowLine;
    const cB = plainRgb.b + (palette.fieldsFurrow.b - plainRgb.b) * furrowLine;
    const blend = slopeWeight * 0.22;
    hillR = plainRgb.r + (cR - plainRgb.r) * blend;
    hillG = plainRgb.g + (cG - plainRgb.g) * blend;
    hillB = plainRgb.b + (cB - plainRgb.b) * blend;
  }

  // Discontinuous mountain terraces
  let mtnAlpha = 0;
  let mtnR = palette.fields.r;
  let mtnG = palette.fields.g;
  let mtnB = palette.fields.b;
  if (w.mountain > 0.01) {
    const pocket = smoothstepRange(0.46, 0.7, valueNoise2D(terraceSeed, docX * 0.055, docY * 0.055));
    const crestFade = 1 - smoothstepRange(205, 235, heightVal);
    const steepFade = 1 - smoothstepRange(5.5, 11.0, slope);
    mtnAlpha = pocket * crestFade * steepFade * 0.72;
    const stepWave = Math.pow(0.5 + 0.5 * Math.sin(heightVal * 0.85), 1.45);
    mtnR = palette.fields.r + (palette.stone.r - palette.fields.r) * (stepWave * 0.62);
    mtnG = palette.fields.g + (palette.stone.g - palette.fields.g) * (stepWave * 0.62);
    mtnB = palette.fields.b + (palette.stone.b - palette.fields.b) * (stepWave * 0.62);
  }

  // Beach attenuation keeping immediate surf sand legible while showing nearby fields clearly
  const beachFade =
    distWaterDoc < 1.2 ? 0.16 : 0.42 + 0.36 * smoothstepRange(1.2, 6.0, distWaterDoc);

  out.alpha =
    w.plain * 0.88 +
    w.hill * 0.80 +
    w.mountain * mtnAlpha +
    w.beach * beachFade;

  const nonMtnWeight = w.plain + w.hill + w.beach;
  const totalW = nonMtnWeight + w.mountain;
  out.r =
    totalW > 0
      ? ((plainRgb.r * w.plain + hillR * w.hill + plainRgb.r * w.beach) + mtnR * w.mountain) / totalW
      : plainRgb.r;
  out.g =
    totalW > 0
      ? ((plainRgb.g * w.plain + hillG * w.hill + plainRgb.g * w.beach) + mtnG * w.mountain) / totalW
      : plainRgb.g;
  out.b =
    totalW > 0
      ? ((plainRgb.b * w.plain + hillB * w.hill + plainRgb.b * w.beach) + mtnB * w.mountain) / totalW
      : plainRgb.b;
}

const BRICK_W_DOC = 14.0;
const BRICK_H_DOC = 8.0;
const REED_CELL_DOC = 8.0;
const MEADOW_CELL_DOC = 10.0;

/**
 * Evaluates procedural surface materials (cover codes 3..9) strictly from global
 * image/document coordinates so 256px chunk boundaries remain completely seamless.
 */
function evaluateSurfaceCoverInto(
  cVal: number,
  worldX: number,
  worldY: number,
  docX: number,
  docY: number,
  avgDocPerPx: number,
  shade: number,
  seed: number,
  palette: ParsedThemePalette,
  out: FieldShadeOut
): boolean {
  out.alpha = 1.0;
  switch (cVal) {
    case COVER_SAND:
      evaluateSandInto(worldX, worldY, docX, docY, shade, seed, palette, out);
      return true;
    case COVER_BRICK:
      evaluateBrickInto(worldX, worldY, docX, docY, avgDocPerPx, shade, seed, palette, out);
      return true;
    case COVER_SNOW:
      evaluateSnowInto(worldX, worldY, docX, docY, shade, seed, palette, out);
      return true;
    case COVER_SWAMP:
      evaluateSwampInto(worldX, worldY, docX, docY, avgDocPerPx, shade, seed, palette, out);
      return true;
    case COVER_ROCK:
      evaluateRockInto(worldX, worldY, docX, docY, shade, seed, palette, out);
      return true;
    case COVER_MEADOW:
      evaluateMeadowInto(worldX, worldY, docX, docY, avgDocPerPx, shade, seed, palette, out);
      return true;
    case COVER_LAVA:
      evaluateLavaInto(worldX, worldY, docX, docY, shade, seed, palette, out);
      return true;
    default:
      return false;
  }
}

function evaluateSandInto(
  worldX: number,
  worldY: number,
  docX: number,
  docY: number,
  shade: number,
  seed: number,
  palette: ParsedThemePalette,
  out: RgbColor
): void {
  const warp1 = valueNoise2D((seed ^ 0x53414e) >>> 0, docX * 0.028, docY * 0.028) - 0.5;
  const warp2 = valueNoise2D((seed ^ 0x53414f) >>> 0, docX * 0.07, docY * 0.07) - 0.5;
  const windAxis = docX * 0.72 + docY * 0.69;
  const u = windAxis / 16.0 + warp1 * 1.65 + warp2 * 0.45;
  const phase = u - Math.floor(u);

  let shadowT: number;
  let crestHi = 0;
  if (phase < 0.72) {
    const t = phase / 0.72;
    shadowT = (1 - t) * 0.18;
    crestHi = smoothstepRange(0.45, 0.72, phase) * 10;
  } else {
    const t = (phase - 0.72) / 0.28;
    shadowT = smoothstepRange(0, 0.42, t) * (1 - smoothstepRange(0.75, 1.0, t) * 0.35) * 0.82;
  }

  const ripple = 0.5 + 0.5 * Math.sin(windAxis * 1.4 + warp2 * 5.0);
  shadowT = Math.min(1, shadowT + ripple * 0.08);
  if (shade < 0) {
    shadowT = Math.min(1, shadowT + (-shade) * 0.35);
  }

  const grain = hash2DBipolar((seed ^ 0x53414d) >>> 0, worldX, worldY) * 4.0;
  const litBoost = shade > 0 ? shade * 10 : 0;

  out.r = palette.sand.r + (palette.sandShadow.r - palette.sand.r) * shadowT + crestHi + litBoost + grain;
  out.g =
    palette.sand.g +
    (palette.sandShadow.g - palette.sand.g) * shadowT +
    crestHi * 0.9 +
    litBoost * 0.9 +
    grain * 0.9;
  out.b =
    palette.sand.b +
    (palette.sandShadow.b - palette.sand.b) * shadowT +
    crestHi * 0.75 +
    litBoost * 0.75 +
    grain * 0.75;
}

function evaluateBrickInto(
  worldX: number,
  worldY: number,
  docX: number,
  docY: number,
  avgDocPerPx: number,
  shade: number,
  seed: number,
  palette: ParsedThemePalette,
  out: RgbColor
): void {
  const mortarHalf = Math.max(0.68, avgDocPerPx * 0.38);
  const row = Math.floor(docY / BRICK_H_DOC);
  const rowOffset = (row & 1) !== 0 ? BRICK_W_DOC * 0.5 : 0;
  const sx = docX + rowOffset;
  const col = Math.floor(sx / BRICK_W_DOC);
  const lx = sx - col * BRICK_W_DOC;
  const ly = docY - row * BRICK_H_DOC;

  const edgeX = Math.min(lx, BRICK_W_DOC - lx);
  const edgeY = Math.min(ly, BRICK_H_DOC - ly);
  const edgeDist = Math.min(edgeX, edgeY);
  const mortarT = 1 - smoothstepRange(mortarHalf * 0.4, mortarHalf * 1.25, edgeDist);

  const h = hash2D((seed ^ 0x42524b) >>> 0, col, row);
  const tone = (((h & 0xff) / 255) - 0.5) * 20;
  const grain =
    (valueNoise2D((seed ^ 0x42524d) >>> 0, docX * 0.32, docY * 0.32) - 0.5) * 10 +
    hash2DBipolar((seed ^ 0x42524e) >>> 0, worldX, worldY) * 3.5;

  const bevel = Math.max(1.0, mortarHalf * 1.4);
  const nwLit = mortarT < 0.5 && (lx < mortarHalf + bevel || ly < mortarHalf + bevel) ? 8 : 0;
  const seShade =
    mortarT < 0.5 && (BRICK_W_DOC - lx < mortarHalf + bevel || BRICK_H_DOC - ly < mortarHalf + bevel)
      ? -8
      : 0;

  const br = palette.brick.r + tone + grain + nwLit + seShade;
  const bg = palette.brick.g + tone * 0.8 + grain * 0.85 + nwLit + seShade;
  const bb = palette.brick.b + tone * 0.65 + grain * 0.75 + nwLit + seShade;

  const shadeMul = 1 + shade * 0.14;
  out.r = (br + (palette.brickMortar.r - br) * mortarT) * shadeMul;
  out.g = (bg + (palette.brickMortar.g - bg) * mortarT) * shadeMul;
  out.b = (bb + (palette.brickMortar.b - bb) * mortarT) * shadeMul;
}

function evaluateSnowInto(
  worldX: number,
  worldY: number,
  docX: number,
  docY: number,
  shade: number,
  seed: number,
  palette: ParsedThemePalette,
  out: RgbColor
): void {
  const driftWarp = valueNoise2D((seed ^ 0x534e57) >>> 0, docX * 0.038, docY * 0.038);
  const driftWave = 0.5 + 0.5 * Math.sin((docX * 0.65 + docY * 0.76) * 0.085 + driftWarp * 4.8);
  const fineDrift = valueNoise2D((seed ^ 0x534e58) >>> 0, docX * 0.14, docY * 0.14);

  const driftShadow = smoothstepRange(0.25, 0.85, driftWave) * 0.4 + (1 - fineDrift) * 0.18;
  const slopeShadow = shade < 0 ? Math.min(0.82, -shade * 0.85) : 0;
  const shadowT = Math.min(0.88, driftShadow + slopeShadow * (1 - driftShadow * 0.4));

  const sparkle = hash2DFloat((seed ^ 0x534e59) >>> 0, worldX, worldY) > 0.96 ? 10 : 0;
  const litBoost = shade > 0 ? shade * 8 : 0;

  out.r = palette.snow.r + (palette.snowShadow.r - palette.snow.r) * shadowT + sparkle + litBoost;
  out.g = palette.snow.g + (palette.snowShadow.g - palette.snow.g) * shadowT + sparkle + litBoost;
  out.b = palette.snow.b + (palette.snowShadow.b - palette.snow.b) * shadowT + sparkle + litBoost;
}

function evaluateSwampInto(
  worldX: number,
  worldY: number,
  docX: number,
  docY: number,
  avgDocPerPx: number,
  shade: number,
  seed: number,
  palette: ParsedThemePalette,
  out: RgbColor
): void {
  const wx = docX + (valueNoise2D((seed ^ 0x535731) >>> 0, docX * 0.04, docY * 0.04) - 0.5) * 8.0;
  const wy = docY + (valueNoise2D((seed ^ 0x535732) >>> 0, docX * 0.04, docY * 0.04) - 0.5) * 8.0;
  const poolN =
    valueNoise2D((seed ^ 0x535733) >>> 0, wx * 0.065, wy * 0.065) * 0.68 +
    valueNoise2D((seed ^ 0x535734) >>> 0, wx * 0.15, wy * 0.15) * 0.32;

  const waterT = 1 - smoothstepRange(0.39, 0.48, poolN);
  const rimT = smoothstepRange(0.36, 0.44, poolN) * (1 - smoothstepRange(0.44, 0.52, poolN));
  const moss = (valueNoise2D((seed ^ 0x535735) >>> 0, docX * 0.18, docY * 0.18) - 0.5) * 16;
  const grain = hash2DBipolar((seed ^ 0x535736) >>> 0, worldX, worldY) * 3.5;

  const turfR = palette.swamp.r + moss + shade * 12 + grain;
  const turfG = palette.swamp.g + moss * 1.05 + shade * 12 + grain;
  const turfB = palette.swamp.b + moss * 0.75 + shade * 10 + grain;

  const deepPool = smoothstepRange(0.39, 0.14, poolN) * 10;
  const poolR = palette.swampWater.r - deepPool;
  const poolG = palette.swampWater.g - deepPool * 0.85;
  const poolB = palette.swampWater.b - deepPool * 0.65;

  let r = turfR + (poolR - turfR) * waterT;
  let g = turfG + (poolG - turfG) * waterT;
  let b = turfB + (poolB - turfB) * waterT;

  if (rimT > 0.01) {
    const rimMix = rimT * 0.24;
    r += (palette.ink.r - r) * rimMix;
    g += (palette.ink.g - g) * rimMix;
    b += (palette.ink.b - b) * rimMix;
  }

  // Deterministic reed tufts inside global cells (never crossing cell borders)
  if (waterT < 0.35) {
    const gx = Math.floor(docX / REED_CELL_DOC);
    const gy = Math.floor(docY / REED_CELL_DOC);
    const j = cellJitter(seed, gx, gy, 0x524545);
    if (j.v < 0.46) {
      const cx = (gx + 0.3 + j.dx * 0.4) * REED_CELL_DOC;
      const cy = (gy + 0.3 + j.dy * 0.4) * REED_CELL_DOC;
      const dx = docX - cx;
      const dy = docY - cy;
      if (Math.abs(dx) <= 2.1 && dy >= -2.1 && dy <= 1.2) {
        const bladeHalfW = Math.min(1.4, Math.max(0.45, avgDocPerPx * 0.32));
        if (
          Math.abs(dx - dy * 0.32) <= bladeHalfW ||
          Math.abs(dx + dy * 0.32) <= bladeHalfW ||
          (Math.abs(dx) <= bladeHalfW && dy >= -1.8)
        ) {
          r += (palette.forestShadow.r - r) * 0.65;
          g += (palette.forestShadow.g - g) * 0.65;
          b += (palette.forestShadow.b - b) * 0.65;
        }
      }
    }
  }

  out.r = r;
  out.g = g;
  out.b = b;
}

function evaluateRockInto(
  worldX: number,
  worldY: number,
  docX: number,
  docY: number,
  shade: number,
  seed: number,
  palette: ParsedThemePalette,
  out: RgbColor
): void {
  const wx = docX + (valueNoise2D((seed ^ 0x524f31) >>> 0, docX * 0.05, docY * 0.05) - 0.5) * 6.0;
  const wy = docY + (valueNoise2D((seed ^ 0x524f32) >>> 0, docX * 0.05, docY * 0.05) - 0.5) * 6.0;
  const n1 = valueNoise2D((seed ^ 0x524f33) >>> 0, wx * 0.09, wy * 0.09);
  const n2 = valueNoise2D((seed ^ 0x524f34) >>> 0, wx * 0.22, wy * 0.22);

  const ridge1 = Math.abs(n1 - 0.5) * 2.0;
  const ridge2 = Math.abs(n2 - 0.5) * 2.0;
  const crackT = Math.max(
    1 - smoothstepRange(0.02, 0.16, ridge1),
    (1 - smoothstepRange(0.02, 0.14, ridge2)) * 0.65
  );

  const facetShift = (n1 - 0.5) * 22 + (n2 - 0.5) * 14;
  const scree = hash2DBipolar((seed ^ 0x524f35) >>> 0, worldX, worldY) * 7.0;
  const litBoost = shade > 0 ? shade * 18 : 0;

  const baseR = palette.rock.r + facetShift + scree + litBoost;
  const baseG = palette.rock.g + facetShift * 0.96 + scree + litBoost;
  const baseB = palette.rock.b + facetShift * 0.92 + scree + litBoost;

  const slopeSh = shade < 0 ? Math.min(0.7, -shade * 0.65) : 0;
  const shadowT = Math.min(0.92, Math.max(crackT * 0.8, slopeSh));

  out.r = baseR + (palette.rockShadow.r - baseR) * shadowT;
  out.g = baseG + (palette.rockShadow.g - baseG) * shadowT;
  out.b = baseB + (palette.rockShadow.b - baseB) * shadowT;
}

function evaluateMeadowInto(
  worldX: number,
  worldY: number,
  docX: number,
  docY: number,
  avgDocPerPx: number,
  shade: number,
  seed: number,
  palette: ParsedThemePalette,
  out: FieldShadeOut
): void {
  const fieldVar = valueNoise2D((seed ^ 0x4d4541) >>> 0, docX * 0.035, docY * 0.035) - 0.5;
  const microVar = valueNoise2D((seed ^ 0x4d4542) >>> 0, docX * 0.16, docY * 0.16) - 0.5;
  const grain = hash2DBipolar((seed ^ 0x4d4543) >>> 0, worldX, worldY) * 3.0;

  let r = palette.meadow.r + fieldVar * 14 + microVar * 8 + shade * 12 + grain;
  let g = palette.meadow.g + fieldVar * 16 + microVar * 9 + shade * 12 + grain;
  let b = palette.meadow.b + fieldVar * 10 + microVar * 6 + shade * 9 + grain;
  let alpha = 0.56;

  // Cartographic 3-blade grass tufts & wildflowers inside global grid cells
  const gx = Math.floor(docX / MEADOW_CELL_DOC);
  const gy = Math.floor(docY / MEADOW_CELL_DOC);
  const j = cellJitter(seed, gx, gy, 0x475253);
  if (j.v < 0.65) {
    const cx = (gx + 0.28 + j.dx * 0.44) * MEADOW_CELL_DOC;
    const cy = (gy + 0.28 + j.dy * 0.44) * MEADOW_CELL_DOC;
    const dx = docX - cx;
    const dy = docY - cy;
    if (Math.abs(dx) <= 2.3 && dy >= -2.1 && dy <= 1.2) {
      const bladeHalfW = Math.min(1.1, Math.max(0.45, avgDocPerPx * 0.3));
      const inCenter = Math.abs(dx) <= bladeHalfW && dy >= -2.0 && dy <= 1.0;
      const inLeft = Math.abs(dx - dy * 0.55 + 0.65) <= bladeHalfW && dy >= -1.6 && dy <= 1.0;
      const inRight = Math.abs(dx + dy * 0.55 - 0.65) <= bladeHalfW && dy >= -1.6 && dy <= 1.0;
      if (inCenter || inLeft || inRight) {
        const tuftMix = 0.82;
        r += (palette.meadowAccent.r - r) * tuftMix;
        g += (palette.meadowAccent.g - g) * tuftMix;
        b += (palette.meadowAccent.b - b) * tuftMix;
        alpha = 0.88;
      }
    }
  } else if (j.v > 0.90) {
    // Subtle sunlit wildflower stipple
    const cx = (gx + 0.35 + j.dx * 0.3) * MEADOW_CELL_DOC;
    const cy = (gy + 0.35 + j.dy * 0.3) * MEADOW_CELL_DOC;
    const dSq = (docX - cx) * (docX - cx) + (docY - cy) * (docY - cy);
    const petalR = Math.max(0.55, avgDocPerPx * 0.42);
    if (dSq <= petalR * petalR) {
      r = palette.mountainCrest.r;
      g = palette.mountainCrest.g;
      b = palette.mountainCrest.b * 0.88;
      alpha = 0.84;
    }
  }

  out.r = r;
  out.g = g;
  out.b = b;
  out.alpha = alpha;
}

function evaluateLavaInto(
  worldX: number,
  worldY: number,
  docX: number,
  docY: number,
  shade: number,
  seed: number,
  palette: ParsedThemePalette,
  out: RgbColor
): void {
  const wx = docX + (valueNoise2D((seed ^ 0x4c4156) >>> 0, docX * 0.045, docY * 0.045) - 0.5) * 9.0;
  const wy = docY + (valueNoise2D((seed ^ 0x4c4157) >>> 0, docX * 0.045, docY * 0.045) - 0.5) * 9.0;
  const n1 = valueNoise2D((seed ^ 0x4c4158) >>> 0, wx * 0.075, wy * 0.075);
  const n2 = valueNoise2D((seed ^ 0x4c4159) >>> 0, wx * 0.145, wy * 0.145);
  const f1 = Math.abs(n1 - 0.5) * 2.0;
  const f2 = Math.abs(n2 - 0.5) * 2.0;
  let fissure = Math.min(f1, f2 * 1.15 + 0.03);

  const caldera = valueNoise2D((seed ^ 0x4c415a) >>> 0, docX * 0.035, docY * 0.035);
  if (caldera > 0.72) {
    const poolFade = smoothstepRange(0.72, 0.88, caldera);
    fissure *= 1 - poolFade * 0.75;
  }

  const grain = hash2DBipolar((seed ^ 0x4c415b) >>> 0, worldX, worldY) * 5.0;
  const relief = shade * 14;
  let r = palette.rockShadow.r * 0.54 + palette.ink.r * 0.24 + relief + grain;
  let g = palette.rockShadow.g * 0.5 + palette.ink.g * 0.22 + relief * 0.8 + grain * 0.85;
  let b = palette.rockShadow.b * 0.5 + palette.ink.b * 0.22 + relief * 0.8 + grain * 0.85;

  const lavaT = 1 - smoothstepRange(0.08, 0.28, fissure);
  if (lavaT > 0) {
    r += (palette.lava.r - r) * lavaT;
    g += (palette.lava.g - g) * lavaT;
    b += (palette.lava.b - b) * lavaT;
  }

  const glowT = 1 - smoothstepRange(0.0, 0.11, fissure);
  if (glowT > 0) {
    r += (palette.lavaGlow.r - r) * glowT;
    g += (palette.lavaGlow.g - g) * glowT;
    b += (palette.lavaGlow.b - b) * glowT;
  }

  out.r = r;
  out.g = g;
  out.b = b;
}

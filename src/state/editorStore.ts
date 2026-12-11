import { useSyncExternalStore } from 'react';
import {
  CameraState,
  clampNumber,
  docDistToMaskPxX,
  docDistToMaskPxY,
  docToMaskX,
  docToMaskY,
  fitCameraToViewport,
  zoomAtPoint
} from '../model/coordinates';
import {
  DirtyRectPx,
  HistoryCommand,
  SetThemeCommand,
  SetTitleCommand,
  TerrainPatchCommand,
  TerrainTilePatch
} from '../model/commands';
import {
  BuildingMaterial,
  BuildingRenderStyle,
  BuildingShape,
  BuildingWealthTier,
  COVER_FIELDS,
  COVER_FOREST,
  COVER_NATURAL,
  CoverToolId,
  CreateEmptyDocumentOptions,
  DEFAULT_LAYER_BUILDINGS_ID,
  DEFAULT_LAYER_LABELS_ID,
  DEFAULT_LAYER_POI_ID,
  DEFAULT_LAYER_TERRAIN_ID,
  DEFAULT_LAYER_VECTORS_ID,
  MapDocument,
  PathKind,
  PlazaCenterpiece,
  PlazaShape,
  WallStyle,
  WallTowerShape,
  createEmptyDocument,
  defaultLayerIdForObject
} from '../model/document';
import { HistoryManager } from '../model/history';
import {
  ReplaceDocumentContentCommand,
  SetCityThemeCommand
} from '../objects/objectCommands';
import { MapTheme } from '../theme/theme';
import {
  getCityThemePalette,
  getMaterialStyle,
  getWealthTierPalette,
  pickDeterministicRoofColor
} from '../city/geometry';
import { PolygonBlockType } from '../city/polygonBlockBuilder';
import { DistrictPresetId } from '../city/smartDistrictBrush';
import { StreetGridStyle } from '../city/streetGridTool';
import { WallDrawMode } from '../city/wallGeometry';
import { CityGeneratorOptions, generateProceduralCity } from '../city/cityGenerator';
import {
  ArchiveImportResult,
  IPersistenceService,
  PersistenceState,
  SavedProjectSummary
} from '../persistence/types';
import {
  BrushShapeMode,
  BrushStrokeParams,
  ITerrainRenderer,
  ITerrainStrokeSession,
  StrokeCommitResult,
  TerrainBrushTool
} from '../terrain/types';
import {
  TERRAIN_DIRTY_ALL,
  TERRAIN_DIRTY_COVER,
  TERRAIN_DIRTY_FOREST,
  TERRAIN_DIRTY_HEIGHT
} from '../terrain/renderer';
import { WorldGeneratorOptions, generateProceduralWorldTerrain } from '../terrain/worldGenerator';

export type EditorTool =
  | 'hand'
  | 'select'
  | TerrainBrushTool
  | 'path'
  | 'poi'
  | 'label'
  | 'district'
  | 'building'
  | 'street'
  | 'streetGrid'
  | 'plaza'
  | 'cityWall';

export type ElevationSubTool = 'raise' | 'plateau' | 'lower' | 'flatten' | 'smooth';
export type CoverSubTool = CoverToolId;
export type DistrictBrushMode = 'paint' | 'block' | 'erase';
export type UrbanStreetKind = 'avenue' | 'road' | 'alley' | 'canal' | 'river';
export type StreetDrawMode = 'smart' | 'freehand';
export type SingleBuildingPresetKind =
  | 'rect'
  | 'l-shape'
  | 'courtyard'
  | 'cathedral'
  | 'tower'
  | 'market'
  | 'bank'
  | 'sawmill';

export type EditorDialogKind =
  | 'newProject'
  | 'openProject'
  | 'exportPdf'
  | 'resizeCanvas'
  | 'generateWorld'
  | 'generateCity'
  | 'deviceTransfer'
  | 'shortcuts'
  | 'conflict'
  | 'storageError'
  | null;

export function isCityObjectTool(tool: EditorTool): boolean {
  return (
    tool === 'district' ||
    tool === 'building' ||
    tool === 'street' ||
    tool === 'streetGrid' ||
    tool === 'plaza' ||
    tool === 'cityWall'
  );
}

export interface EditorStatusNotice {
  tone: 'info' | 'error' | 'success';
  text: string;
}

export interface CursorDocPoint {
  x: number;
  y: number;
}

export const MIN_BRUSH_DIAMETER_DOC = 10;
export const MAX_BRUSH_DIAMETER_DOC = 400;
export const DEFAULT_BRUSH_DIAMETER_DOC = 80;
export const MIN_BRUSH_INTENSITY = 0.05;
export const MAX_BRUSH_INTENSITY = 1.0;
export const DEFAULT_BRUSH_INTENSITY = 0.45;
export const DEFAULT_BRUSH_MODE: BrushShapeMode = 'smart';
export const DEFAULT_BRUSH_ROUGHNESS = 0.65;
export const DEFAULT_PLATEAU_HEIGHT = 185;
export const MIN_CAMERA_SCALE = 0.08;
export const MAX_CAMERA_SCALE = 12;

export function isTerrainBrushTool(tool: EditorTool): tool is TerrainBrushTool {
  return (
    tool === 'land' ||
    tool === 'water' ||
    tool === 'raise' ||
    tool === 'plateau' ||
    tool === 'lower' ||
    tool === 'flatten' ||
    tool === 'smooth' ||
    tool === 'forest' ||
    tool === 'fields' ||
    tool === 'sand' ||
    tool === 'brick' ||
    tool === 'snow' ||
    tool === 'swamp' ||
    tool === 'rock' ||
    tool === 'meadow' ||
    tool === 'lava' ||
    tool === 'natural'
  );
}

export function isLandRequiredBrush(tool: EditorTool): boolean {
  return (
    tool === 'raise' ||
    tool === 'plateau' ||
    tool === 'lower' ||
    tool === 'flatten' ||
    tool === 'smooth' ||
    tool === 'forest' ||
    tool === 'fields' ||
    tool === 'sand' ||
    tool === 'brick' ||
    tool === 'snow' ||
    tool === 'swamp' ||
    tool === 'rock' ||
    tool === 'meadow' ||
    tool === 'lava' ||
    tool === 'natural'
  );
}

function getToolDirtyChannels(tool: TerrainBrushTool): number {
  if (tool === 'land' || tool === 'water') {
    return TERRAIN_DIRTY_ALL;
  }
  if (
    tool === 'raise' ||
    tool === 'lower' ||
    tool === 'flatten' ||
    tool === 'smooth' ||
    tool === 'plateau'
  ) {
    return TERRAIN_DIRTY_HEIGHT;
  }
  if (tool === 'forest' || tool === 'natural') {
    return TERRAIN_DIRTY_COVER | TERRAIN_DIRTY_FOREST;
  }
  if (
    tool === 'fields' ||
    tool === 'sand' ||
    tool === 'swamp' ||
    tool === 'rock' ||
    tool === 'brick' ||
    tool === 'lava'
  ) {
    return TERRAIN_DIRTY_COVER | TERRAIN_DIRTY_HEIGHT | TERRAIN_DIRTY_FOREST;
  }
  return TERRAIN_DIRTY_COVER | TERRAIN_DIRTY_FOREST;
}

function mergeDirtyRects(a: DirtyRectPx | null, b: DirtyRectPx): DirtyRectPx {
  if (!a) return b;
  const x0 = Math.min(a.x, b.x);
  const y0 = Math.min(a.y, b.y);
  const x1 = Math.max(a.x + a.width, b.x + b.width);
  const y1 = Math.max(a.y + a.height, b.y + b.height);
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

export function computeHasLand(doc: MapDocument): boolean {
  const { mask } = doc.terrain;
  for (let i = 0; i < mask.length; i += 1) {
    if (mask[i] > 0) return true;
  }
  return false;
}

export function isBrushSeaOnly(
  doc: MapDocument,
  docX: number,
  docY: number,
  diameterDoc: number
): boolean {
  const { space, terrain } = doc.manifest;
  if (docX < 0 || docY < 0 || docX > space.width || docY > space.height) {
    return false;
  }
  const { widthPx, heightPx, mask } = doc.terrain;
  if (widthPx <= 0 || heightPx <= 0 || mask.length === 0) return false;

  const cx = docToMaskX(docX, space, terrain);
  const cy = docToMaskY(docY, space, terrain);
  const rx = Math.max(0.5, docDistToMaskPxX(diameterDoc / 2, space, terrain));
  const ry = Math.max(0.5, docDistToMaskPxY(diameterDoc / 2, space, terrain));

  const minX = Math.max(0, Math.floor(cx - rx));
  const maxX = Math.min(widthPx - 1, Math.ceil(cx + rx));
  const minY = Math.max(0, Math.floor(cy - ry));
  const maxY = Math.min(heightPx - 1, Math.ceil(cy + ry));
  if (minX > maxX || minY > maxY) return false;

  const stepX = Math.max(1, Math.floor((maxX - minX) / 8));
  const stepY = Math.max(1, Math.floor((maxY - minY) / 8));

  const centerPxX = clampNumber(Math.round(cx), 0, widthPx - 1);
  const centerPxY = clampNumber(Math.round(cy), 0, heightPx - 1);
  if (mask[centerPxY * widthPx + centerPxX] > 0) {
    return false;
  }

  for (let y = minY; y <= maxY; y += stepY) {
    const dy = (y - cy) / ry;
    for (let x = minX; x <= maxX; x += stepX) {
      const dx = (x - cx) / rx;
      if (dx * dx + dy * dy <= 1.0) {
        if (mask[y * widthPx + x] > 0) {
          return false;
        }
      }
    }
  }
  return true;
}

function isEditableElement(el: unknown): boolean {
  if (!el || typeof el !== 'object') return false;
  const node = el as {
    tagName?: string;
    isContentEditable?: boolean;
    getAttribute?: (name: string) => string | null;
    closest?: (selector: string) => unknown;
  };
  const tag = typeof node.tagName === 'string' ? node.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  if (node.isContentEditable === true) {
    return true;
  }
  if (typeof node.getAttribute === 'function') {
    const attr = node.getAttribute('contenteditable');
    if (attr === '' || attr === 'true' || attr === 'plaintext-only') {
      return true;
    }
  }
  if (typeof node.closest === 'function') {
    if (node.closest('[contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]')) {
      return true;
    }
  }
  return false;
}

export function shouldIgnoreShortcut(target: EventTarget | null): boolean {
  if (isEditableElement(target)) return true;
  if (typeof document !== 'undefined' && isEditableElement(document.activeElement)) {
    return true;
  }
  return false;
}

/* -------------------------------------------------------------------------- */
/* Preferenze locali dispositivo e fallback leggeri                          */
/* -------------------------------------------------------------------------- */

const PENCIL_ONLY_STORAGE_KEY = 'cartografo:pencilOnlyMode';
const PRESSURE_SENSITIVITY_STORAGE_KEY = 'cartografo:pressureSensitivity';

function readStoredBoolean(key: string, defaultValue: boolean): boolean {
  try {
    if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') {
      return defaultValue;
    }
    const raw = window.localStorage.getItem(key);
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    return defaultValue;
  } catch {
    return defaultValue;
  }
}

function writeStoredBoolean(key: string, value: boolean): void {
  try {
    if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') {
      return;
    }
    window.localStorage.setItem(key, value ? 'true' : 'false');
  } catch {
    // Modalità privata o storage disabilitato
  }
}

const FALLBACK_TILE_SIZE = 64;

interface FallbackTileSnapshot {
  tx: number;
  ty: number;
  x: number;
  y: number;
  width: number;
  height: number;
  beforeMask: Uint8Array;
  beforeHeight: Uint8Array;
  beforeCover: Uint8Array;
}

const TOOL_LABELS: Record<TerrainBrushTool, string> = {
  land: 'Pennellata Terra',
  water: 'Pennellata Acqua',
  raise: 'Alza picchi',
  plateau: 'Altopiano',
  lower: 'Abbassa rilievo',
  flatten: 'Appiattisci rilievo',
  smooth: 'Ammorbidisci rilievo',
  forest: 'Copertura Foresta',
  fields: 'Copertura Campi',
  sand: 'Copertura Sabbia',
  brick: 'Copertura Mattoni',
  snow: 'Copertura Neve',
  swamp: 'Copertura Palude',
  rock: 'Copertura Roccia',
  meadow: 'Copertura Prateria',
  lava: 'Copertura Lava',
  natural: 'Copertura Naturale'
};

export class FallbackTerrainStrokeSession implements ITerrainStrokeSession {
  private active = false;
  private params: BrushStrokeParams | null = null;
  private lastDocX = 0;
  private lastDocY = 0;
  private lastPressure: number | undefined = undefined;
  private tiles = new Map<string, FallbackTileSnapshot>();
  private dirtyRect: DirtyRectPx | null = null;

  isActive(): boolean {
    return this.active;
  }

  beginStroke(
    doc: MapDocument,
    params: BrushStrokeParams,
    startDocX: number,
    startDocY: number,
    pressure?: number
  ): DirtyRectPx | null {
    this.active = true;
    this.params = { ...params };
    this.lastDocX = startDocX;
    this.lastDocY = startDocY;
    this.lastPressure =
      pressure !== undefined && Number.isFinite(pressure) ? clampNumber(pressure, 0.02, 1.0) : undefined;
    this.tiles.clear();
    this.dirtyRect = null;
    return this.stampCircle(doc, startDocX, startDocY, this.lastPressure);
  }

  addPoint(doc: MapDocument, docX: number, docY: number, pressure?: number): DirtyRectPx | null {
    if (!this.active || !this.params) return null;
    const pEnd =
      pressure !== undefined && Number.isFinite(pressure) ? clampNumber(pressure, 0.02, 1.0) : undefined;
    const pStart = this.lastPressure ?? pEnd;
    this.lastPressure = pEnd;

    const dx = docX - this.lastDocX;
    const dy = docY - this.lastDocY;
    const dist = Math.hypot(dx, dy);
    const stepDoc = Math.max(1, this.params.diameterDoc * (pEnd !== undefined ? 0.1 : 0.14));
    const steps = Math.max(1, Math.ceil(dist / stepDoc));

    let combined: DirtyRectPx | null = null;
    for (let i = 1; i <= steps; i += 1) {
      const t = i / steps;
      const px = this.lastDocX + dx * t;
      const py = this.lastDocY + dy * t;
      const pAtStep =
        pStart !== undefined && pEnd !== undefined ? pStart + (pEnd - pStart) * t : (pEnd ?? pStart);
      const rect = this.stampCircle(doc, px, py, pAtStep);
      if (rect) {
        combined = combined ? mergeRects(combined, rect) : rect;
      }
    }
    this.lastDocX = docX;
    this.lastDocY = docY;
    return combined;
  }

  commit(doc: MapDocument): StrokeCommitResult | null {
    if (!this.active || !this.params) return null;
    const params = this.params;
    const patches: TerrainTilePatch[] = [];
    const { widthPx, mask, height, cover } = doc.terrain;

    for (const tile of this.tiles.values()) {
      const len = tile.width * tile.height;
      const afterMask = new Uint8Array(len);
      const afterHeight = new Uint8Array(len);
      const afterCover = new Uint8Array(len);
      let changed = false;

      for (let row = 0; row < tile.height; row += 1) {
        const srcStart = (tile.y + row) * widthPx + tile.x;
        const dstStart = row * tile.width;
        afterMask.set(mask.subarray(srcStart, srcStart + tile.width), dstStart);
        afterHeight.set(height.subarray(srcStart, srcStart + tile.width), dstStart);
        afterCover.set(cover.subarray(srcStart, srcStart + tile.width), dstStart);
      }

      for (let i = 0; i < len; i += 1) {
        if (
          afterMask[i] !== tile.beforeMask[i] ||
          afterHeight[i] !== tile.beforeHeight[i] ||
          afterCover[i] !== tile.beforeCover[i]
        ) {
          changed = true;
          break;
        }
      }

      if (changed) {
        patches.push({
          x: tile.x,
          y: tile.y,
          width: tile.width,
          height: tile.height,
          beforeMask: tile.beforeMask,
          afterMask,
          beforeHeight: tile.beforeHeight,
          afterHeight,
          beforeCover: tile.beforeCover,
          afterCover
        });
      }
    }

    const dirtyRect = this.dirtyRect;
    this.reset();
    if (patches.length === 0 || !dirtyRect) return null;

    return {
      command: new TerrainPatchCommand(TOOL_LABELS[params.tool], dirtyRect, patches),
      dirtyRect
    };
  }

  cancel(doc: MapDocument): DirtyRectPx | null {
    if (!this.active) return null;
    const { widthPx, mask, height, cover } = doc.terrain;
    for (const tile of this.tiles.values()) {
      for (let row = 0; row < tile.height; row += 1) {
        const dstStart = (tile.y + row) * widthPx + tile.x;
        const srcStart = row * tile.width;
        mask.set(tile.beforeMask.subarray(srcStart, srcStart + tile.width), dstStart);
        height.set(tile.beforeHeight.subarray(srcStart, srcStart + tile.width), dstStart);
        cover.set(tile.beforeCover.subarray(srcStart, srcStart + tile.width), dstStart);
      }
    }
    const dirtyRect = this.dirtyRect;
    this.reset();
    return dirtyRect;
  }

  private reset(): void {
    this.active = false;
    this.params = null;
    this.lastPressure = undefined;
    this.tiles.clear();
    this.dirtyRect = null;
  }

  private ensureTile(doc: MapDocument, tx: number, ty: number): void {
    const key = `${tx},${ty}`;
    if (this.tiles.has(key)) return;

    const x = tx * FALLBACK_TILE_SIZE;
    const y = ty * FALLBACK_TILE_SIZE;
    const width = Math.min(FALLBACK_TILE_SIZE, doc.terrain.widthPx - x);
    const height = Math.min(FALLBACK_TILE_SIZE, doc.terrain.heightPx - y);
    if (width <= 0 || height <= 0) return;

    const len = width * height;
    const beforeMask = new Uint8Array(len);
    const beforeHeight = new Uint8Array(len);
    const beforeCover = new Uint8Array(len);

    const { widthPx, mask, height: hBuf, cover } = doc.terrain;
    for (let row = 0; row < height; row += 1) {
      const srcStart = (y + row) * widthPx + x;
      const dstStart = row * width;
      beforeMask.set(mask.subarray(srcStart, srcStart + width), dstStart);
      beforeHeight.set(hBuf.subarray(srcStart, srcStart + width), dstStart);
      beforeCover.set(cover.subarray(srcStart, srcStart + width), dstStart);
    }

    this.tiles.set(key, {
      tx,
      ty,
      x,
      y,
      width,
      height,
      beforeMask,
      beforeHeight,
      beforeCover
    });
  }

  private stampCircle(doc: MapDocument, docX: number, docY: number, pressure?: number): DirtyRectPx | null {
    if (!this.params) return null;
    const { space, terrain } = doc.manifest;
    const cx = docToMaskX(docX, space, terrain);
    const cy = docToMaskY(docY, space, terrain);
    const pCurve =
      pressure !== undefined && Number.isFinite(pressure)
        ? Math.pow(clampNumber(pressure, 0.02, 1.0), 0.75)
        : undefined;
    const effDiameterDoc =
      pCurve !== undefined ? Math.max(1.5, this.params.diameterDoc * (0.45 + 0.75 * pCurve)) : this.params.diameterDoc;
    const effIntensity =
      pCurve !== undefined
        ? clampNumber(this.params.intensity * (0.28 + 0.92 * pCurve), 0.05, 1.0)
        : this.params.intensity;
    const rx = Math.max(0.5, docDistToMaskPxX(effDiameterDoc / 2, space, terrain));
    const ry = Math.max(0.5, docDistToMaskPxY(effDiameterDoc / 2, space, terrain));

    const minX = Math.max(0, Math.floor(cx - rx));
    const maxX = Math.min(doc.terrain.widthPx - 1, Math.ceil(cx + rx));
    const minY = Math.max(0, Math.floor(cy - ry));
    const maxY = Math.min(doc.terrain.heightPx - 1, Math.ceil(cy + ry));
    if (minX > maxX || minY > maxY) return null;

    const minTx = Math.floor(minX / FALLBACK_TILE_SIZE);
    const maxTx = Math.floor(maxX / FALLBACK_TILE_SIZE);
    const minTy = Math.floor(minY / FALLBACK_TILE_SIZE);
    const maxTy = Math.floor(maxY / FALLBACK_TILE_SIZE);
    for (let ty = minTy; ty <= maxTy; ty += 1) {
      for (let tx = minTx; tx <= maxTx; tx += 1) {
        this.ensureTile(doc, tx, ty);
      }
    }

    const { widthPx, mask, height, cover } = doc.terrain;
    const tool = this.params.tool;
    const deltaMax = Math.max(1, Math.round(effIntensity * 20));

    for (let y = minY; y <= maxY; y += 1) {
      const dy = (y - cy) / ry;
      for (let x = minX; x <= maxX; x += 1) {
        const dx = (x - cx) / rx;
        const d2 = dx * dx + dy * dy;
        if (d2 > 1.0) continue;

        const idx = y * widthPx + x;
        const falloff = Math.max(0, 1 - Math.sqrt(d2));

        if (tool === 'land') {
          mask[idx] = 255;
        } else if (tool === 'water') {
          mask[idx] = 0;
          height[idx] = 0;
          cover[idx] = COVER_NATURAL;
        } else if (mask[idx] > 0) {
          if (tool === 'raise') {
            height[idx] = Math.min(255, height[idx] + Math.max(1, Math.round(deltaMax * falloff)));
          } else if (tool === 'plateau') {
            const target = this.params.targetHeight ?? DEFAULT_PLATEAU_HEIGHT;
            height[idx] = Math.min(
              255,
              Math.max(0, Math.round(height[idx] + (target - height[idx]) * falloff * effIntensity))
            );
          } else if (tool === 'lower') {
            height[idx] = Math.max(0, height[idx] - Math.max(1, Math.round(deltaMax * falloff)));
          } else if (tool === 'forest') {
            cover[idx] = COVER_FOREST;
          } else if (tool === 'fields') {
            cover[idx] = COVER_FIELDS;
          } else if (tool === 'natural') {
            cover[idx] = COVER_NATURAL;
          }
        }
      }
    }

    const rect: DirtyRectPx = {
      x: minX,
      y: minY,
      width: maxX - minX + 1,
      height: maxY - minY + 1
    };
    this.dirtyRect = this.dirtyRect ? mergeRects(this.dirtyRect, rect) : rect;
    return rect;
  }
}

function mergeRects(a: DirtyRectPx, b: DirtyRectPx): DirtyRectPx {
  const minX = Math.min(a.x, b.x);
  const minY = Math.min(a.y, b.y);
  const maxX = Math.max(a.x + a.width, b.x + b.width);
  const maxY = Math.max(a.y + a.height, b.y + b.height);
  return {
    x: minX,
    y: minY,
    width: maxX - minX,
    height: maxY - minY
  };
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return [168, 200, 198];
  const n = Number.parseInt(clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export class FallbackTerrainRenderer implements ITerrainRenderer {
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private width = 0;
  private height = 0;

  renderFull(doc: MapDocument): void {
    this.renderRegion(doc, {
      x: 0,
      y: 0,
      width: doc.terrain.widthPx,
      height: doc.terrain.heightPx
    });
  }

  renderRegion(doc: MapDocument, dirtyRect: DirtyRectPx): void {
    if (typeof document === 'undefined') return;
    const { widthPx, heightPx, mask, height: elev, cover } = doc.terrain;
    if (!this.canvas || this.width !== widthPx || this.height !== heightPx) {
      this.canvas = document.createElement('canvas');
      this.canvas.width = widthPx;
      this.canvas.height = heightPx;
      this.ctx = this.canvas.getContext('2d');
      this.width = widthPx;
      this.height = heightPx;
    }
    if (!this.ctx) return;

    const x0 = Math.max(0, dirtyRect.x);
    const y0 = Math.max(0, dirtyRect.y);
    const x1 = Math.min(widthPx, dirtyRect.x + dirtyRect.width);
    const y1 = Math.min(heightPx, dirtyRect.y + dirtyRect.height);
    const rw = x1 - x0;
    const rh = y1 - y0;
    if (rw <= 0 || rh <= 0) return;

    const imgData = this.ctx.createImageData(rw, rh);
    const data = imgData.data;

    const seaRgb = hexToRgb(doc.theme.colors.sea);
    const beachRgb = hexToRgb(doc.theme.colors.beach);
    const landRgb = hexToRgb(doc.theme.colors.land);
    const hillRgb = hexToRgb(doc.theme.colors.hill);
    const mountainRgb = hexToRgb(doc.theme.colors.mountain);
    const forestRgb = hexToRgb(doc.theme.colors.forest);
    const fieldsRgb = hexToRgb(doc.theme.colors.fields);

    for (let row = 0; row < rh; row += 1) {
      const sy = y0 + row;
      for (let col = 0; col < rw; col += 1) {
        const sx = x0 + col;
        const srcIdx = sy * widthPx + sx;
        const dstIdx = (row * rw + col) * 4;

        if (mask[srcIdx] === 0) {
          data[dstIdx] = seaRgb[0];
          data[dstIdx + 1] = seaRgb[1];
          data[dstIdx + 2] = seaRgb[2];
          data[dstIdx + 3] = 255;
          continue;
        }

        const h = elev[srcIdx];
        let rgb = landRgb;
        if (h <= doc.theme.elevation.beachMaxHeight) {
          rgb = beachRgb;
        } else if (h > doc.theme.elevation.hillMaxHeight) {
          rgb = mountainRgb;
        } else if (h > doc.theme.elevation.plainMaxHeight) {
          rgb = hillRgb;
        }

        const cov = cover[srcIdx];
        if (cov === COVER_FOREST) {
          rgb = [
            Math.round(rgb[0] * 0.45 + forestRgb[0] * 0.55),
            Math.round(rgb[1] * 0.45 + forestRgb[1] * 0.55),
            Math.round(rgb[2] * 0.45 + forestRgb[2] * 0.55)
          ];
        } else if (cov === COVER_FIELDS) {
          rgb = [
            Math.round(rgb[0] * 0.4 + fieldsRgb[0] * 0.6),
            Math.round(rgb[1] * 0.4 + fieldsRgb[1] * 0.6),
            Math.round(rgb[2] * 0.4 + fieldsRgb[2] * 0.6)
          ];
        }

        data[dstIdx] = rgb[0];
        data[dstIdx + 1] = rgb[1];
        data[dstIdx + 2] = rgb[2];
        data[dstIdx + 3] = 255;
      }
    }

    this.ctx.putImageData(imgData, x0, y0);
  }

  getCanvas(): HTMLCanvasElement | null {
    return this.canvas;
  }

  getPixelData(): { width: number; height: number; rgba: Uint8ClampedArray } {
    if (!this.ctx || !this.canvas) {
      return { width: 0, height: 0, rgba: new Uint8ClampedArray(0) };
    }
    const img = this.ctx.getImageData(0, 0, this.canvas.width, this.canvas.height);
    return { width: this.canvas.width, height: this.canvas.height, rgba: img.data };
  }

  dispose(): void {
    this.canvas = null;
    this.ctx = null;
  }
}

export class FallbackPersistenceService implements IPersistenceService {
  private state: PersistenceState = { status: 'idle', savedRevision: 0 };
  private listeners = new Set<(state: PersistenceState) => void>();
  private projects = new Map<string, { document: MapDocument; extraAssetBlobs: Map<string, Blob>; updatedAt: number }>();

  subscribe(listener: (state: PersistenceState) => void): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getState(): PersistenceState {
    return this.state;
  }

  scheduleSave(doc: MapDocument, extraAssets?: Map<string, Blob>): void {
    void this.flushNow(doc, extraAssets);
  }

  async flushNow(doc: MapDocument, extraAssets?: Map<string, Blob>): Promise<void> {
    this.projects.set(doc.manifest.id, {
      document: doc,
      extraAssetBlobs: extraAssets ? new Map(extraAssets) : new Map(),
      updatedAt: Date.now()
    });
    this.state = {
      status: 'saved',
      savedRevision: doc.manifest.revision
    };
    this.emit();
  }

  async loadProject(id: string): Promise<{ document: MapDocument; extraAssetBlobs: Map<string, Blob> } | null> {
    const found = this.projects.get(id);
    return found ? { document: found.document, extraAssetBlobs: found.extraAssetBlobs } : null;
  }

  async listProjects(): Promise<SavedProjectSummary[]> {
    return Array.from(this.projects.values())
      .map((entry) => ({
        id: entry.document.manifest.id,
        title: entry.document.manifest.title,
        revision: entry.document.manifest.revision,
        updatedAt: entry.updatedAt,
        page: { ...entry.document.manifest.page }
      }))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async deleteProject(id: string): Promise<void> {
    this.projects.delete(id);
  }

  async saveAsCopy(doc: MapDocument, extraAssets?: Map<string, Blob>): Promise<MapDocument> {
    const copy = createEmptyDocument({
      kind: doc.manifest.kind,
      title: `${doc.manifest.title} (copia)`,
      page: { ...doc.manifest.page },
      widthPx: doc.terrain.widthPx,
      heightPx: doc.terrain.heightPx,
      seed: doc.manifest.terrain.seed,
      theme: doc.theme,
      assets: doc.manifest.assets
    });
    copy.terrain.mask.set(doc.terrain.mask);
    copy.terrain.height.set(doc.terrain.height);
    copy.terrain.cover.set(doc.terrain.cover);
    copy.manifest.objects = doc.manifest.objects.map((o) => ({ ...o }));
    copy.manifest.revision = 1;
    await this.flushNow(copy, extraAssets);
    return copy;
  }

  async exportArchive(doc: MapDocument): Promise<Uint8Array> {
    return new TextEncoder().encode(JSON.stringify(doc.manifest));
  }

  async importArchive(): Promise<ArchiveImportResult> {
    throw new Error('Servizio di importazione archivio non collegato.');
  }

  dispose(): void {
    this.listeners.clear();
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }
}

/* -------------------------------------------------------------------------- */
/* EditorStore                                                                */
/* -------------------------------------------------------------------------- */

export interface EditorStoreOptions {
  initialDocument?: MapDocument;
  initialExtraAssets?: Map<string, Blob>;
  strokeSession?: ITerrainStrokeSession;
  renderer?: ITerrainRenderer;
  persistence?: IPersistenceService;
  maxHistoryBytes?: number;
}

export type InspectorTab = 'tool' | 'layers' | 'objects';
export type PoiBrushMode = 'single' | 'scatter';

export interface EditorSnapshot {
  doc: MapDocument;
  activeTool: EditorTool;
  lastElevationTool: ElevationSubTool;
  lastCoverTool: CoverSubTool;
  brushDiameterDoc: number;
  brushIntensity: number;
  brushMode: BrushShapeMode;
  brushRoughness: number;
  plateauTargetHeight: number;
  poiAutoLabel: boolean;
  pencilOnlyMode: boolean;
  pressureSensitivity: boolean;
  inspectorTab: InspectorTab;
  activeLayerId: string;
  poiPlacementScale: number;
  poiBrushMode: PoiBrushMode;
  poiScatterRadiusDoc: number;
  poiScatterDensity: number;
  pathKind: PathKind;
  pathStrokeWidthDoc: number;
  pathColor: string;
  pathSmooth: boolean;
  pathDashed: boolean;
  pathTapered: boolean;
  districtMode: DistrictBrushMode;
  districtPreset: DistrictPresetId;
  districtBlockType: PolygonBlockType;
  districtWealthTier: BuildingWealthTier;
  districtMaterial: BuildingMaterial;
  districtWingDepthDoc: number;
  districtAdaptPerimeter: boolean;
  districtDiameterDoc: number;
  districtDensity: number;
  districtBuildingScale: number;
  districtIrregularity: number;
  districtRenderStyle: 'auto' | BuildingRenderStyle;
  buildingPresetKind: SingleBuildingPresetKind;
  buildingShape: BuildingShape;
  buildingWidthDoc: number;
  buildingHeightDoc: number;
  buildingRotationDeg: number;
  buildingRoofColor: string;
  buildingWealthTier: BuildingWealthTier;
  buildingMaterial: BuildingMaterial;
  buildingAutoAlign: boolean;
  buildingRenderStyle: 'auto' | BuildingRenderStyle;
  streetPathKind: UrbanStreetKind;
  streetStrokeWidthDoc: number;
  streetSnapEnabled: boolean;
  streetDrawMode: StreetDrawMode;
  streetHugEnabled: boolean;
  streetGridStyle: StreetGridStyle;
  streetGridSpacingDoc: number;
  streetGridAngleDeg: number;
  streetGridAutoFill: boolean;
  plazaShape: PlazaShape;
  plazaSizeDoc: number;
  plazaCenterpiece: PlazaCenterpiece;
  plazaClearBuildings: boolean;
  wallStrokeWidthDoc: number;
  wallTowerSpacingDoc: number;
  wallAutoTowers: boolean;
  wallAutoGates: boolean;
  wallDrawMode: WallDrawMode;
  wallStyle: WallStyle;
  wallTowerShape: WallTowerShape;
  wallArcFaceted: boolean;
  wallInvertSide: boolean;
  camera: CameraState;
  viewportSize: { width: number; height: number };
  hasInitialFit: boolean;
  canUndo: boolean;
  canRedo: boolean;
  nextUndoLabel?: string;
  nextRedoLabel?: string;
  selectedObjectId: string | null;
  activePoiId: string | null;
  hasLand: boolean;
  spacePanActive: boolean;
  seaOnlyHintVisible: boolean;
  activeDialog: EditorDialogKind;
  propertiesDrawerOpen: boolean;
  persistenceState: PersistenceState;
  statusNotice: EditorStatusNotice | null;
  terrainRenderTick: number;
  documentVersionTick: number;
}

export class EditorStore {
  private doc: MapDocument;
  private extraAssetBlobs: Map<string, Blob>;
  private readonly history: HistoryManager;
  private readonly strokeSession: ITerrainStrokeSession;
  private readonly renderer: ITerrainRenderer;
  private readonly persistence: IPersistenceService;
  private unsubPersistence: (() => void) | null = null;

  private activeTool: EditorTool = 'land';
  private lastElevationTool: ElevationSubTool = 'raise';
  private lastCoverTool: CoverSubTool = 'forest';
  private brushDiameterDoc = DEFAULT_BRUSH_DIAMETER_DOC;
  private brushIntensity = DEFAULT_BRUSH_INTENSITY;
  private brushMode: BrushShapeMode = DEFAULT_BRUSH_MODE;
  private brushRoughness = DEFAULT_BRUSH_ROUGHNESS;
  private plateauTargetHeight = DEFAULT_PLATEAU_HEIGHT;
  private poiAutoLabel = false;
  private pencilOnlyMode = readStoredBoolean(PENCIL_ONLY_STORAGE_KEY, false);
  private pressureSensitivity = readStoredBoolean(PRESSURE_SENSITIVITY_STORAGE_KEY, true);

  private inspectorTab: InspectorTab = 'tool';
  private activeLayerId = DEFAULT_LAYER_TERRAIN_ID;
  private poiPlacementScale = 1.0;
  private poiBrushMode: PoiBrushMode = 'single';
  private poiScatterRadiusDoc = 140;
  private poiScatterDensity = 4;
  private pathKind: PathKind = 'river';
  private pathStrokeWidthDoc = 11;
  private pathColor: string;
  private pathSmooth = true;
  private pathDashed = false;
  private pathTapered = true;

  private districtMode: DistrictBrushMode = 'paint';
  private districtPreset: DistrictPresetId = 'residential';
  private districtBlockType: PolygonBlockType = 'burgage';
  private districtWealthTier: BuildingWealthTier = 2;
  private districtMaterial: BuildingMaterial = 'stone';
  private districtWingDepthDoc = 38;
  private districtAdaptPerimeter = true;
  private districtDiameterDoc = 110;
  private districtDensity = 0.72;
  private districtBuildingScale = 1.0;
  private districtIrregularity = 0.35;
  private districtRenderStyle: 'auto' | BuildingRenderStyle = 'auto';

  private buildingPresetKind: SingleBuildingPresetKind = 'rect';
  private buildingShape: BuildingShape = 'rect';
  private buildingWidthDoc = 42;
  private buildingHeightDoc = 28;
  private buildingRotationDeg = 0;
  private buildingRoofColor: string;
  private buildingWealthTier: BuildingWealthTier = 2;
  private buildingMaterial: BuildingMaterial = 'stone';
  private buildingAutoAlign = true;
  private buildingRenderStyle: 'auto' | BuildingRenderStyle = 'auto';

  private streetPathKind: UrbanStreetKind = 'road';
  private streetStrokeWidthDoc = 10;
  private streetSnapEnabled = true;
  private streetDrawMode: StreetDrawMode = 'smart';
  private streetHugEnabled = true;
  private streetGridStyle: StreetGridStyle = 'orthogonal';
  private streetGridSpacingDoc = 112;
  private streetGridAngleDeg = 0;
  private streetGridAutoFill = true;

  private plazaShape: PlazaShape = 'rect';
  private plazaSizeDoc = 86;
  private plazaCenterpiece: PlazaCenterpiece = 'fountain';
  private plazaClearBuildings = true;

  private wallStrokeWidthDoc = 13;
  private wallTowerSpacingDoc = 110;
  private wallAutoTowers = true;
  private wallAutoGates = true;
  private wallDrawMode: WallDrawMode = 'polyline';
  private wallStyle: WallStyle = 'stone';
  private wallTowerShape: WallTowerShape = 'round';
  private wallArcFaceted = false;
  private wallInvertSide = false;

  private camera: CameraState = { offsetX: 0, offsetY: 0, scale: 1 };
  private viewportSize = { width: 0, height: 0 };
  private hasInitialFit = false;

  private selectedObjectId: string | null = null;
  private activePoiId: string | null = null;
  private hasLand = false;
  private spacePanActive = false;
  private seaOnlyHintVisible = false;
  private activeDialog: EditorDialogKind = null;
  private propertiesDrawerOpen = false;
  private persistenceState: PersistenceState;
  private statusNotice: EditorStatusNotice | null = null;
  private terrainRenderTick = 0;
  private documentVersionTick = 0;
  private pendingDirtyRect: DirtyRectPx | null = null;
  private pendingDirtyChannels = 0;
  private strokeRafId: number | null = null;
  private lastAlertedStatus: PersistenceState['status'] = 'idle';

  private listeners = new Set<() => void>();
  private terrainRedrawListeners = new Set<() => void>();
  private cursorListeners = new Set<() => void>();
  private cursorDoc: CursorDocPoint | null = null;
  private snapshot: EditorSnapshot;

  constructor(options: EditorStoreOptions = {}) {
    this.doc = options.initialDocument ?? createEmptyDocument();
    this.extraAssetBlobs = options.initialExtraAssets ? new Map(options.initialExtraAssets) : new Map();
    this.pathColor = this.doc.theme.colors.pathRiver;
    this.buildingRoofColor = pickDeterministicRoofColor(this.doc.theme, 0);
    if (this.doc.manifest.kind === 'city') {
      this.activeTool = 'district';
      this.activeLayerId = DEFAULT_LAYER_BUILDINGS_ID;
    }
    this.ensureValidActiveLayer();
    this.history = new HistoryManager(options.maxHistoryBytes);
    this.strokeSession = options.strokeSession ?? new FallbackTerrainStrokeSession();
    this.renderer = options.renderer ?? new FallbackTerrainRenderer();
    this.persistence = options.persistence ?? new FallbackPersistenceService();
    this.persistenceState = this.persistence.getState();
    this.hasLand = computeHasLand(this.doc);

    this.renderer.renderFull(this.doc);
    this.terrainRenderTick = 1;

    this.snapshot = this.buildSnapshot();

    this.unsubPersistence = this.persistence.subscribe((nextState) => {
      const prevStatus = this.lastAlertedStatus;
      this.persistenceState = nextState;
      this.lastAlertedStatus = nextState.status;

      if (nextState.status === 'conflict' && prevStatus !== 'conflict') {
        this.activeDialog = 'conflict';
      } else if (nextState.status === 'error' && prevStatus !== 'error') {
        const msg = nextState.errorMessage?.toLowerCase() ?? '';
        if (msg.includes('spazio') || msg.includes('quota')) {
          this.activeDialog = 'storageError';
        }
      }
      this.notify();
    });
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  subscribeTerrainRedraw = (listener: () => void): (() => void) => {
    this.terrainRedrawListeners.add(listener);
    return () => {
      this.terrainRedrawListeners.delete(listener);
    };
  };

  subscribeCursor = (listener: () => void): (() => void) => {
    this.cursorListeners.add(listener);
    return () => {
      this.cursorListeners.delete(listener);
    };
  };

  getCursorDoc = (): CursorDocPoint | null => {
    return this.cursorDoc;
  };

  setCursorDoc(point: CursorDocPoint | null): void {
    if (!point) {
      if (this.cursorDoc === null) return;
      this.cursorDoc = null;
      for (const listener of this.cursorListeners) {
        listener();
      }
      return;
    }
    const nextX = Math.round(point.x);
    const nextY = Math.round(point.y);
    if (
      this.cursorDoc &&
      Math.round(this.cursorDoc.x) === nextX &&
      Math.round(this.cursorDoc.y) === nextY
    ) {
      return;
    }
    this.cursorDoc = { x: point.x, y: point.y };
    for (const listener of this.cursorListeners) {
      listener();
    }
  }

  getSnapshot = (): EditorSnapshot => {
    return this.snapshot;
  };

  getDocument(): MapDocument {
    return this.doc;
  }

  getRenderer(): ITerrainRenderer {
    return this.renderer;
  }

  getStrokeSession(): ITerrainStrokeSession {
    return this.strokeSession;
  }

  getPersistence(): IPersistenceService {
    return this.persistence;
  }

  getExtraAssetBlobs(): Map<string, Blob> {
    return this.extraAssetBlobs;
  }

  getEffectiveTool(): EditorTool {
    return this.spacePanActive ? 'hand' : this.activeTool;
  }

  /* ---------------------------------------------------------------------- */
  /* Strumenti, pennello e stato UI                                         */
  /* ---------------------------------------------------------------------- */

  setTool(tool: EditorTool): void {
    if (this.strokeSession.isActive()) {
      this.cancelTerrainStroke();
    }
    this.activeTool = tool;
    if (
      tool === 'raise' ||
      tool === 'plateau' ||
      tool === 'lower' ||
      tool === 'flatten' ||
      tool === 'smooth'
    ) {
      this.lastElevationTool = tool;
    } else if (
      tool === 'forest' ||
      tool === 'fields' ||
      tool === 'sand' ||
      tool === 'brick' ||
      tool === 'snow' ||
      tool === 'swamp' ||
      tool === 'rock' ||
      tool === 'meadow' ||
      tool === 'lava' ||
      tool === 'natural'
    ) {
      this.lastCoverTool = tool;
    }
    if (!isLandRequiredBrush(tool)) {
      this.seaOnlyHintVisible = false;
    }
    if (tool === 'poi' && this.activePoiId === null) {
      this.activePoiId = 'poi-settlement';
    }

    const layers = this.doc.manifest.layers;
    const currentLayer = layers.find((l) => l.id === this.activeLayerId);
    if (!currentLayer || currentLayer.kind !== 'custom') {
      let semanticId: string | null = null;
      if (isTerrainBrushTool(tool)) {
        semanticId = DEFAULT_LAYER_TERRAIN_ID;
      } else if (tool === 'district' || tool === 'building') {
        semanticId = DEFAULT_LAYER_BUILDINGS_ID;
      } else if (
        tool === 'path' ||
        tool === 'street' ||
        tool === 'streetGrid' ||
        tool === 'plaza' ||
        tool === 'cityWall'
      ) {
        semanticId = DEFAULT_LAYER_VECTORS_ID;
      } else if (tool === 'poi') {
        semanticId = DEFAULT_LAYER_POI_ID;
      } else if (tool === 'label') {
        semanticId = DEFAULT_LAYER_LABELS_ID;
      }
      if (semanticId && layers.some((l) => l.id === semanticId)) {
        this.activeLayerId = semanticId;
      }
    }
    this.notify();
  }

  setInspectorTab(tab: InspectorTab): void {
    if (this.inspectorTab === tab) return;
    this.inspectorTab = tab;
    this.notify();
  }

  setActiveLayerId(layerId: string): void {
    if (!this.doc.manifest.layers.some((l) => l.id === layerId)) return;
    if (this.activeLayerId === layerId) return;
    this.activeLayerId = layerId;
    this.notify();
  }

  private ensureValidActiveLayer(): void {
    const layers = this.doc.manifest.layers;
    if (!layers.some((l) => l.id === this.activeLayerId)) {
      const firstEditable = layers.find((l) => l.kind !== 'terrain') ?? layers[0];
      if (firstEditable) {
        this.activeLayerId = firstEditable.id;
      }
    }
  }

  resolveTargetLayerIdForNewObject(
    type: 'stamp' | 'label' | 'path' | 'building' | 'plaza'
  ): string {
    const layers = this.doc.manifest.layers;
    const active = layers.find((l) => l.id === this.activeLayerId);
    if (active && active.kind === 'custom') {
      return active.id;
    }
    const preferredId = defaultLayerIdForObject({ type });
    const preferred = layers.find((l) => l.id === preferredId && l.kind !== 'terrain');
    if (preferred) return preferred.id;
    if (type === 'building') {
      const byKind = layers.find((l) => l.kind === 'buildings');
      if (byKind) return byKind.id;
    }
    const firstNonTerrain = layers.find((l) => l.kind !== 'terrain');
    return firstNonTerrain ? firstNonTerrain.id : DEFAULT_LAYER_POI_ID;
  }

  isLayerEditable(layerId: string): boolean {
    const layer = this.doc.manifest.layers.find((l) => l.id === layerId);
    if (!layer) return true;
    return layer.visible && !layer.locked;
  }

  isTerrainLayerEditable(): boolean {
    const terrainLayer =
      this.doc.manifest.layers.find((l) => l.id === DEFAULT_LAYER_TERRAIN_ID || l.kind === 'terrain');
    if (!terrainLayer) return true;
    return terrainLayer.visible && !terrainLayer.locked;
  }

  setPoiPlacementScale(scale: number): void {
    if (!Number.isFinite(scale)) return;
    const clamped = Math.round(clampNumber(scale, 0.4, 2.5) * 100) / 100;
    if (clamped === this.poiPlacementScale) return;
    this.poiPlacementScale = clamped;
    this.notify();
  }

  setPoiBrushMode(mode: PoiBrushMode): void {
    if (this.poiBrushMode === mode) return;
    this.poiBrushMode = mode;
    this.notify();
  }

  setPoiScatterRadiusDoc(radiusDoc: number): void {
    if (!Number.isFinite(radiusDoc)) return;
    const clamped = Math.round(clampNumber(radiusDoc, 40, 360));
    if (clamped === this.poiScatterRadiusDoc) return;
    this.poiScatterRadiusDoc = clamped;
    this.notify();
  }

  setPoiScatterDensity(density: number): void {
    if (!Number.isFinite(density)) return;
    const clamped = Math.round(clampNumber(density, 2, 8));
    if (clamped === this.poiScatterDensity) return;
    this.poiScatterDensity = clamped;
    this.notify();
  }

  setPathKind(kind: PathKind): void {
    this.pathKind = kind;
    const c = this.doc.theme.colors;
    const city = getCityThemePalette(this.doc.theme);
    if (kind === 'river') {
      this.pathStrokeWidthDoc = 11;
      this.pathColor = c.pathRiver;
      this.pathSmooth = true;
      this.pathDashed = false;
      this.pathTapered = true;
    } else if (kind === 'road') {
      this.pathStrokeWidthDoc = 9;
      this.pathColor = this.doc.manifest.kind === 'city' ? city.streetFill : c.pathRoad;
      this.pathSmooth = true;
      this.pathDashed = false;
      this.pathTapered = false;
    } else if (kind === 'avenue') {
      this.pathStrokeWidthDoc = 15;
      this.pathColor = city.streetFill;
      this.pathSmooth = true;
      this.pathDashed = false;
      this.pathTapered = false;
    } else if (kind === 'alley') {
      this.pathStrokeWidthDoc = 5.5;
      this.pathColor = city.streetFill;
      this.pathSmooth = true;
      this.pathDashed = false;
      this.pathTapered = false;
    } else if (kind === 'canal') {
      this.pathStrokeWidthDoc = 18;
      this.pathColor = city.canalWater;
      this.pathSmooth = true;
      this.pathDashed = false;
      this.pathTapered = false;
    } else if (kind === 'wall') {
      this.pathStrokeWidthDoc = 14;
      this.pathColor = city.wallStone;
      this.pathSmooth = false;
      this.pathDashed = false;
      this.pathTapered = false;
    } else if (kind === 'border') {
      this.pathStrokeWidthDoc = 7;
      this.pathColor = c.pathBorder;
      this.pathSmooth = true;
      this.pathDashed = true;
      this.pathTapered = false;
    } else {
      this.pathStrokeWidthDoc = 6;
      this.pathColor = c.ink;
      this.pathSmooth = true;
      this.pathDashed = false;
      this.pathTapered = false;
    }
    this.notify();
  }

  setDistrictMode(mode: DistrictBrushMode): void {
    if (this.districtMode === mode) return;
    this.districtMode = mode;
    this.notify();
  }

  setDistrictPreset(preset: DistrictPresetId): void {
    if (this.districtPreset === preset) return;
    this.districtPreset = preset;
    this.notify();
  }

  setDistrictBlockType(blockType: PolygonBlockType): void {
    if (this.districtBlockType === blockType) return;
    this.districtBlockType = blockType;
    if (blockType === 'sawmill' && this.districtMaterial === 'marble') {
      this.districtMaterial = 'wood';
    } else if (blockType === 'bank' && this.districtMaterial === 'wood') {
      this.districtMaterial = 'stone';
    }
    this.notify();
  }

  setDistrictWealthTier(tier: BuildingWealthTier): void {
    if (this.districtWealthTier === tier) return;
    this.districtWealthTier = tier;
    this.notify();
  }

  setDistrictMaterial(material: BuildingMaterial): void {
    if (this.districtMaterial === material) return;
    this.districtMaterial = material;
    this.notify();
  }

  setDistrictWingDepthDoc(depthDoc: number): void {
    if (!Number.isFinite(depthDoc)) return;
    const clamped = Math.round(clampNumber(depthDoc, 18, 72));
    if (clamped === this.districtWingDepthDoc) return;
    this.districtWingDepthDoc = clamped;
    this.notify();
  }

  setDistrictAdaptPerimeter(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.districtAdaptPerimeter === next) return;
    this.districtAdaptPerimeter = next;
    this.notify();
  }

  setDistrictDiameterDoc(diameterDoc: number): void {
    if (!Number.isFinite(diameterDoc)) return;
    const clamped = Math.round(clampNumber(diameterDoc, 28, 320));
    if (clamped === this.districtDiameterDoc) return;
    this.districtDiameterDoc = clamped;
    this.notify();
  }

  setDistrictDensityPercent(percent: number): void {
    if (!Number.isFinite(percent)) return;
    const clamped = Math.round(clampNumber(percent, 20, 100)) / 100;
    if (clamped === this.districtDensity) return;
    this.districtDensity = clamped;
    this.notify();
  }

  setDistrictBuildingScale(scale: number): void {
    if (!Number.isFinite(scale)) return;
    const clamped = Math.round(clampNumber(scale, 0.6, 1.6) * 20) / 20;
    if (clamped === this.districtBuildingScale) return;
    this.districtBuildingScale = clamped;
    this.notify();
  }

  setDistrictIrregularityPercent(percent: number): void {
    if (!Number.isFinite(percent)) return;
    const clamped = Math.round(clampNumber(percent, 0, 100)) / 100;
    if (clamped === this.districtIrregularity) return;
    this.districtIrregularity = clamped;
    this.notify();
  }

  setDistrictRenderStyle(style: 'auto' | BuildingRenderStyle): void {
    if (this.districtRenderStyle === style) return;
    this.districtRenderStyle = style;
    this.notify();
  }

  setBuildingPresetKind(preset: SingleBuildingPresetKind): void {
    this.buildingPresetKind = preset;
    if (preset === 'bank') {
      this.buildingShape = 'courtyard';
      this.buildingWidthDoc = 60;
      this.buildingHeightDoc = 46;
      if (this.buildingMaterial === 'wood') this.buildingMaterial = 'stone';
      this.buildingRoofColor = getMaterialStyle(this.buildingMaterial, this.doc.theme).roofColor;
      this.notify();
      return;
    }
    if (preset === 'sawmill') {
      this.buildingShape = 'rect';
      this.buildingWidthDoc = 46;
      this.buildingHeightDoc = 26;
      if (this.buildingMaterial === 'marble') this.buildingMaterial = 'wood';
      this.buildingRoofColor = getMaterialStyle(this.buildingMaterial, this.doc.theme).roofColor;
      this.notify();
      return;
    }
    this.buildingShape = preset;
    if (preset === 'tower') {
      this.buildingWidthDoc = 26;
      this.buildingHeightDoc = 26;
      this.buildingRoofColor = getMaterialStyle(this.buildingMaterial, this.doc.theme).roofColor;
    } else if (preset === 'cathedral') {
      this.buildingWidthDoc = 68;
      this.buildingHeightDoc = 44;
      this.buildingRoofColor = getMaterialStyle(this.buildingMaterial, this.doc.theme).roofColor;
    } else if (preset === 'courtyard') {
      this.buildingWidthDoc = 56;
      this.buildingHeightDoc = 46;
      this.buildingRoofColor = getWealthTierPalette(this.doc.theme, this.buildingWealthTier).roofColors[0];
    } else if (preset === 'market') {
      this.buildingWidthDoc = 52;
      this.buildingHeightDoc = 30;
      this.buildingRoofColor = getMaterialStyle(this.buildingMaterial, this.doc.theme).roofColor;
    } else {
      const scaleW = this.buildingWealthTier === 1 ? 26 : this.buildingWealthTier === 4 ? 50 : 40;
      const scaleH = this.buildingWealthTier === 1 ? 18 : this.buildingWealthTier === 4 ? 34 : 26;
      this.buildingWidthDoc = scaleW;
      this.buildingHeightDoc = scaleH;
      this.buildingRoofColor = getWealthTierPalette(this.doc.theme, this.buildingWealthTier).roofColors[0];
    }
    this.notify();
  }

  setBuildingShape(shape: BuildingShape): void {
    if (shape === 'polygon') return;
    this.setBuildingPresetKind(shape);
  }

  setBuildingWealthTier(tier: BuildingWealthTier): void {
    if (this.buildingWealthTier === tier) return;
    this.buildingWealthTier = tier;
    if (
      this.buildingPresetKind === 'rect' ||
      this.buildingPresetKind === 'l-shape' ||
      this.buildingPresetKind === 'courtyard'
    ) {
      this.buildingRoofColor = getWealthTierPalette(this.doc.theme, tier).roofColors[0];
      if (this.buildingPresetKind === 'rect') {
        this.buildingWidthDoc = tier === 1 ? 26 : tier === 2 ? 36 : tier === 3 ? 44 : 52;
        this.buildingHeightDoc = tier === 1 ? 18 : tier === 2 ? 24 : tier === 3 ? 30 : 34;
      }
    }
    this.notify();
  }

  setBuildingMaterial(material: BuildingMaterial): void {
    if (this.buildingMaterial === material) return;
    this.buildingMaterial = material;
    if (
      this.buildingPresetKind === 'cathedral' ||
      this.buildingPresetKind === 'tower' ||
      this.buildingPresetKind === 'market' ||
      this.buildingPresetKind === 'bank' ||
      this.buildingPresetKind === 'sawmill'
    ) {
      this.buildingRoofColor = getMaterialStyle(material, this.doc.theme).roofColor;
    }
    this.notify();
  }

  setBuildingWidthDoc(widthDoc: number): void {
    if (!Number.isFinite(widthDoc)) return;
    const clamped = Math.round(clampNumber(widthDoc, 12, 160));
    if (clamped === this.buildingWidthDoc) return;
    this.buildingWidthDoc = clamped;
    this.notify();
  }

  setBuildingHeightDoc(heightDoc: number): void {
    if (!Number.isFinite(heightDoc)) return;
    const clamped = Math.round(clampNumber(heightDoc, 12, 160));
    if (clamped === this.buildingHeightDoc) return;
    this.buildingHeightDoc = clamped;
    this.notify();
  }

  setBuildingRotationDeg(deg: number): void {
    if (!Number.isFinite(deg)) return;
    const mod = ((Math.round(deg) % 360) + 360) % 360;
    if (mod === this.buildingRotationDeg) return;
    this.buildingRotationDeg = mod;
    this.notify();
  }

  setBuildingRoofColor(hex: string): void {
    if (!hex || hex === this.buildingRoofColor) return;
    this.buildingRoofColor = hex;
    this.notify();
  }

  setBuildingAutoAlign(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.buildingAutoAlign === next) return;
    this.buildingAutoAlign = next;
    this.notify();
  }

  setBuildingRenderStyle(style: 'auto' | BuildingRenderStyle): void {
    if (this.buildingRenderStyle === style) return;
    this.buildingRenderStyle = style;
    this.notify();
  }

  setStreetPathKind(kind: UrbanStreetKind): void {
    this.streetPathKind = kind;
    if (kind === 'avenue') {
      this.streetStrokeWidthDoc = 15;
    } else if (kind === 'road') {
      this.streetStrokeWidthDoc = 10;
    } else if (kind === 'alley') {
      this.streetStrokeWidthDoc = 5.5;
    } else if (kind === 'river') {
      this.streetStrokeWidthDoc = 14;
    } else {
      this.streetStrokeWidthDoc = 18;
    }
    this.notify();
  }

  setStreetDrawMode(mode: StreetDrawMode): void {
    if (this.streetDrawMode === mode) return;
    this.streetDrawMode = mode;
    this.notify();
  }

  setStreetHugEnabled(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.streetHugEnabled === next) return;
    this.streetHugEnabled = next;
    this.notify();
  }

  setStreetStrokeWidthDoc(widthDoc: number): void {
    if (!Number.isFinite(widthDoc)) return;
    const clamped = Math.round(clampNumber(widthDoc, 3, 44) * 10) / 10;
    if (clamped === this.streetStrokeWidthDoc) return;
    this.streetStrokeWidthDoc = clamped;
    this.notify();
  }

  setStreetSnapEnabled(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.streetSnapEnabled === next) return;
    this.streetSnapEnabled = next;
    this.notify();
  }

  setStreetGridStyle(style: StreetGridStyle): void {
    if (this.streetGridStyle === style) return;
    this.streetGridStyle = style;
    this.notify();
  }

  setStreetGridSpacingDoc(spacingDoc: number): void {
    if (!Number.isFinite(spacingDoc)) return;
    const clamped = Math.round(clampNumber(spacingDoc, 48, 220));
    if (clamped === this.streetGridSpacingDoc) return;
    this.streetGridSpacingDoc = clamped;
    this.notify();
  }

  setStreetGridAngleDeg(angleDeg: number): void {
    if (!Number.isFinite(angleDeg)) return;
    const clamped = Math.round(clampNumber(angleDeg, -45, 45));
    if (clamped === this.streetGridAngleDeg) return;
    this.streetGridAngleDeg = clamped;
    this.notify();
  }

  setStreetGridAutoFill(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.streetGridAutoFill === next) return;
    this.streetGridAutoFill = next;
    this.notify();
  }

  setPlazaShape(shape: PlazaShape): void {
    if (this.plazaShape === shape) return;
    this.plazaShape = shape;
    this.notify();
  }

  setPlazaSizeDoc(sizeDoc: number): void {
    if (!Number.isFinite(sizeDoc)) return;
    const clamped = Math.round(clampNumber(sizeDoc, 36, 220));
    if (clamped === this.plazaSizeDoc) return;
    this.plazaSizeDoc = clamped;
    this.notify();
  }

  setPlazaCenterpiece(centerpiece: PlazaCenterpiece): void {
    if (this.plazaCenterpiece === centerpiece) return;
    this.plazaCenterpiece = centerpiece;
    this.notify();
  }

  setPlazaClearBuildings(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.plazaClearBuildings === next) return;
    this.plazaClearBuildings = next;
    this.notify();
  }

  setWallStrokeWidthDoc(widthDoc: number): void {
    if (!Number.isFinite(widthDoc)) return;
    const clamped = Math.round(clampNumber(widthDoc, 4, 30) * 10) / 10;
    if (clamped === this.wallStrokeWidthDoc) return;
    this.wallStrokeWidthDoc = clamped;
    this.notify();
  }

  setWallTowerSpacingDoc(spacingDoc: number): void {
    if (!Number.isFinite(spacingDoc)) return;
    const clamped = Math.round(clampNumber(spacingDoc, 45, 240));
    if (clamped === this.wallTowerSpacingDoc) return;
    this.wallTowerSpacingDoc = clamped;
    this.notify();
  }

  setWallAutoTowers(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.wallAutoTowers === next) return;
    this.wallAutoTowers = next;
    this.notify();
  }

  setWallAutoGates(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.wallAutoGates === next) return;
    this.wallAutoGates = next;
    this.notify();
  }

  setWallDrawMode(mode: WallDrawMode): void {
    if (this.wallDrawMode === mode) return;
    this.wallDrawMode = mode;
    this.notify();
  }

  setWallStyle(style: WallStyle): void {
    if (this.wallStyle === style) return;
    this.wallStyle = style;
    if (style === 'stone') {
      this.wallStrokeWidthDoc = 13;
      this.wallAutoTowers = true;
    } else if (style === 'palisade') {
      this.wallStrokeWidthDoc = 10;
      this.wallTowerShape = 'square';
      this.wallAutoTowers = true;
    } else if (style === 'bastion') {
      this.wallStrokeWidthDoc = 16;
      this.wallAutoTowers = true;
    } else {
      this.wallStrokeWidthDoc = 6;
      this.wallAutoTowers = false;
    }
    this.notify();
  }

  setWallTowerShape(shape: WallTowerShape): void {
    if (this.wallTowerShape === shape) return;
    this.wallTowerShape = shape;
    this.notify();
  }

  setWallArcFaceted(faceted: boolean): void {
    const next = Boolean(faceted);
    if (this.wallArcFaceted === next) return;
    this.wallArcFaceted = next;
    this.notify();
  }

  setWallInvertSide(invert: boolean): void {
    const next = Boolean(invert);
    if (this.wallInvertSide === next) return;
    this.wallInvertSide = next;
    this.notify();
  }

  setPathStrokeWidthDoc(widthDoc: number): void {
    if (!Number.isFinite(widthDoc)) return;
    const clamped = Math.round(clampNumber(widthDoc, 2, 60) * 10) / 10;
    if (clamped === this.pathStrokeWidthDoc) return;
    this.pathStrokeWidthDoc = clamped;
    this.notify();
  }

  setPathColor(color: string): void {
    if (!color || color === this.pathColor) return;
    this.pathColor = color;
    this.notify();
  }

  setPathSmooth(smooth: boolean): void {
    if (this.pathSmooth === smooth) return;
    this.pathSmooth = smooth;
    this.notify();
  }

  setPathDashed(dashed: boolean): void {
    if (this.pathDashed === dashed) return;
    this.pathDashed = dashed;
    this.notify();
  }

  setPathTapered(tapered: boolean): void {
    if (this.pathTapered === tapered) return;
    this.pathTapered = tapered;
    this.notify();
  }

  setTheme(theme: MapTheme): void {
    if (
      this.doc.theme.id === theme.id &&
      JSON.stringify(this.doc.theme.colors) === JSON.stringify(theme.colors) &&
      JSON.stringify(this.doc.theme.city ?? null) === JSON.stringify(theme.city ?? null)
    ) {
      return;
    }
    const prevColors = this.doc.theme.colors;
    const nextColors = theme.colors;
    const prevNorm = this.pathColor.toLowerCase();
    if (prevNorm === prevColors.pathRiver.toLowerCase()) {
      this.pathColor = nextColors.pathRiver;
    } else if (prevNorm === prevColors.pathRoad.toLowerCase()) {
      this.pathColor = nextColors.pathRoad;
    } else if (prevNorm === prevColors.pathBorder.toLowerCase()) {
      this.pathColor = nextColors.pathBorder;
    } else if (prevNorm === prevColors.ink.toLowerCase()) {
      this.pathColor = nextColors.ink;
    }
    this.buildingRoofColor = pickDeterministicRoofColor(theme, 0);

    if (this.doc.manifest.kind === 'city') {
      this.executeCommand(new SetCityThemeCommand(this.doc, theme));
    } else {
      this.executeCommand(new SetThemeCommand(this.doc.theme, theme, this.doc));
    }
  }

  selectElevationGroup(): void {
    this.setTool(this.lastElevationTool);
  }

  selectCoverGroup(): void {
    this.setTool(this.lastCoverTool);
  }

  setBrushDiameter(diameterDoc: number): void {
    if (!Number.isFinite(diameterDoc)) return;
    const clamped = Math.round(clampNumber(diameterDoc, MIN_BRUSH_DIAMETER_DOC, MAX_BRUSH_DIAMETER_DOC));
    if (clamped === this.brushDiameterDoc) return;
    this.brushDiameterDoc = clamped;
    this.notify();
  }

  setBrushIntensity(intensity: number): void {
    if (!Number.isFinite(intensity)) return;
    const clamped = clampNumber(intensity, MIN_BRUSH_INTENSITY, MAX_BRUSH_INTENSITY);
    const rounded = Math.round(clamped * 100) / 100;
    if (rounded === this.brushIntensity) return;
    this.brushIntensity = rounded;
    this.notify();
  }

  setBrushIntensityPercent(percent: number): void {
    if (!Number.isFinite(percent)) return;
    this.setBrushIntensity(percent / 100);
  }

  setBrushMode(mode: BrushShapeMode): void {
    if (this.brushMode === mode) return;
    this.brushMode = mode;
    this.notify();
  }

  setBrushRoughnessPercent(percent: number): void {
    if (!Number.isFinite(percent)) return;
    const clamped = Math.round(clampNumber(percent, 0, 100)) / 100;
    if (clamped === this.brushRoughness) return;
    this.brushRoughness = clamped;
    this.notify();
  }

  setPlateauTargetHeight(height: number): void {
    if (!Number.isFinite(height)) return;
    const clamped = Math.round(clampNumber(height, 40, 245));
    if (clamped === this.plateauTargetHeight) return;
    this.plateauTargetHeight = clamped;
    this.notify();
  }

  setPoiAutoLabel(enabled: boolean): void {
    if (this.poiAutoLabel === enabled) return;
    this.poiAutoLabel = enabled;
    this.notify();
  }

  generateWorld(options: WorldGeneratorOptions): void {
    this.clearPendingTerrainRender();
    if (this.strokeSession.isActive()) {
      this.cancelTerrainStroke();
    }
    const { command } = generateProceduralWorldTerrain(this.doc, options);
    this.executeCommand(command, { alreadyApplied: true });
    this.renderer.renderFull(this.doc);
    this.terrainRenderTick += 1;
    this.notifyTerrainRedraw();
    this.fitCamera();
    this.activeDialog = null;
    this.seaOnlyHintVisible = false;
    this.statusNotice = {
      tone: 'success',
      text: 'Continente generato. Usa Annulla per tornare al terreno precedente.'
    };
    this.notify();
  }

  generateCity(options: CityGeneratorOptions, themeOverride?: MapTheme): void {
    this.clearPendingTerrainRender();
    if (this.strokeSession.isActive()) {
      this.cancelTerrainStroke();
    }
    const generated = generateProceduralCity(this.doc, options, themeOverride);
    const cmd = new ReplaceDocumentContentCommand(
      this.doc,
      generated,
      'Genera città'
    );
    this.executeCommand(cmd);
    this.buildingRoofColor = pickDeterministicRoofColor(this.doc.theme, 0);
    this.renderer.renderFull(this.doc);
    this.terrainRenderTick += 1;
    this.notifyTerrainRedraw();
    this.fitCamera();
    this.activeDialog = null;
    this.seaOnlyHintVisible = false;
    this.statusNotice = {
      tone: 'success',
      text: 'Città generata. Usa Annulla per tornare allo stato precedente.'
    };
    this.notify();
  }

  selectObject(id: string | null): void {
    if (this.selectedObjectId === id) return;
    this.selectedObjectId = id;
    this.notify();
  }

  setActivePoiId(poiId: string | null): void {
    if (this.activePoiId === poiId) return;
    this.activePoiId = poiId;
    if (poiId !== null && this.activeTool !== 'poi') {
      this.activeTool = 'poi';
    }
    this.notify();
  }

  setHasDrawnLand(value: boolean): void {
    if (this.hasLand === value) return;
    this.hasLand = value;
    this.notify();
  }

  setSpacePanActive(active: boolean): void {
    if (this.spacePanActive === active) return;
    this.spacePanActive = active;
    if (active) {
      this.seaOnlyHintVisible = false;
    }
    this.notify();
  }

  setPencilOnlyMode(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.pencilOnlyMode === next) return;
    this.pencilOnlyMode = next;
    writeStoredBoolean(PENCIL_ONLY_STORAGE_KEY, next);
    this.notify();
  }

  setPressureSensitivity(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.pressureSensitivity === next) return;
    this.pressureSensitivity = next;
    writeStoredBoolean(PRESSURE_SENSITIVITY_STORAGE_KEY, next);
    this.notify();
  }

  updateCursorSeaHint(docX: number, docY: number): void {
    const tool = this.getEffectiveTool();
    const shouldShow =
      isLandRequiredBrush(tool) && isBrushSeaOnly(this.doc, docX, docY, this.brushDiameterDoc);
    if (shouldShow === this.seaOnlyHintVisible) return;
    this.seaOnlyHintVisible = shouldShow;
    this.notify();
  }

  clearCursorSeaHint(): void {
    if (!this.seaOnlyHintVisible) return;
    this.seaOnlyHintVisible = false;
    this.notify();
  }

  openDialog(dialog: Exclude<EditorDialogKind, null>): void {
    if (this.strokeSession.isActive()) {
      this.cancelTerrainStroke();
    }
    this.activeDialog = dialog;
    this.notify();
  }

  closeDialog(): void {
    if (this.activeDialog === null) return;
    this.activeDialog = null;
    this.notify();
  }

  setPropertiesDrawerOpen(open: boolean): void {
    if (this.propertiesDrawerOpen === open) return;
    this.propertiesDrawerOpen = open;
    this.notify();
  }

  togglePropertiesDrawer(): void {
    this.setPropertiesDrawerOpen(!this.propertiesDrawerOpen);
  }

  setStatusNotice(notice: EditorStatusNotice | null): void {
    this.statusNotice = notice;
    this.notify();
  }

  /* ---------------------------------------------------------------------- */
  /* Camera                                                                 */
  /* ---------------------------------------------------------------------- */

  setViewportSize(width: number, height: number): void {
    const safeW = Math.max(0, Math.round(width));
    const safeH = Math.max(0, Math.round(height));
    const sizeChanged = safeW !== this.viewportSize.width || safeH !== this.viewportSize.height;
    this.viewportSize = { width: safeW, height: safeH };

    if (!this.hasInitialFit && safeW > 0 && safeH > 0) {
      this.camera = fitCameraToViewport(this.doc.manifest.space, safeW, safeH, 48);
      this.hasInitialFit = true;
      this.notify();
      return;
    }

    if (sizeChanged) {
      this.notify();
    }
  }

  fitCamera(): void {
    const w = this.viewportSize.width || 960;
    const h = this.viewportSize.height || 640;
    this.camera = fitCameraToViewport(this.doc.manifest.space, w, h, 48);
    this.hasInitialFit = true;
    this.notify();
  }

  setCamera(nextCamera: CameraState): void {
    this.camera = {
      offsetX: nextCamera.offsetX,
      offsetY: nextCamera.offsetY,
      scale: clampNumber(nextCamera.scale, MIN_CAMERA_SCALE, MAX_CAMERA_SCALE)
    };
    this.notify();
  }

  panBy(deltaX: number, deltaY: number): void {
    this.camera = {
      ...this.camera,
      offsetX: this.camera.offsetX + deltaX,
      offsetY: this.camera.offsetY + deltaY
    };
    this.notify();
  }

  zoomAt(cssX: number, cssY: number, requestedScale: number): void {
    this.camera = zoomAtPoint(
      this.camera,
      cssX,
      cssY,
      requestedScale,
      MIN_CAMERA_SCALE,
      MAX_CAMERA_SCALE
    );
    this.notify();
  }

  applyPinchTransform(
    centerCssX: number,
    centerCssY: number,
    panDeltaX: number,
    panDeltaY: number,
    requestedScale: number
  ): void {
    const translated: CameraState = {
      ...this.camera,
      offsetX: this.camera.offsetX + panDeltaX,
      offsetY: this.camera.offsetY + panDeltaY
    };
    this.camera = zoomAtPoint(
      translated,
      centerCssX,
      centerCssY,
      requestedScale,
      MIN_CAMERA_SCALE,
      MAX_CAMERA_SCALE
    );
    this.notify();
  }

  zoomIn(): void {
    const cx = (this.viewportSize.width || 960) / 2;
    const cy = (this.viewportSize.height || 640) / 2;
    this.zoomAt(cx, cy, this.camera.scale * 1.25);
  }

  zoomOut(): void {
    const cx = (this.viewportSize.width || 960) / 2;
    const cy = (this.viewportSize.height || 640) / 2;
    this.zoomAt(cx, cy, this.camera.scale / 1.25);
  }

  /* ---------------------------------------------------------------------- */
  /* Comandi, Cronologia e Ciclo Pennello                                   */
  /* ---------------------------------------------------------------------- */

  executeCommand(command: HistoryCommand, options: { alreadyApplied?: boolean } = {}): void {
    const result = this.history.execute(this.doc, command, options);
    this.documentVersionTick += 1;

    if (result.command.kind === 'resize-canvas') {
      this.renderer.renderFull(this.doc);
      this.terrainRenderTick += 1;
      this.hasLand = computeHasLand(this.doc);
      this.notifyTerrainRedraw();
      this.fitCamera();
    } else if (result.affectsTerrain) {
      if (result.dirtyRect && options.alreadyApplied !== true) {
        this.renderer.renderRegion(this.doc, result.dirtyRect);
      } else if (!result.dirtyRect && options.alreadyApplied !== true) {
        this.renderer.renderFull(this.doc);
      }
      this.terrainRenderTick += 1;
      this.hasLand = computeHasLand(this.doc);
      this.notifyTerrainRedraw();
    }

    this.ensureValidActiveLayer();
    if (this.selectedObjectId && !this.doc.manifest.objects.some((o) => o.id === this.selectedObjectId)) {
      this.selectedObjectId = null;
    }

    this.persistence.scheduleSave(this.doc, this.extraAssetBlobs);
    this.notify();
  }

  setTitle(nextTitle: string): void {
    const trimmed = nextTitle.trim();
    if (!trimmed || trimmed === this.doc.manifest.title) return;
    this.executeCommand(new SetTitleCommand(this.doc.manifest.title, trimmed));
  }

  undo(): boolean {
    this.clearPendingTerrainRender();
    if (this.strokeSession.isActive()) {
      this.cancelTerrainStroke();
    }
    const result = this.history.undo(this.doc);
    if (!result) return false;

    this.documentVersionTick += 1;
    if (result.command.kind === 'resize-canvas') {
      this.renderer.renderFull(this.doc);
      this.terrainRenderTick += 1;
      this.hasLand = computeHasLand(this.doc);
      this.notifyTerrainRedraw();
      this.fitCamera();
    } else if (result.affectsTerrain) {
      if (result.dirtyRect) {
        this.renderer.renderRegion(this.doc, result.dirtyRect);
      } else {
        this.renderer.renderFull(this.doc);
      }
      this.terrainRenderTick += 1;
      this.hasLand = computeHasLand(this.doc);
      this.notifyTerrainRedraw();
    }
    this.ensureValidActiveLayer();
    if (
      result.command.kind === 'replace-document-content' ||
      result.command.kind === 'set-city-theme' ||
      result.command.kind === 'set-theme'
    ) {
      this.buildingRoofColor = pickDeterministicRoofColor(this.doc.theme, 0);
    }
    if (this.selectedObjectId && !this.doc.manifest.objects.some((o) => o.id === this.selectedObjectId)) {
      this.selectedObjectId = null;
    }
    this.persistence.scheduleSave(this.doc, this.extraAssetBlobs);
    this.notify();
    return true;
  }

  redo(): boolean {
    this.clearPendingTerrainRender();
    if (this.strokeSession.isActive()) {
      this.cancelTerrainStroke();
    }
    const result = this.history.redo(this.doc);
    if (!result) return false;

    this.documentVersionTick += 1;
    if (result.command.kind === 'resize-canvas') {
      this.renderer.renderFull(this.doc);
      this.terrainRenderTick += 1;
      this.hasLand = computeHasLand(this.doc);
      this.notifyTerrainRedraw();
      this.fitCamera();
    } else if (result.affectsTerrain) {
      if (result.dirtyRect) {
        this.renderer.renderRegion(this.doc, result.dirtyRect);
      } else {
        this.renderer.renderFull(this.doc);
      }
      this.terrainRenderTick += 1;
      this.hasLand = computeHasLand(this.doc);
      this.notifyTerrainRedraw();
    }
    this.ensureValidActiveLayer();
    if (
      result.command.kind === 'replace-document-content' ||
      result.command.kind === 'set-city-theme' ||
      result.command.kind === 'set-theme'
    ) {
      this.buildingRoofColor = pickDeterministicRoofColor(this.doc.theme, 0);
    }
    if (this.selectedObjectId && !this.doc.manifest.objects.some((o) => o.id === this.selectedObjectId)) {
      this.selectedObjectId = null;
    }
    this.persistence.scheduleSave(this.doc, this.extraAssetBlobs);
    this.notify();
    return true;
  }

  private clearPendingTerrainRender(): void {
    if (this.strokeRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.strokeRafId);
    }
    this.strokeRafId = null;
    this.pendingDirtyRect = null;
    this.pendingDirtyChannels = 0;
  }

  private renderDirtyRegionWithChannels(rect: DirtyRectPx, channels: number): void {
    const channelAware = this.renderer as ITerrainRenderer & {
      renderRegion: (doc: MapDocument, dirtyRect: DirtyRectPx, dirtyChannels?: number) => void;
    };
    channelAware.renderRegion(this.doc, rect, channels);
  }

  private flushPendingTerrainRender(): void {
    if (this.strokeRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.strokeRafId);
    }
    this.strokeRafId = null;
    const rect = this.pendingDirtyRect;
    const channels = this.pendingDirtyChannels;
    if (!rect) return;
    this.pendingDirtyRect = null;
    this.pendingDirtyChannels = 0;
    this.renderDirtyRegionWithChannels(rect, channels || TERRAIN_DIRTY_ALL);
    this.terrainRenderTick += 1;
    this.notifyTerrainRedraw();
  }

  beginTerrainStroke(docX: number, docY: number, pressure?: number): boolean {
    const tool = this.getEffectiveTool();
    if (!isTerrainBrushTool(tool)) return false;

    if (!this.isTerrainLayerEditable()) {
      this.statusNotice = {
        tone: 'info',
        text: 'Il livello «Terreno e Rilievo» è bloccato o nascosto.'
      };
      this.notify();
      return false;
    }

    this.clearPendingTerrainRender();

    if (tool === 'land' && !this.hasLand) {
      this.hasLand = true;
    }
    if (isLandRequiredBrush(tool) && isBrushSeaOnly(this.doc, docX, docY, this.brushDiameterDoc)) {
      this.seaOnlyHintVisible = true;
    } else {
      this.seaOnlyHintVisible = false;
    }

    const effectiveIntensity =
      tool === 'raise' ||
      tool === 'plateau' ||
      tool === 'lower' ||
      tool === 'flatten' ||
      tool === 'smooth'
        ? this.brushIntensity
        : 1.0;

    const effectivePressure = this.pressureSensitivity ? pressure : undefined;
    const dirtyRect = this.strokeSession.beginStroke(
      this.doc,
      {
        tool,
        diameterDoc: this.brushDiameterDoc,
        intensity: effectiveIntensity,
        brushMode: this.brushMode,
        roughness: this.brushRoughness,
        ...(tool === 'plateau' ? { targetHeight: this.plateauTargetHeight } : {})
      },
      docX,
      docY,
      effectivePressure
    );
    if (dirtyRect) {
      this.renderDirtyRegionWithChannels(dirtyRect, getToolDirtyChannels(tool));
      this.terrainRenderTick += 1;
      this.notifyTerrainRedraw();
    }
    this.notify();
    return true;
  }

  moveTerrainStroke(docX: number, docY: number, pressure?: number): void {
    this.moveTerrainStrokeBatch([{ docX, docY, pressure }]);
  }

  moveTerrainStrokeBatch(
    points: ReadonlyArray<{ docX: number; docY: number; pressure?: number }>
  ): void {
    if (!this.strokeSession.isActive() || points.length === 0) return;
    const tool = this.getEffectiveTool();
    const lastPt = points[points.length - 1];
    if (lastPt && isLandRequiredBrush(tool)) {
      this.updateCursorSeaHint(lastPt.docX, lastPt.docY);
    }

    let accumulatedDirty: DirtyRectPx | null = null;
    for (const pt of points) {
      const effectivePressure = this.pressureSensitivity ? pt.pressure : undefined;
      const dirtyRect = this.strokeSession.addPoint(this.doc, pt.docX, pt.docY, effectivePressure);
      if (dirtyRect) {
        accumulatedDirty = accumulatedDirty ? mergeDirtyRects(accumulatedDirty, dirtyRect) : dirtyRect;
      }
    }

    if (accumulatedDirty) {
      this.pendingDirtyRect = mergeDirtyRects(this.pendingDirtyRect, accumulatedDirty);
      if (isTerrainBrushTool(tool)) {
        this.pendingDirtyChannels |= getToolDirtyChannels(tool);
      } else {
        this.pendingDirtyChannels = TERRAIN_DIRTY_ALL;
      }

      if (typeof requestAnimationFrame === 'function') {
        if (this.strokeRafId === null) {
          this.strokeRafId = requestAnimationFrame(() => {
            this.strokeRafId = null;
            this.flushPendingTerrainRender();
          });
        }
      } else {
        this.flushPendingTerrainRender();
      }
    }
  }

  commitTerrainStroke(): void {
    if (!this.strokeSession.isActive()) return;
    this.flushPendingTerrainRender();
    const result = this.strokeSession.commit(this.doc);
    if (!result) {
      this.hasLand = computeHasLand(this.doc);
      this.notify();
      return;
    }
    this.executeCommand(result.command, { alreadyApplied: true });
    const syncAware = this.renderer as ITerrainRenderer & {
      syncTerrainVersion?: (doc: MapDocument) => void;
    };
    syncAware.syncTerrainVersion?.(this.doc);
  }

  cancelTerrainStroke(): void {
    this.clearPendingTerrainRender();
    if (!this.strokeSession.isActive()) return;
    const dirtyRect = this.strokeSession.cancel(this.doc);
    if (dirtyRect) {
      this.renderer.renderRegion(this.doc, dirtyRect);
      this.terrainRenderTick += 1;
      this.notifyTerrainRedraw();
    }
    this.hasLand = computeHasLand(this.doc);
    this.notify();
  }

  /* ---------------------------------------------------------------------- */
  /* Progetti, Persistenza ed Archivio                                      */
  /* ---------------------------------------------------------------------- */

  newProject(options: CreateEmptyDocumentOptions): void {
    const nextDoc = createEmptyDocument(options);
    this.loadDocument(nextDoc);
    this.activeTool = nextDoc.manifest.kind === 'city' ? 'district' : 'land';
    this.activeLayerId =
      nextDoc.manifest.kind === 'city' ? DEFAULT_LAYER_BUILDINGS_ID : DEFAULT_LAYER_TERRAIN_ID;
    this.ensureValidActiveLayer();
    this.brushDiameterDoc = DEFAULT_BRUSH_DIAMETER_DOC;
    this.brushIntensity = DEFAULT_BRUSH_INTENSITY;
    this.activeDialog = null;
    this.persistence.scheduleSave(this.doc, this.extraAssetBlobs);
    this.notify();
  }

  loadDocument(doc: MapDocument, extraAssets?: Map<string, Blob>): void {
    this.clearPendingTerrainRender();
    if (this.strokeSession.isActive()) {
      this.strokeSession.cancel(this.doc);
    }
    this.history.clear();
    this.doc = doc;
    this.extraAssetBlobs = extraAssets ? new Map(extraAssets) : new Map();
    this.selectedObjectId = null;
    this.seaOnlyHintVisible = false;
    this.statusNotice = null;
    this.setCursorDoc(null);
    this.hasLand = computeHasLand(this.doc);
    if (
      this.doc.manifest.kind === 'world' &&
      isCityObjectTool(this.activeTool)
    ) {
      this.activeTool = 'land';
    } else if (this.doc.manifest.kind === 'city' && this.activeTool === 'land') {
      this.activeTool = 'district';
    }
    this.ensureValidActiveLayer();
    this.buildingRoofColor = pickDeterministicRoofColor(this.doc.theme, 0);
    if (this.pathKind === 'river') this.pathColor = this.doc.theme.colors.pathRiver;
    else if (this.pathKind === 'road') this.pathColor = this.doc.theme.colors.pathRoad;
    else if (this.pathKind === 'border') this.pathColor = this.doc.theme.colors.pathBorder;
    else this.pathColor = this.doc.theme.colors.ink;
    this.documentVersionTick += 1;
    this.renderer.renderFull(this.doc);
    this.terrainRenderTick += 1;
    this.notifyTerrainRedraw();
    this.hasInitialFit = false;
    if (this.viewportSize.width > 0 && this.viewportSize.height > 0) {
      this.camera = fitCameraToViewport(
        this.doc.manifest.space,
        this.viewportSize.width,
        this.viewportSize.height,
        48
      );
      this.hasInitialFit = true;
    }
    this.notify();
  }

  async listProjects(): Promise<SavedProjectSummary[]> {
    return this.persistence.listProjects();
  }

  async openLocalProject(id: string): Promise<boolean> {
    const loaded = await this.persistence.loadProject(id);
    if (!loaded) {
      this.statusNotice = { tone: 'error', text: 'Impossibile aprire la carta selezionata.' };
      this.notify();
      return false;
    }
    this.loadDocument(loaded.document, loaded.extraAssetBlobs);
    this.activeDialog = null;
    this.notify();
    return true;
  }

  async deleteLocalProject(id: string): Promise<void> {
    await this.persistence.deleteProject(id);
    this.notify();
  }

  async downloadArchive(): Promise<Uint8Array | null> {
    try {
      if (this.strokeSession.isActive()) {
        this.commitTerrainStroke();
      }
      const bytes = await this.persistence.exportArchive(this.doc, this.extraAssetBlobs);
      if (typeof document !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        const safeName =
          this.doc.manifest.title
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9àèéìòù_-]+/gi, '-')
            .replace(/^-+|-+$/g, '') || 'carta';
        const buffer = new ArrayBuffer(bytes.byteLength);
        new Uint8Array(buffer).set(bytes);
        const blob = new Blob([buffer], { type: 'application/zip' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${safeName}.zip`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      return bytes;
    } catch (err) {
      this.statusNotice = {
        tone: 'error',
        text:
          err instanceof Error && err.message
            ? err.message
            : 'Errore durante la creazione dell’archivio.'
      };
      this.notify();
      return null;
    }
  }

  async importArchiveFile(bytes: Uint8Array): Promise<ArchiveImportResult | null> {
    try {
      const result = await this.persistence.importArchive(bytes);
      this.loadDocument(result.document, result.extraAssetBlobs);
      this.persistence.scheduleSave(this.doc, this.extraAssetBlobs);
      this.statusNotice = {
        tone: 'success',
        text: result.wasIdRemapped
          ? 'Archivio importato come nuova copia indipendente.'
          : 'Archivio importato correttamente.'
      };
      this.notify();
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Archivio non valido o incompleto.';
      this.statusNotice = { tone: 'error', text: message };
      this.notify();
      return null;
    }
  }

  async saveIncomingArchiveToLibrary(bytes: Uint8Array): Promise<string | null> {
    try {
      const result = await this.persistence.importArchive(bytes);
      const copyCapable = this.persistence as IPersistenceService & {
        saveArchiveCopy?: (doc: MapDocument, extraAssets?: Map<string, Blob>) => Promise<void>;
      };
      if (typeof copyCapable.saveArchiveCopy === 'function') {
        await copyCapable.saveArchiveCopy(result.document, result.extraAssetBlobs);
      } else {
        await this.persistence.saveAsCopy(result.document, result.extraAssetBlobs);
      }
      this.statusNotice = {
        tone: 'success',
        text: `Mappa «${result.document.manifest.title}» salvata nell’archivio locale.`
      };
      this.notify();
      return result.document.manifest.title;
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Impossibile salvare la mappa ricevuta in archivio.';
      this.statusNotice = { tone: 'error', text: message };
      this.notify();
      return null;
    }
  }

  async saveAsCopyOnConflict(): Promise<void> {
    const copy = await this.persistence.saveAsCopy(this.doc, this.extraAssetBlobs);
    this.loadDocument(copy, this.extraAssetBlobs);
    this.activeDialog = null;
    this.statusNotice = { tone: 'success', text: 'Copia indipendente salvata.' };
    this.notify();
  }

  /* ---------------------------------------------------------------------- */
  /* Scorciatoie tastiera unificate                                         */
  /* ---------------------------------------------------------------------- */

  handleKeyDown(e: {
    key: string;
    code?: string;
    ctrlKey?: boolean;
    metaKey?: boolean;
    shiftKey?: boolean;
    altKey?: boolean;
    target: EventTarget | null;
    preventDefault?: () => void;
  }): boolean {
    if (shouldIgnoreShortcut(e.target)) {
      return false;
    }

    const ctrlOrMeta = Boolean(e.ctrlKey || e.metaKey);

    if (e.key === 'Escape') {
      if (this.strokeSession.isActive()) {
        e.preventDefault?.();
        this.cancelTerrainStroke();
        return true;
      }
      if (this.activeDialog !== null) {
        e.preventDefault?.();
        this.closeDialog();
        return true;
      }
      if (this.propertiesDrawerOpen) {
        e.preventDefault?.();
        this.setPropertiesDrawerOpen(false);
        return true;
      }
      if (this.selectedObjectId !== null) {
        e.preventDefault?.();
        this.selectObject(null);
        return true;
      }
      return false;
    }

    if (this.activeDialog !== null) {
      return false;
    }

    const lower = e.key.toLowerCase();

    if (ctrlOrMeta && !e.altKey) {
      if (lower === 'z' && !e.shiftKey) {
        e.preventDefault?.();
        this.undo();
        return true;
      }
      if ((lower === 'z' && e.shiftKey) || (lower === 'y' && !e.shiftKey)) {
        e.preventDefault?.();
        this.redo();
        return true;
      }
      return false;
    }

    if (e.altKey) return false;

    if (e.code === 'Space' || e.key === ' ') {
      e.preventDefault?.();
      this.setSpacePanActive(true);
      return true;
    }

    const isCity = this.doc.manifest.kind === 'city';
    switch (lower) {
      case 'h':
        this.setTool('hand');
        return true;
      case 'v':
        this.setTool('select');
        return true;
      case 'q':
        if (isCity) {
          this.setTool('district');
          return true;
        }
        return false;
      case 'u':
        if (isCity) {
          this.setTool('building');
          return true;
        }
        return false;
      case 'g':
        if (isCity) {
          this.setTool('streetGrid');
          return true;
        }
        return false;
      case 'k':
        if (isCity) {
          this.setTool('plaza');
          return true;
        }
        return false;
      case 'm':
        if (isCity) {
          this.setTool('cityWall');
          return true;
        }
        return false;
      case 'b':
      case 'l':
        this.setTool('land');
        return true;
      case 'w':
        this.setTool('water');
        return true;
      case 'e':
        this.selectElevationGroup();
        return true;
      case 'c':
        this.selectCoverGroup();
        return true;
      case 'r':
        this.setTool(isCity ? 'street' : 'path');
        return true;
      case 'p':
        this.setTool('poi');
        return true;
      case 't':
        this.setTool('label');
        return true;
      case '[':
        e.preventDefault?.();
        if (this.activeTool === 'district') {
          this.setDistrictDiameterDoc(Math.round(this.districtDiameterDoc * 0.85));
        } else {
          this.setBrushDiameter(Math.round(this.brushDiameterDoc * 0.85));
        }
        return true;
      case ']':
        e.preventDefault?.();
        if (this.activeTool === 'district') {
          this.setDistrictDiameterDoc(Math.round(this.districtDiameterDoc * 1.15));
        } else {
          this.setBrushDiameter(Math.round(this.brushDiameterDoc * 1.15));
        }
        return true;
      case '?':
        e.preventDefault?.();
        this.openDialog('shortcuts');
        return true;
      default:
        return false;
    }
  }

  handleKeyUp(e: { key: string; code?: string }): void {
    if (e.code === 'Space' || e.key === ' ') {
      this.setSpacePanActive(false);
    }
  }

  dispose(): void {
    this.clearPendingTerrainRender();
    this.unsubPersistence?.();
    this.unsubPersistence = null;
    this.listeners.clear();
    this.terrainRedrawListeners.clear();
    this.cursorListeners.clear();
  }

  private buildSnapshot(): EditorSnapshot {
    return {
      doc: this.doc,
      activeTool: this.activeTool,
      lastElevationTool: this.lastElevationTool,
      lastCoverTool: this.lastCoverTool,
      brushDiameterDoc: this.brushDiameterDoc,
      brushIntensity: this.brushIntensity,
      brushMode: this.brushMode,
      brushRoughness: this.brushRoughness,
      plateauTargetHeight: this.plateauTargetHeight,
      poiAutoLabel: this.poiAutoLabel,
      pencilOnlyMode: this.pencilOnlyMode,
      pressureSensitivity: this.pressureSensitivity,
      inspectorTab: this.inspectorTab,
      activeLayerId: this.activeLayerId,
      poiPlacementScale: this.poiPlacementScale,
      poiBrushMode: this.poiBrushMode,
      poiScatterRadiusDoc: this.poiScatterRadiusDoc,
      poiScatterDensity: this.poiScatterDensity,
      pathKind: this.pathKind,
      pathStrokeWidthDoc: this.pathStrokeWidthDoc,
      pathColor: this.pathColor,
      pathSmooth: this.pathSmooth,
      pathDashed: this.pathDashed,
      pathTapered: this.pathTapered,
      districtMode: this.districtMode,
      districtPreset: this.districtPreset,
      districtBlockType: this.districtBlockType,
      districtWealthTier: this.districtWealthTier,
      districtMaterial: this.districtMaterial,
      districtWingDepthDoc: this.districtWingDepthDoc,
      districtAdaptPerimeter: this.districtAdaptPerimeter,
      districtDiameterDoc: this.districtDiameterDoc,
      districtDensity: this.districtDensity,
      districtBuildingScale: this.districtBuildingScale,
      districtIrregularity: this.districtIrregularity,
      districtRenderStyle: this.districtRenderStyle,
      buildingPresetKind: this.buildingPresetKind,
      buildingShape: this.buildingShape,
      buildingWidthDoc: this.buildingWidthDoc,
      buildingHeightDoc: this.buildingHeightDoc,
      buildingRotationDeg: this.buildingRotationDeg,
      buildingRoofColor: this.buildingRoofColor,
      buildingWealthTier: this.buildingWealthTier,
      buildingMaterial: this.buildingMaterial,
      buildingAutoAlign: this.buildingAutoAlign,
      buildingRenderStyle: this.buildingRenderStyle,
      streetPathKind: this.streetPathKind,
      streetStrokeWidthDoc: this.streetStrokeWidthDoc,
      streetSnapEnabled: this.streetSnapEnabled,
      streetDrawMode: this.streetDrawMode,
      streetHugEnabled: this.streetHugEnabled,
      streetGridStyle: this.streetGridStyle,
      streetGridSpacingDoc: this.streetGridSpacingDoc,
      streetGridAngleDeg: this.streetGridAngleDeg,
      streetGridAutoFill: this.streetGridAutoFill,
      plazaShape: this.plazaShape,
      plazaSizeDoc: this.plazaSizeDoc,
      plazaCenterpiece: this.plazaCenterpiece,
      plazaClearBuildings: this.plazaClearBuildings,
      wallStrokeWidthDoc: this.wallStrokeWidthDoc,
      wallTowerSpacingDoc: this.wallTowerSpacingDoc,
      wallAutoTowers: this.wallAutoTowers,
      wallAutoGates: this.wallAutoGates,
      wallDrawMode: this.wallDrawMode,
      wallStyle: this.wallStyle,
      wallTowerShape: this.wallTowerShape,
      wallArcFaceted: this.wallArcFaceted,
      wallInvertSide: this.wallInvertSide,
      camera: this.camera,
      viewportSize: this.viewportSize,
      hasInitialFit: this.hasInitialFit,
      canUndo: this.history.canUndo,
      canRedo: this.history.canRedo,
      nextUndoLabel: this.history.nextUndoLabel,
      nextRedoLabel: this.history.nextRedoLabel,
      selectedObjectId: this.selectedObjectId,
      activePoiId: this.activePoiId,
      hasLand: this.hasLand,
      spacePanActive: this.spacePanActive,
      seaOnlyHintVisible: this.seaOnlyHintVisible,
      activeDialog: this.activeDialog,
      propertiesDrawerOpen: this.propertiesDrawerOpen,
      persistenceState: this.persistenceState,
      statusNotice: this.statusNotice,
      terrainRenderTick: this.terrainRenderTick,
      documentVersionTick: this.documentVersionTick
    };
  }

  private notifyTerrainRedraw(): void {
    for (const listener of this.terrainRedrawListeners) {
      listener();
    }
  }

  private notify(): void {
    this.snapshot = this.buildSnapshot();
    for (const listener of this.listeners) {
      listener();
    }
  }
}

export function useEditorStore(store: EditorStore): EditorSnapshot {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

export function attachEditorKeyboardListeners(store: EditorStore): () => void {
  if (typeof window === 'undefined') {
    return () => {};
  }
  const onKeyDown = (e: KeyboardEvent) => {
    store.handleKeyDown(e);
  };
  const onKeyUp = (e: KeyboardEvent) => {
    store.handleKeyUp(e);
  };
  const onBlur = () => {
    store.setSpacePanActive(false);
  };
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);
  return () => {
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', onBlur);
  };
}

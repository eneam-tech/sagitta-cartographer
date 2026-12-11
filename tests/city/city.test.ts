import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LAYER_BUILDINGS_ID,
  DEFAULT_LAYER_VECTORS_ID,
  PathObject,
  cloneMapObject,
  createEmptyDocument,
  validateDocumentManifest
} from '../../src/model/document';
import {
  CITY_THEMES,
  CITY_INKPLAN_THEME,
  CITY_MEDIEVAL_THEME,
  MAP_THEMES,
  getThemesForEnvironment
} from '../../src/theme/theme';
import {
  AddAndDeleteObjectsCommand,
  DeleteObjectsBatchCommand,
  SetCityThemeCommand,
  areMapObjectsEqual,
  createBuildingObject,
  createPathObject,
  createPlazaObject
} from '../../src/objects/objectCommands';
import {
  adaptPlotPolygonToSurroundings,
  buildPolygonBlockObjects,
  insetPolygon
} from '../../src/city/polygonBlockBuilder';
import { routeManorLordsRoad } from '../../src/city/smartRoadRouter';
import {
  distPointToSegment,
  doOrientedRectsOverlap,
  findNearestUrbanStreet,
  findOverlappingBuildingIdsForPlaza,
  findSnapPointForPathKind,
  findSnapPointOnUrbanPaths,
  getPathWorldPoints,
  sampleLandMaskAtDoc,
  segmentIntersection
} from '../../src/city/geometry';
import {
  findBuildingsInBrushStroke,
  generateDistrictBuildingsAlongStroke
} from '../../src/city/smartDistrictBrush';
import {
  buildSmartCityWallObjects,
  generateStreetGridInRect
} from '../../src/city/streetGridTool';
import {
  buildCircularArcPoints,
  detectAutoWallSide,
  rectifyFreehandWallPolyline,
  snapWallSegmentAngle
} from '../../src/city/wallGeometry';
import {
  CITY_GENERATOR_PRESETS,
  generateProceduralCity
} from '../../src/city/cityGenerator';
import { exportProjectArchive, importProjectArchive } from '../../src/persistence';
import {
  drawBuildingToContext,
  drawPlazaToContext,
  drawUrbanPathSegmentsToContext
} from '../../src/render/cityRenderer';
import { drawMapObjectsToContext } from '../../src/render/objectMetrics';
import { getRiverWorldSpinePoints } from '../../src/render/riverRenderer';
import { EditorStore } from '../../src/state/editorStore';

function createMockCanvasContext(): {
  ctx: CanvasRenderingContext2D;
  ops: string[];
} {
  const ops: string[] = [];
  const ctx = {
    save: () => ops.push('save'),
    restore: () => ops.push('restore'),
    translate: () => ops.push('translate'),
    rotate: () => ops.push('rotate'),
    scale: () => ops.push('scale'),
    beginPath: () => ops.push('beginPath'),
    closePath: () => ops.push('closePath'),
    moveTo: () => {},
    lineTo: () => {},
    arc: () => {},
    ellipse: () => {},
    rect: () => ops.push('rect'),
    clip: () => ops.push('clip'),
    fill: () => ops.push('fill'),
    stroke: () => ops.push('stroke'),
    fillRect: () => ops.push('fillRect'),
    strokeRect: () => ops.push('strokeRect'),
    setLineDash: () => {},
    globalAlpha: 1,
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineCap: 'round',
    lineJoin: 'round',
    font: '16px serif',
    textBaseline: 'top',
    fillText: () => {},
    strokeText: () => {}
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, ops };
}

describe('Modalità Urbana / Città (kind: "city")', () => {
  it('inizializza una carta città con terra precompilata, 5 livelli e temi dedicati', () => {
    const cityDoc = createEmptyDocument({ kind: 'city', title: 'Porto Azzurro' });
    expect(cityDoc.manifest.kind).toBe('city');
    expect(cityDoc.theme.id).toBe(CITY_MEDIEVAL_THEME.id);
    expect(cityDoc.manifest.layers).toHaveLength(5);
    expect(cityDoc.manifest.layers.some((l) => l.id === DEFAULT_LAYER_BUILDINGS_ID)).toBe(true);
    expect(cityDoc.terrain.mask.every((v) => v === 255)).toBe(true);

    expect(getThemesForEnvironment('world')).toEqual(MAP_THEMES);
    expect(getThemesForEnvironment('city')).toEqual(CITY_THEMES);
    expect(CITY_THEMES.length).toBe(4);
    expect(validateDocumentManifest(cityDoc.manifest).kind).toBe('city');
  });

  it('supporta il round-trip archivio .zip per edifici, piazze e tracciati urbani', async () => {
    const cityDoc = createEmptyDocument({ kind: 'city', title: 'Archivio Borgo' });
    const street = createPathObject({
      layerId: DEFAULT_LAYER_VECTORS_ID,
      kind: 'avenue',
      points: [200, 300, 900, 300],
      theme: cityDoc.theme
    });
    const bldg = createBuildingObject({
      layerId: DEFAULT_LAYER_BUILDINGS_ID,
      shape: 'cathedral',
      x: 520,
      y: 230,
      width: 68,
      height: 44,
      rotationDeg: 15,
      roofColor: '#7B342C'
    });
    const plaza = createPlazaObject({
      layerId: DEFAULT_LAYER_VECTORS_ID,
      shape: 'octagon',
      x: 520,
      y: 360,
      width: 96,
      height: 96,
      fillColor: '#DDD1B8',
      borderColor: '#4B3A2C',
      centerpiece: 'fountain'
    });
    cityDoc.manifest.objects = [street, plaza, bldg];

    const zipBytes = await exportProjectArchive(cityDoc);
    const imported = await importProjectArchive(zipBytes);

    expect(imported.document.manifest.kind).toBe('city');
    expect(imported.document.manifest.objects).toHaveLength(3);
    const importedBldg = imported.document.manifest.objects.find((o) => o.type === 'building');
    const importedPlaza = imported.document.manifest.objects.find((o) => o.type === 'plaza');
    const importedStreet = imported.document.manifest.objects.find((o) => o.type === 'path');
    expect(importedBldg?.type).toBe('building');
    expect(importedPlaza?.type).toBe('plaza');
    expect(importedStreet?.type).toBe('path');
    if (importedBldg?.type === 'building') {
      expect(importedBldg.shape).toBe('cathedral');
      expect(importedBldg.rotationDeg).toBe(15);
    }
    if (importedPlaza?.type === 'plaza') {
      expect(importedPlaza.shape).toBe('octagon');
      expect(importedPlaza.centerpiece).toBe('fountain');
    }
  });

  it('pennello quartiere intelligente: evita acqua, allinea alle strade e previene collisioni', () => {
    const doc = createEmptyDocument({ kind: 'city', seed: 1234 });
    const { widthPx, heightPx, mask } = doc.terrain;
    // Allaga il quadrante sinistro (x < 35% larghezza)
    for (let py = 0; py < heightPx; py += 1) {
      for (let px = 0; px < Math.floor(widthPx * 0.35); px += 1) {
        mask[py * widthPx + px] = 0;
      }
    }

    // Aggiungi una strada diagonale inclinata di ~20° nella zona asciutta
    const road = createPathObject({
      kind: 'road',
      points: [1200, 900, 2200, 1260],
      strokeWidthDoc: 10,
      theme: doc.theme
    });
    doc.manifest.objects.push(road);

    const strokePts = [
      { x: 400, y: 900 }, // in acqua: nessuno edificio deve nascere qui
      { x: 1400, y: 970 },
      { x: 1650, y: 1060 },
      { x: 1900, y: 1150 }
    ];

    const created = generateDistrictBuildingsAlongStroke(doc, strokePts, {
      diameterDoc: 150,
      density: 0.85,
      buildingScale: 1.0,
      irregularity: 0.1,
      preset: 'residential',
      seed: 999
    });

    expect(created.length).toBeGreaterThanOrEqual(4);

    for (let i = 0; i < created.length; i += 1) {
      const b = created[i];
      // Ogni centro e su terraferma
      expect(sampleLandMaskAtDoc(doc, b.x, b.y)).toBe(true);
      // Nessuna sovrapposizione SAT tra edifici generati
      for (let j = i + 1; j < created.length; j += 1) {
        expect(doOrientedRectsOverlap(b, created[j], 0.5)).toBe(false);
      }
    }

    // Verifica allineamento medio alla strada vicina (~19.8°)
    const nearRoad = findNearestUrbanStreet(doc, 1650, 1060, 150);
    expect(nearRoad).not.toBeNull();
    expect(Math.abs(nearRoad!.angleDeg - 19.8)).toBeLessThan(1.5);

    // Verifica cancellazione selettiva edifici con findBuildingsInBrushStroke
    doc.manifest.objects.push(...created);
    const erasedIds = findBuildingsInBrushStroke(
      doc,
      [{ x: created[0].x, y: created[0].y }],
      120
    );
    expect(erasedIds).toContain(created[0].id);
  });

  it('griglia stradale supporta stili ortogonale, organico e radiale e snap incroci', () => {
    const doc = createEmptyDocument({ kind: 'city', seed: 515 });
    for (const style of ['orthogonal', 'organic', 'radial'] as const) {
      const generated = generateStreetGridInRect(
        doc,
        { x: 500, y: 400, width: 700, height: 550 },
        {
          style,
          spacingDoc: 96,
          angleDeg: 10,
          autoFillBuildings: style === 'orthogonal',
          districtPreset: 'residential',
          density: 0.7,
          buildingScale: 1,
          irregularity: 0.25
        }
      );
      const roads = generated.filter((o) => o.type === 'path');
      expect(roads.length).toBeGreaterThanOrEqual(3);
      if (style === 'orthogonal') {
        const bldgs = generated.filter((o) => o.type === 'building');
        expect(bldgs.length).toBeGreaterThan(0);
      }
    }

    // Snap incroci su strade esistenti
    const existingRoad = createPathObject({
      kind: 'road',
      points: [400, 600, 1100, 600],
      theme: doc.theme
    });
    doc.manifest.objects.push(existingRoad);
    const snapHit = findSnapPointOnUrbanPaths(doc, 742, 608, 20);
    expect(snapHit.snapped).toBe(true);
    expect(Math.abs(snapHit.y - 600)).toBeLessThan(1e-6);
  });

  it('mura cittadine creano cortina, torrioni periodici e porte agli incroci stradali', () => {
    const doc = createEmptyDocument({ kind: 'city' });
    const horizontalRoad = createPathObject({
      kind: 'avenue',
      points: [300, 700, 1400, 700],
      strokeWidthDoc: 15,
      theme: doc.theme
    });
    doc.manifest.objects.push(horizontalRoad);

    const wallItems = buildSmartCityWallObjects(doc, [850, 350, 850, 1050], {
      strokeWidthDoc: 14,
      towerSpacingDoc: 120,
      autoTowers: true,
      autoGates: true
    });

    const wallPath = wallItems.find((o) => o.type === 'path');
    expect(wallPath?.type).toBe('path');
    if (wallPath?.type === 'path') {
      expect(wallPath.kind).toBe('wall');
    }
    const gatehouses = wallItems.filter(
      (o) => o.type === 'building' && o.districtTag === 'gatehouse'
    );
    const bastionTowers = wallItems.filter(
      (o) => o.type === 'building' && o.districtTag === 'wall-tower'
    );
    expect(gatehouses).toHaveLength(2);
    expect(bastionTowers.length).toBeGreaterThanOrEqual(3);
  });

  it('piazza individua edifici sovrapposti e li sgombera atomicamente con Undo/Redo', () => {
    const doc = createEmptyDocument({ kind: 'city' });
    const store = new EditorStore({ initialDocument: doc });

    const insideBldg = createBuildingObject({
      shape: 'rect',
      x: 1000,
      y: 800,
      width: 34,
      height: 24,
      roofColor: '#9E4638'
    });
    const outsideBldg = createBuildingObject({
      shape: 'rect',
      x: 1600,
      y: 1200,
      width: 34,
      height: 24,
      roofColor: '#9E4638'
    });
    doc.manifest.objects = [insideBldg, outsideBldg];

    const plaza = createPlazaObject({
      shape: 'circle',
      x: 1000,
      y: 800,
      width: 110,
      height: 110,
      fillColor: '#DDD1B8',
      borderColor: '#4B3A2C',
      centerpiece: 'fountain'
    });

    const overlappingIds = findOverlappingBuildingIdsForPlaza(doc, plaza);
    expect(overlappingIds).toEqual([insideBldg.id]);

    store.executeCommand(
      new AddAndDeleteObjectsCommand([plaza], overlappingIds, 'Aggiungi piazza')
    );
    expect(store.getDocument().manifest.objects.map((o) => o.id)).toEqual([
      outsideBldg.id,
      plaza.id
    ]);

    expect(store.undo()).toBe(true);
    expect(store.getDocument().manifest.objects.map((o) => o.id)).toEqual([
      insideBldg.id,
      outsideBldg.id
    ]);

    expect(store.redo()).toBe(true);
    expect(store.getDocument().manifest.objects.map((o) => o.id)).toEqual([
      outsideBldg.id,
      plaza.id
    ]);

    const delBatch = new DeleteObjectsBatchCommand([outsideBldg.id], 'Cancella edifici');
    store.executeCommand(delBatch);
    expect(store.getDocument().manifest.objects.map((o) => o.id)).toEqual([plaza.id]);
    store.undo();
    expect(store.getDocument().manifest.objects).toHaveLength(2);
    store.dispose();
  });

  it('generatore città procedurale (4 preset) e cambio tema/planimetria sono annullabili in 1 passo', () => {
    const emptyCity = createEmptyDocument({ kind: 'city' });
    const store = new EditorStore({ initialDocument: emptyCity });

    for (const preset of CITY_GENERATOR_PRESETS) {
      const res = generateProceduralCity(emptyCity, {
        preset: preset.id,
        seed: 2026,
        citySizePercent: preset.defaultSizePercent,
        densityPercent: preset.defaultDensityPercent,
        waterfront: preset.defaultWaterfront,
        hasWalls: preset.defaultHasWalls
      });
      expect(res.objects.some((o) => o.type === 'building')).toBe(true);
      expect(res.objects.some((o) => o.type === 'plaza')).toBe(true);
      expect(res.objects.some((o) => o.type === 'path')).toBe(true);
      expect(res.objects.some((o) => o.type === 'label')).toBe(true);
    }

    store.generateCity(
      {
        preset: 'harbor-canals',
        seed: 4412,
        citySizePercent: 72,
        densityPercent: 75,
        waterfront: 'harbor',
        hasWalls: false
      },
      CITY_MEDIEVAL_THEME
    );
    const countAfterGen = store.getDocument().manifest.objects.length;
    expect(countAfterGen).toBeGreaterThan(25);
    expect(store.getDocument().terrain.mask.some((v) => v === 0)).toBe(true);

    // Undo in 1 passaggio
    expect(store.undo()).toBe(true);
    expect(store.getDocument().manifest.objects).toHaveLength(0);
    expect(store.getDocument().terrain.mask.every((v) => v === 255)).toBe(true);

    // Redo in 1 passaggio
    expect(store.redo()).toBe(true);
    expect(store.getDocument().manifest.objects).toHaveLength(countAfterGen);

    // Cambio stile urbano verso planimetria piatta a inchiostro
    store.setTheme(CITY_INKPLAN_THEME);
    expect(store.getDocument().theme.id).toBe(CITY_INKPLAN_THEME.id);
    expect(store.getDocument().theme.city?.renderStyle).toBe('ink-plan');

    // Undo ripristina tema precedente e colori tetti precedenti
    expect(store.undo()).toBe(true);
    expect(store.getDocument().theme.id).toBe(CITY_MEDIEVAL_THEME.id);

    const cmdCheck = new SetCityThemeCommand(store.getDocument(), CITY_INKPLAN_THEME);
    expect(cmdCheck.kind).toBe('set-city-theme');
    store.dispose();
  });

  it('rendering Canvas2D supporta tetti 2.5D, planimetria a inchiostro, piazze e strade urbane', () => {
    const doc = createEmptyDocument({ kind: 'city' });
    const { ctx, ops } = createMockCanvasContext();

    for (const shape of ['rect', 'l-shape', 'courtyard', 'tower', 'cathedral', 'market'] as const) {
      const b = createBuildingObject({
        shape,
        x: 300,
        y: 300,
        width: 50,
        height: 36,
        rotationDeg: 25,
        roofColor: '#9E4638'
      });
      drawBuildingToContext(ctx, b, CITY_MEDIEVAL_THEME, 1, 1);
      drawBuildingToContext(ctx, b, CITY_INKPLAN_THEME, 1, 1, { applyTransform: false });
    }

    for (const pShape of ['rect', 'circle', 'octagon'] as const) {
      for (const c of ['none', 'fountain', 'obelisk', 'market-stalls', 'tree'] as const) {
        const plaza = createPlazaObject({
          shape: pShape,
          x: 600,
          y: 500,
          width: 90,
          height: 80,
          fillColor: '#DDD1B8',
          borderColor: '#4B3A2C',
          centerpiece: c
        });
        drawPlazaToContext(ctx, plaza, CITY_MEDIEVAL_THEME, 1, 1);
      }
    }

    for (const kind of ['avenue', 'alley', 'canal', 'wall'] as const) {
      const p = createPathObject({
        kind,
        points: [100, 100, 400, 220],
        theme: doc.theme
      });
      expect(drawUrbanPathSegmentsToContext(ctx, p, p.points, doc.theme, 1, 1)).toBe(true);
    }

    doc.manifest.objects = [
      createPathObject({ kind: 'wall', points: [100, 100, 400, 100], theme: doc.theme }),
      createPlazaObject({
        shape: 'rect',
        x: 250,
        y: 250,
        width: 80,
        height: 60,
        fillColor: '#DDD1B8',
        borderColor: '#4B3A2C',
        centerpiece: 'fountain'
      }),
      createBuildingObject({
        shape: 'rect',
        x: 350,
        y: 250,
        width: 40,
        height: 28,
        roofColor: '#9E4638'
      })
    ];
    drawMapObjectsToContext(ctx, doc, new Map(), 1, 1);

    expect(ops.filter((o) => o === 'fill').length).toBeGreaterThan(20);
    expect(ops.filter((o) => o === 'stroke').length).toBeGreaterThan(20);
  });

  it('rete stradale organica genera 1-4 arterie principali e fitta rete non-ortogonale connessa', () => {
    const doc = createEmptyDocument({ kind: 'city', seed: 919 });
    const configs = [
      { rect: { x: 400, y: 350, width: 320, height: 240 }, seed: 11 },
      { rect: { x: 350, y: 280, width: 880, height: 640 }, seed: 42 },
      { rect: { x: 240, y: 220, width: 1200, height: 860 }, seed: 777 }
    ];

    for (const cfg of configs) {
      const generated = generateStreetGridInRect(doc, cfg.rect, {
        style: 'organic',
        spacingDoc: 96,
        angleDeg: 14,
        autoFillBuildings: false,
        districtPreset: 'residential',
        density: 0.72,
        buildingScale: 1,
        irregularity: 0.35,
        seed: cfg.seed
      });

      const paths = generated.filter((o) => o.type === 'path');
      const avenues = paths.filter((p) => p.kind === 'avenue');
      const secondary = paths.filter((p) => p.kind === 'road' || p.kind === 'alley');

      expect(avenues.length).toBeGreaterThanOrEqual(1);
      expect(avenues.length).toBeLessThanOrEqual(4);
      expect(secondary.length).toBeGreaterThanOrEqual(6);

      // Verify organic angular diversity (NOT just 0/90 deg orthogonal axes)
      const angleBuckets = new Set<number>();
      for (const p of paths) {
        const wPts = getPathWorldPoints(p);
        for (let i = 0; i < wPts.length / 2 - 1; i += 1) {
          const deg =
            (((Math.atan2(wPts[i * 2 + 3] - wPts[i * 2 + 1], wPts[i * 2 + 2] - wPts[i * 2]) *
              180) /
              Math.PI) %
              180 +
              180) %
            180;
          angleBuckets.add(Math.floor(deg / 18)); // 10 buckets of 18 deg across [0..180)
        }
      }
      expect(angleBuckets.size).toBeGreaterThanOrEqual(5);

      // Verify every secondary road attaches to at least one other road/avenue
      for (const sec of secondary) {
        const wPts = getPathWorldPoints(sec);
        const startX = wPts[0];
        const startY = wPts[1];
        let touchesOther = false;
        for (const other of paths) {
          if (other.id === sec.id) continue;
          const oPts = getPathWorldPoints(other);
          for (let j = 0; j < oPts.length / 2 - 1; j += 1) {
            const hit = distPointToSegment(
              startX,
              startY,
              oPts[j * 2],
              oPts[j * 2 + 1],
              oPts[j * 2 + 2],
              oPts[j * 2 + 3]
            );
            if (hit.dist < 3) {
              touchesOther = true;
              break;
            }
          }
          if (touchesOther) break;
        }
        expect(touchesOther).toBe(true);
      }
    }
  });

  it('esegue compositing a due passate (casing -> fill) su strade, piazze e fiumi affluenti + snap fiume e piazza ruotata', () => {
    const doc = createEmptyDocument({ kind: 'city', seed: 123 });
    const palette = CITY_MEDIEVAL_THEME.city!;

    const roadA = createPathObject({
      kind: 'road',
      points: [200, 400, 900, 400],
      strokeWidthDoc: 10,
      theme: doc.theme
    });
    const roadB = createPathObject({
      kind: 'avenue',
      points: [550, 150, 550, 750],
      strokeWidthDoc: 16,
      theme: doc.theme
    });
    const plaza = createPlazaObject({
      shape: 'rect',
      x: 550,
      y: 400,
      width: 100,
      height: 80,
      rotationDeg: 35,
      fillColor: palette.plazaFill,
      borderColor: palette.streetBorder,
      centerpiece: 'none'
    });
    const riverMain = createPathObject({
      kind: 'river',
      points: [100, 150, 400, 260, 750, 320],
      strokeWidthDoc: 10,
      theme: doc.theme
    });
    const riverTributary = createPathObject({
      kind: 'river',
      points: [260, 50, 390, 250],
      strokeWidthDoc: 7,
      theme: doc.theme
    });
    doc.manifest.objects = [roadA, plaza, roadB, riverMain, riverTributary];

    const trace: Array<{ op: 'stroke' | 'fill'; style: unknown; width?: number }> = [];
    const ctxState = {
      save: () => {},
      restore: () => {},
      translate: () => {},
      rotate: () => {},
      beginPath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      arc: () => {},
      ellipse: () => {},
      rect: () => {},
      clip: () => {},
      closePath: () => {},
      setLineDash: () => {},
      globalAlpha: 1,
      strokeStyle: '#000',
      fillStyle: '#000',
      lineWidth: 1,
      stroke: () => {
        trace.push({ op: 'stroke', style: ctxState.strokeStyle, width: ctxState.lineWidth });
      },
      fill: () => {
        trace.push({ op: 'fill', style: ctxState.fillStyle });
      }
    };
    const ctx = ctxState as unknown as CanvasRenderingContext2D;

    drawMapObjectsToContext(ctx, doc, new Map(), 1, 1);

    // Every streetBorder stroke (casing) must appear strictly BEFORE streetFill & plazaFill fills
    const streetBorderIdxs = trace
      .map((t, i) => (t.op === 'stroke' && t.style === palette.streetBorder && (t.width ?? 0) >= 3 ? i : -1))
      .filter((i) => i >= 0);
    const streetFillIdxs = trace
      .map((t, i) => (t.op === 'stroke' && t.style === palette.streetFill ? i : -1))
      .filter((i) => i >= 0);
    const plazaFillIdx = trace.findIndex((t) => t.op === 'fill' && t.style === palette.plazaFill);

    expect(streetBorderIdxs.length).toBeGreaterThanOrEqual(3);
    expect(streetFillIdxs.length).toBe(2);
    expect(plazaFillIdx).toBeGreaterThan(-1);
    expect(Math.max(...streetBorderIdxs)).toBeLessThan(Math.min(...streetFillIdxs));
    expect(Math.max(...streetFillIdxs)).toBeLessThan(plazaFillIdx);

    // River water fill happens strictly after both river casing passes
    const riverWaterIdxs = trace
      .map((t, i) => (t.op === 'fill' && t.style === doc.theme.colors.pathRiver ? i : -1))
      .filter((i) => i >= 0);
    expect(riverWaterIdxs).toHaveLength(2);
    expect(riverWaterIdxs[0]).toBeGreaterThan(2); // after both valley & bank casing fills

    // Tributary snap hits meandered spine of riverMain
    const spinePts = getRiverWorldSpinePoints(riverMain);
    const midSpineIdx = Math.floor(spinePts.length / 4);
    const midX = spinePts[midSpineIdx * 2];
    const midY = spinePts[midSpineIdx * 2 + 1];
    const riverSnap = findSnapPointForPathKind(doc, midX + 5, midY - 6, 'river', 24);
    expect(riverSnap.snapped).toBe(true);
    expect(Math.hypot(riverSnap.x - midX, riverSnap.y - midY)).toBeLessThan(6);

    // Road snap works on rotated plaza boundary
    const plazaSnap = findSnapPointForPathKind(doc, plaza.x + 62, plaza.y + 38, 'road', 32);
    expect(plazaSnap.snapped).toBe(true);
  });

  it('geometria mura: rettificazione mano libera, archi circolari, snap angolare e lato esterno automatico', () => {
    // 1. Mano libera quasi dritta con tremolio -> rettificata a 2 vertici aperti
    const shakyLine: number[] = [];
    for (let i = 0; i <= 10; i += 1) {
      shakyLine.push(100 + i * 30, 200 + (i % 2 === 0 ? 3 : -3));
    }
    const straight = rectifyFreehandWallPolyline(shakyLine, { strokeWidthDoc: 13 });
    expect(straight.closed).toBe(false);
    expect(straight.points).toHaveLength(4);
    expect(Math.hypot(straight.points[0] - 100, straight.points[1] - 200)).toBeLessThan(8);
    expect(Math.hypot(straight.points[2] - 400, straight.points[3] - 200)).toBeLessThan(8);

    // 2. Mano libera poligonale chiusa (rettangolo con rumore e ritorno vicino a P0)
    const closedQuad: number[] = [
      200, 200, 320, 203, 440, 199,
      442, 310, 439, 420,
      320, 423, 202, 419,
      198, 310, 205, 206
    ];
    const quadRect = rectifyFreehandWallPolyline(closedQuad, { strokeWidthDoc: 13 });
    expect(quadRect.closed).toBe(true);
    expect(quadRect.points.length / 2).toBeGreaterThanOrEqual(4);
    expect(quadRect.points.length / 2).toBeLessThanOrEqual(6);

    // 3. Arco circolare a 3 punti: semicirconferenza raggio 100 centrata in (200, 300)
    const smoothArc = buildCircularArcPoints(100, 300, 300, 300, 200, 200, { faceted: false });
    expect(smoothArc.length / 2).toBeGreaterThanOrEqual(12);
    expect(smoothArc[0]).toBeCloseTo(100, 1);
    expect(smoothArc[1]).toBeCloseTo(300, 1);
    expect(smoothArc[smoothArc.length - 2]).toBeCloseTo(300, 1);
    expect(smoothArc[smoothArc.length - 1]).toBeCloseTo(300, 1);
    const midIdx = Math.floor(smoothArc.length / 4) * 2;
    const midR = Math.hypot(smoothArc[midIdx] - 200, smoothArc[midIdx + 1] - 300);
    expect(midR).toBeCloseTo(100, 0);

    const facetedArc = buildCircularArcPoints(100, 300, 300, 300, 200, 200, {
      faceted: true,
      facetLengthDoc: 55
    });
    expect(facetedArc.length / 2).toBeGreaterThanOrEqual(4);
    expect(facetedArc.length / 2).toBeLessThanOrEqual(10);

    // 4. Snap angolare a multipli di 15° e determinazione lato esterno in coordinate Y-down
    const snap0 = snapWallSegmentAngle(0, 0, 100, 4, 15);
    expect(snap0.x).toBeGreaterThan(99);
    expect(Math.abs(snap0.y)).toBeLessThan(0.01);

    const snap45 = snapWallSegmentAngle(0, 0, 90, 88, 15);
    expect(Math.abs(snap45.x - snap45.y)).toBeLessThan(0.5);

    // CW in Y-down -> esterno a destra (-1); CCW -> esterno a sinistra (+1)
    const cwSquare = [100, 100, 400, 100, 400, 400, 100, 400];
    const ccwSquare = [100, 100, 100, 400, 400, 400, 400, 100];
    expect(detectAutoWallSide(cwSquare, true, createEmptyDocument({ kind: 'city' }))).toBe(-1);
    expect(detectAutoWallSide(ccwSquare, true, createEmptyDocument({ kind: 'city' }))).toBe(1);
  });

  it('genera i 4 stili di mura con torrioni angolari, varchi stradali reali e persistenza ZIP', async () => {
    const doc = createEmptyDocument({ kind: 'city', theme: CITY_MEDIEVAL_THEME });
    const crossRoad = createPathObject({
      kind: 'avenue',
      points: [200, 500, 1000, 500],
      strokeWidthDoc: 16,
      theme: doc.theme
    });
    doc.manifest.objects.push(crossRoad);

    // 1. Pietra chiusa con varchi reali + torri angolari + suddivisione simmetrica
    const ringPts = [350, 320, 850, 320, 850, 680, 350, 680];
    const stoneObjs = buildSmartCityWallObjects(doc, ringPts, {
      strokeWidthDoc: 14,
      towerSpacingDoc: 160,
      autoTowers: true,
      autoGates: true,
      wallStyle: 'stone',
      towerShape: 'round',
      wallClosed: true
    });
    const stoneWall = stoneObjs.find((o): o is PathObject => o.type === 'path');
    expect(stoneWall).toBeDefined();
    expect(stoneWall!.wallStyle).toBe('stone');
    expect(stoneWall!.wallClosed).toBe(true);
    expect(stoneWall!.smooth).toBe(false);
    expect(stoneWall!.wallGates?.length).toBe(2); // attraversa due cortine verticali a x=350 e x=850
    const gatehouses = stoneObjs.filter((o) => o.type === 'building' && o.districtTag === 'gatehouse');
    const cornerTowers = stoneObjs.filter((o) => o.type === 'building' && o.districtTag === 'wall-tower');
    expect(gatehouses).toHaveLength(4);
    expect(cornerTowers.length).toBeGreaterThanOrEqual(4);

    // Nessuna torre intermedia deve cadere dentro un varco stradale
    const closedVerts: Array<{ x: number; y: number }> = [];
    for (let i = 0; i < ringPts.length / 2; i += 1) {
      closedVerts.push({ x: ringPts[i * 2], y: ringPts[i * 2 + 1] });
    }
    const pointAtDist = (d: number) => {
      let acc = 0;
      for (let i = 0; i < closedVerts.length; i += 1) {
        const a = closedVerts[i];
        const b = closedVerts[(i + 1) % closedVerts.length];
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        if (acc + len >= d) {
          const t = (d - acc) / len;
          return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
        }
        acc += len;
      }
      return closedVerts[0];
    };
    for (const g of stoneWall!.wallGates!) {
      const gateCenter = pointAtDist(g.distanceDoc);
      expect(g.halfWidthDoc).toBeGreaterThan(6);
      for (const t of cornerTowers) {
        expect(Math.hypot(t.x - gateCenter.x, t.y - gateCenter.y)).toBeGreaterThan(
          g.halfWidthDoc * 0.85
        );
      }
    }

    // 2. Palizzata con torri quadrate
    const palisadeObjs = buildSmartCityWallObjects(doc, [300, 200, 700, 200], {
      strokeWidthDoc: 11,
      towerSpacingDoc: 120,
      autoTowers: true,
      autoGates: false,
      wallStyle: 'palisade',
      towerShape: 'square',
      wallClosed: false
    });
    const palisadeWall = palisadeObjs.find((o): o is PathObject => o.type === 'path')!;
    const palisadeTowers = palisadeObjs.filter((o) => o.type === 'building');
    expect(palisadeWall.wallStyle).toBe('palisade');
    expect(palisadeTowers.length).toBeGreaterThanOrEqual(2);
    expect(palisadeTowers.every((b) => b.type === 'building' && b.shape === 'rect')).toBe(true);

    // 3. Bastioni stellari
    const bastionObjs = buildSmartCityWallObjects(doc, ringPts, {
      strokeWidthDoc: 15,
      towerSpacingDoc: 200,
      autoTowers: true,
      autoGates: true,
      wallStyle: 'bastion',
      towerShape: 'square',
      wallClosed: true,
      invertSide: true
    });
    const bastionWall = bastionObjs.find((o): o is PathObject => o.type === 'path')!;
    expect(bastionWall.wallStyle).toBe('bastion');
    expect(bastionWall.wallSide).toBe(-stoneWall!.wallSide!);

    // 4. Muretto: nessuna torre e nessun varco/porta automatica anche attraversando strade
    const lowWallObjs = buildSmartCityWallObjects(doc, ringPts, {
      strokeWidthDoc: 7,
      towerSpacingDoc: 90,
      autoTowers: true,
      autoGates: true,
      wallStyle: 'low-wall',
      wallClosed: true
    });
    expect(lowWallObjs).toHaveLength(1);
    expect((lowWallObjs[0] as PathObject).wallStyle).toBe('low-wall');
    expect((lowWallObjs[0] as PathObject).wallGates).toBeUndefined();

    // 5. Round-trip archivio ZIP mantiene wallStyle, wallSide, wallClosed e wallGates
    doc.manifest.objects.push(...stoneObjs, ...palisadeObjs, ...bastionObjs, ...lowWallObjs);
    const bytes = await exportProjectArchive(doc);
    const restored = await importProjectArchive(bytes);
    const restoredStone = restored.document.manifest.objects.find((o) => o.id === stoneWall!.id) as PathObject;
    expect(restoredStone.wallStyle).toBe('stone');
    expect(restoredStone.wallSide).toBe(stoneWall!.wallSide);
    expect(restoredStone.wallClosed).toBe(true);
    expect(restoredStone.wallGates).toEqual(stoneWall!.wallGates);
  });

  it('renderizza correttamente tutti gli stili di mura e varchi reali sia in 2.5D sia in Planimetria', () => {
    const createDrawRecorder = () => {
      const ops: Array<{ op: 'stroke' | 'fill'; stroke: string; fill: string; width: number }> = [];
      const state = {
        strokeStyle: '#000',
        fillStyle: '#000',
        lineWidth: 1,
        lineJoin: 'miter',
        lineCap: 'butt',
        globalAlpha: 1,
        save: () => {},
        restore: () => {},
        translate: () => {},
        rotate: () => {},
        scale: () => {},
        beginPath: () => {},
        moveTo: () => {},
        lineTo: () => {},
        quadraticCurveTo: () => {},
        bezierCurveTo: () => {},
        arc: () => {},
        rect: () => {},
        clip: () => {},
        closePath: () => {},
        setLineDash: () => {},
        fillText: () => {},
        strokeText: () => {},
        measureText: () => ({ width: 20 }),
        stroke: () => {
          ops.push({
            op: 'stroke',
            stroke: String(state.strokeStyle),
            fill: String(state.fillStyle),
            width: Number(state.lineWidth)
          });
        },
        fill: () => {
          ops.push({
            op: 'fill',
            stroke: String(state.strokeStyle),
            fill: String(state.fillStyle),
            width: Number(state.lineWidth)
          });
        }
      };
      return { ops, ctx: state as unknown as CanvasRenderingContext2D };
    };

    for (const theme of [CITY_MEDIEVAL_THEME, CITY_INKPLAN_THEME]) {
      for (const wallStyle of ['stone', 'palisade', 'bastion', 'low-wall'] as const) {
        const doc = createEmptyDocument({ kind: 'city', theme });
        const wall = createPathObject({
          kind: 'wall',
          points: [200, 200, 650, 200, 650, 500, 200, 500],
          strokeWidthDoc: 13,
          smooth: false,
          wallStyle,
          wallSide: -1,
          wallClosed: true,
          wallGates: wallStyle === 'low-wall' ? undefined : [{ distanceDoc: 225, halfWidthDoc: 16 }],
          theme
        });
        doc.manifest.objects.push(wall);
        const { ops, ctx } = createDrawRecorder();
        drawMapObjectsToContext(ctx, doc, new Map(), 1, 1);

        if (wallStyle === 'low-wall') {
          expect(ops.length).toBeGreaterThanOrEqual(3);
        } else {
          expect(ops.length).toBeGreaterThanOrEqual(6);
        }
        if (wallStyle === 'bastion') {
          expect(ops.filter((o) => o.op === 'fill').length).toBeGreaterThanOrEqual(4);
        }
      }
    }
  });

  it('connette due reti organiche adiacenti, genera edifici grandi negli isolati e valida i 4 preset di città', () => {
    const doc = createEmptyDocument({ kind: 'city', seed: 3141 });

    // 1. Prima rete organica con auto-popolamento edifici
    const net1 = generateStreetGridInRect(
      doc,
      { x: 240, y: 260, width: 640, height: 520 },
      {
        style: 'organic',
        spacingDoc: 112,
        angleDeg: 8,
        autoFillBuildings: true,
        districtPreset: 'residential',
        density: 0.85,
        buildingScale: 1,
        irregularity: 0.3,
        seed: 101
      }
    );
    const roads1 = net1.filter((o): o is PathObject => o.type === 'path');
    const bldgs1 = net1.filter((o) => o.type === 'building');
    expect(roads1.length).toBeGreaterThanOrEqual(6);
    expect(bldgs1.length).toBeGreaterThanOrEqual(10);
    // Verifica presenza di almeno un edificio grande (anchor) oltre alle casette ordinarie
    expect(bldgs1.some((b) => b.width >= 52 || b.height >= 52)).toBe(true);

    doc.manifest.objects.push(...net1);

    // 2. Seconda rete organica adiacente/leggermente sovrapposta: deve intersecarsi con la prima
    const net2 = generateStreetGridInRect(
      doc,
      { x: 860, y: 260, width: 640, height: 520 },
      {
        style: 'organic',
        spacingDoc: 112,
        angleDeg: -10,
        autoFillBuildings: true,
        districtPreset: 'market-quarter',
        density: 0.82,
        buildingScale: 1,
        irregularity: 0.3,
        seed: 202
      }
    );
    const roads2 = net2.filter((o): o is PathObject => o.type === 'path');
    expect(roads2.length).toBeGreaterThanOrEqual(6);

    let junctionCount = 0;
    for (const r2 of roads2) {
      const pts2 = getPathWorldPoints(r2);
      const endpoints = [
        { x: pts2[0], y: pts2[1] },
        { x: pts2[pts2.length - 2], y: pts2[pts2.length - 1] }
      ];
      for (const ep of endpoints) {
        let touched = false;
        for (const r1 of roads1) {
          const pts1 = getPathWorldPoints(r1);
          for (let i = 0; i < pts1.length / 2 - 1; i += 1) {
            const hit = distPointToSegment(
              ep.x,
              ep.y,
              pts1[i * 2],
              pts1[i * 2 + 1],
              pts1[i * 2 + 2],
              pts1[i * 2 + 3]
            );
            if (hit.dist <= 3.5) {
              touched = true;
              break;
            }
          }
          if (touched) break;
        }
        if (touched) junctionCount += 1;
      }
      // Also count mid-segment intersections where roads2 cross roads1
      for (const r1 of roads1) {
        const pts1 = getPathWorldPoints(r1);
        for (let i = 0; i < pts2.length / 2 - 1; i += 1) {
          for (let j = 0; j < pts1.length / 2 - 1; j += 1) {
            if (
              segmentIntersection(
                pts2[i * 2],
                pts2[i * 2 + 1],
                pts2[i * 2 + 2],
                pts2[i * 2 + 3],
                pts1[j * 2],
                pts1[j * 2 + 1],
                pts1[j * 2 + 2],
                pts1[j * 2 + 3]
              )
            ) {
              junctionCount += 1;
              break;
            }
          }
        }
      }
    }
    expect(junctionCount).toBeGreaterThanOrEqual(2);

    // 3. Tutti i 4 preset procedurali di città: nessun edificio in acqua
    const emptyCity = createEmptyDocument({ kind: 'city' });
    for (const preset of CITY_GENERATOR_PRESETS) {
      const res = generateProceduralCity(emptyCity, {
        preset: preset.id,
        seed: 5511,
        citySizePercent: preset.defaultSizePercent,
        densityPercent: preset.defaultDensityPercent,
        waterfront: preset.defaultWaterfront,
        hasWalls: preset.defaultHasWalls
      });
      const cityCheckDoc = {
        ...emptyCity,
        terrain: res.terrain,
        theme: res.theme,
        manifest: { ...emptyCity.manifest, objects: res.objects }
      };
      const buildings = res.objects.filter((o) => o.type === 'building');
      expect(buildings.length).toBeGreaterThanOrEqual(12);
      for (const b of buildings) {
        expect(sampleLandMaskAtDoc(cityCheckDoc, b.x, b.y)).toBe(true);
      }
    }
  });

  it('insetPolygon e adaptPlotPolygonToSurroundings gestiscono trapezi, angoli acuti, strade, edifici e acqua', () => {
    const trap = [200, 200, 420, 210, 460, 380, 170, 360];
    const court = insetPolygon(trap, 28);
    expect(court).not.toBeNull();
    expect(court!.length).toBeGreaterThanOrEqual(8);

    // Striscia troppo stretta per avere corte interna -> null sicuro
    const thinStrip = [100, 100, 260, 100, 260, 134, 100, 134];
    expect(insetPolygon(thinStrip, 26)).toBeNull();

    // Adattamento perimetro attorno a strada esistente ed edificio
    const doc = createEmptyDocument({ kind: 'city' });
    doc.manifest.objects.push(
      createPathObject({
        kind: 'road',
        points: [100, 240, 700, 240],
        strokeWidthDoc: 12,
        color: '#EAE0C8'
      }),
      createBuildingObject({
        shape: 'rect',
        x: 420,
        y: 340,
        width: 80,
        height: 60,
        roofColor: '#9E4638'
      })
    );

    const rawPlot = [250, 232, 430, 232, 430, 400, 250, 400];
    const adapted = adaptPlotPolygonToSurroundings(doc, rawPlot, {
      respectWater: true,
      respectRoads: true,
      respectBuildings: true
    });
    expect(adapted).not.toBeNull();
    expect(adapted!.length).toBeGreaterThanOrEqual(6);
    const minY = Math.min(...adapted!.filter((_, i) => i % 2 === 1));
    expect(minY).toBeGreaterThanOrEqual(247);
  });

  it('buildPolygonBlockObjects genera lotti Manor Lords (ricchezza 1-4), isolati Parigi, campi, opifici e piazze', () => {
    const doc = createEmptyDocument({ kind: 'city' });
    const blockPoly = [300, 300, 560, 310, 540, 520, 280, 500];

    for (const tier of [1, 2, 3, 4] as const) {
      const burgageObjs = buildPolygonBlockObjects(doc, blockPoly, {
        blockType: 'burgage',
        wealthTier: tier,
        material: 'stone',
        wingDepthDoc: 28,
        preset: 'residential',
        density: 0.75,
        buildingScale: 1,
        irregularity: 0.25,
        renderStyle: 'auto',
        seed: 100 + tier
      });
      expect(burgageObjs.length).toBeGreaterThanOrEqual(2);
      const lotObj = burgageObjs.find(
        (o) => o.type === 'building' && o.blockStyle === 'burgage-lot'
      );
      expect(lotObj).toBeDefined();
      if (lotObj && lotObj.type === 'building') {
        expect(lotObj.wealthTier).toBe(tier);
      }
    }

    const haussmann = buildPolygonBlockObjects(doc, blockPoly, {
      blockType: 'haussmann',
      wealthTier: 4,
      material: 'stone',
      wingDepthDoc: 28,
      preset: 'noble-manors',
      density: 0.8,
      buildingScale: 1,
      irregularity: 0,
      renderStyle: 'roof-25d',
      seed: 55
    });
    expect(haussmann.length).toBeGreaterThanOrEqual(1);
    expect(haussmann[0].type).toBe('building');
    if (haussmann[0].type === 'building') {
      expect(haussmann[0].shape).toBe('polygon');
      expect(haussmann[0].blockStyle).toBe('haussmann');
      expect(haussmann[0].courtyardPolygon?.length).toBeGreaterThanOrEqual(6);
    }

    for (const blockType of ['perimeter-row', 'field', 'sawmill', 'workshop', 'bank', 'plaza-area'] as const) {
      const objs = buildPolygonBlockObjects(doc, blockPoly, {
        blockType,
        wealthTier: 2,
        material: blockType === 'bank' ? 'marble' : 'wood',
        wingDepthDoc: 26,
        preset: 'market-quarter',
        density: 0.75,
        buildingScale: 1,
        irregularity: 0.2,
        renderStyle: 'auto',
        seed: 77
      });
      expect(objs.length).toBeGreaterThanOrEqual(1);
    }
  });

  it('routeManorLordsRoad aderisce agli isolati, devia attorno agli edifici e rileva ponti sui canali/fiumi', () => {
    const doc = createEmptyDocument({ kind: 'city' });
    const blockObjs = buildPolygonBlockObjects(
      doc,
      [300, 300, 500, 300, 500, 440, 300, 440],
      {
        blockType: 'haussmann',
        wealthTier: 3,
        material: 'stone',
        wingDepthDoc: 26,
        preset: 'residential',
        density: 0.8,
        buildingScale: 1,
        irregularity: 0,
        renderStyle: 'auto',
        seed: 12
      }
    );
    const canal = createPathObject({
      kind: 'canal',
      points: [650, 160, 650, 600],
      strokeWidthDoc: 18,
      color: '#5F939C'
    });
    doc.manifest.objects.push(...blockObjs, canal);

    const hugged = routeManorLordsRoad(doc, [260, 278, 540, 278], {
      strokeWidthDoc: 10,
      kind: 'road',
      hugEnabled: true
    });
    expect(hugged.huggedEdgeCount).toBeGreaterThan(0);

    const deflected = routeManorLordsRoad(doc, [220, 370, 580, 370], {
      strokeWidthDoc: 10,
      kind: 'road',
      hugEnabled: true
    });
    expect(deflected.points.length).toBeGreaterThan(4);
    for (let i = 0; i < deflected.points.length / 2; i += 1) {
      const px = deflected.points[i * 2];
      const py = deflected.points[i * 2 + 1];
      const insideBlock = px > 304 && px < 496 && py > 304 && py < 436;
      expect(insideBlock).toBe(false);
    }

    const bridged = routeManorLordsRoad(doc, [560, 370, 740, 370], {
      strokeWidthDoc: 12,
      kind: 'avenue',
      hugEnabled: true
    });
    expect(bridged.bridgeSpans.length).toBeGreaterThanOrEqual(1);
  });

  it('persistenza ZIP, validazione manifest e cloneMapObject preservano isolati poligonali, ricchezza e materiali', async () => {
    const doc = createEmptyDocument({ kind: 'city' });
    const objs = buildPolygonBlockObjects(
      doc,
      [250, 250, 480, 260, 470, 440, 240, 430],
      {
        blockType: 'haussmann',
        wealthTier: 4,
        material: 'stone',
        wingDepthDoc: 28,
        preset: 'noble-manors',
        density: 0.8,
        buildingScale: 1,
        irregularity: 0,
        renderStyle: 'auto',
        seed: 91
      }
    );
    const plazaObjs = buildPolygonBlockObjects(
      doc,
      [520, 260, 660, 260, 660, 400, 520, 400],
      {
        blockType: 'plaza-area',
        wealthTier: 3,
        material: 'marble',
        wingDepthDoc: 26,
        preset: 'residential',
        density: 0.8,
        buildingScale: 1,
        irregularity: 0,
        renderStyle: 'auto',
        seed: 92
      }
    );
    const church = createBuildingObject({
      shape: 'cathedral',
      x: 740,
      y: 340,
      width: 68,
      height: 44,
      roofColor: '#DED6C3',
      material: 'marble'
    });
    doc.manifest.objects.push(...objs, ...plazaObjs, church);

    const cloned = cloneMapObject(objs[0]);
    expect(areMapObjectsEqual(objs[0], cloned)).toBe(true);
    if (cloned.type === 'building' && cloned.polygon) {
      cloned.polygon[0] += 10;
      expect(areMapObjectsEqual(objs[0], cloned)).toBe(false);
    }

    expect(() => validateDocumentManifest(doc.manifest)).not.toThrow();
    const archiveBytes = await exportProjectArchive(doc);
    const imported = await importProjectArchive(archiveBytes);
    expect(imported.document.manifest.objects).toHaveLength(3);
    const impBlock = imported.document.manifest.objects[0];
    expect(impBlock.type).toBe('building');
    if (impBlock.type === 'building') {
      expect(impBlock.shape).toBe('polygon');
      expect(impBlock.blockStyle).toBe('haussmann');
      expect(impBlock.wealthTier).toBe(4);
      expect(impBlock.courtyardPolygon?.length).toBeGreaterThanOrEqual(6);
    }
    const impChurch = imported.document.manifest.objects[2];
    if (impChurch.type === 'building') {
      expect(impChurch.material).toBe('marble');
    }
  });

  it('popola l’interno dei grandi isolati Case (Lotti) e aggiunge padiglioni nei grandi isolati Parigi', () => {
    const doc = createEmptyDocument({ kind: 'city' });

    // Grande lotto burgage 460x380 -> deve generare edifici anche al centro (non solo lungo i bordi)
    const largeBurgage = buildPolygonBlockObjects(
      doc,
      [200, 200, 660, 200, 660, 580, 200, 580],
      {
        blockType: 'burgage',
        wealthTier: 2,
        material: 'stone',
        wingDepthDoc: 36,
        preset: 'residential',
        density: 0.75,
        buildingScale: 1,
        irregularity: 0.25,
        renderStyle: 'auto',
        seed: 512
      }
    );
    const innerHouses = largeBurgage.filter(
      (o) =>
        o.type === 'building' &&
        o.blockStyle !== 'burgage-lot' &&
        o.x > 290 &&
        o.x < 570 &&
        o.y > 290 &&
        o.y < 490
    );
    expect(innerHouses.length).toBeGreaterThanOrEqual(4);

    // Grande isolato Parigi 520x420 -> genera blocco principale + padiglioni/sotto-isolato interno
    const largeHaussmann = buildPolygonBlockObjects(
      doc,
      [200, 200, 720, 200, 720, 620, 200, 620],
      {
        blockType: 'haussmann',
        wealthTier: 4,
        material: 'stone',
        wingDepthDoc: 38,
        preset: 'noble-manors',
        density: 0.8,
        buildingScale: 1,
        irregularity: 0.1,
        renderStyle: 'auto',
        seed: 777
      }
    );
    expect(largeHaussmann.length).toBeGreaterThanOrEqual(2);

    // Isolato Parigi medio 220x170 -> resta singolo blocco pulito
    const mediumHaussmann = buildPolygonBlockObjects(
      doc,
      [200, 200, 420, 200, 420, 370, 200, 370],
      {
        blockType: 'haussmann',
        wealthTier: 4,
        material: 'stone',
        wingDepthDoc: 36,
        preset: 'noble-manors',
        density: 0.8,
        buildingScale: 1,
        irregularity: 0.1,
        renderStyle: 'auto',
        seed: 778
      }
    );
    expect(mediumHaussmann).toHaveLength(1);
  });
});

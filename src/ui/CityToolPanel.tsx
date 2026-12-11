import { useId } from 'react';
import { getCityThemePalette } from '../city/geometry';
import { PolygonBlockType } from '../city/polygonBlockBuilder';
import { DISTRICT_PRESETS, DistrictPresetId } from '../city/smartDistrictBrush';
import { StreetGridStyle } from '../city/streetGridTool';
import { WallDrawMode } from '../city/wallGeometry';
import {
  BuildingMaterial,
  BuildingRenderStyle,
  BuildingWealthTier,
  PlazaCenterpiece,
  PlazaShape,
  WallStyle,
  WallTowerShape
} from '../model/document';
import { getPlazaShapeLabel } from '../objects/objectCommands';
import { SyncedRangeField, normalizeColorHex } from '../objects/uiControls';
import {
  EditorStore,
  SingleBuildingPresetKind,
  StreetDrawMode,
  UrbanStreetKind,
  useEditorStore
} from '../state/editorStore';
import { CityEnvIcon } from './icons';

export interface CityToolPanelProps {
  store: EditorStore;
}

const POLYGON_BLOCK_OPTIONS: ReadonlyArray<{
  id: PolygonBlockType;
  label: string;
  desc: string;
}> = [
  { id: 'burgage', label: 'Case (Lotti)', desc: 'Lotti residenziali stile Manor Lords con orti sul retro, orientati alle strade vicine.' },
  { id: 'haussmann', label: 'Isolato Parigi', desc: 'Grande blocco continuo perimetrale con corte interna e tetti a colmo.' },
  { id: 'perimeter-row', label: 'Cortina a schiera', desc: 'Edifici contigui lungo tutto il perimetro attorno a corte aperta.' },
  { id: 'field', label: 'Campi coltivati', desc: 'Appezzamento agricolo con solchi paralleli, staccionata e fienile.' },
  { id: 'sawmill', label: 'Segheria', desc: 'Piazzale con cataste di legname e capannone adattato al perimetro.' },
  { id: 'workshop', label: 'Fabbrica / Forgia', desc: 'Opificio artigianale o forgia con cortile di lavorazione.' },
  { id: 'bank', label: 'Banca / Palazzo', desc: 'Complesso monumentale poligonale su misura con lanterna centrale.' },
  { id: 'plaza-area', label: 'Piazza su misura', desc: 'Piazza lastricata poligonale fusa con le strade e gli isolati circostanti.' }
];

const WEALTH_TIER_OPTIONS: ReadonlyArray<{
  tier: BuildingWealthTier;
  short: string;
  desc: string;
}> = [
  { tier: 1, short: 'I · Umile', desc: 'Catapecchie rustiche e capanne in legno/paglia.' },
  { tier: 2, short: 'II · Popolare', desc: 'Case artigiane solide in cotto e travi.' },
  { tier: 3, short: 'III · Borghese', desc: 'Palazzetti con cornici in pietra e cortili curati.' },
  { tier: 4, short: 'IV · Nobile', desc: 'Dimore signorili e grandi palazzi parigini.' }
];

const MATERIAL_OPTIONS: ReadonlyArray<{ id: BuildingMaterial; label: string }> = [
  { id: 'wood', label: 'Legno' },
  { id: 'stone', label: 'Pietra' },
  { id: 'marble', label: 'Marmo' }
];

const SINGLE_BUILDING_OPTIONS: ReadonlyArray<{
  id: SingleBuildingPresetKind;
  label: string;
}> = [
  { id: 'rect', label: 'Casa' },
  { id: 'l-shape', label: 'Palazzo a L' },
  { id: 'courtyard', label: 'Corte interna' },
  { id: 'cathedral', label: 'Chiesa / Cattedrale' },
  { id: 'tower', label: 'Torre' },
  { id: 'market', label: 'Mercato' },
  { id: 'bank', label: 'Banca' },
  { id: 'sawmill', label: 'Segheria' }
];

const RENDER_STYLE_OPTIONS: ReadonlyArray<{
  id: 'auto' | BuildingRenderStyle;
  label: string;
}> = [
  { id: 'auto', label: 'Stile carta' },
  { id: 'roof-25d', label: 'Tetti 2.5D' },
  { id: 'ink-plan', label: 'Planimetria' }
];

const STREET_KIND_OPTIONS: ReadonlyArray<{
  id: UrbanStreetKind;
  label: string;
  desc: string;
}> = [
  { id: 'avenue', label: 'Viale', desc: 'Corso principale ampio con bordo marcato e ponti automatici.' },
  { id: 'road', label: 'Strada', desc: 'Via urbana che aderisce agli edifici e genera ponti sull’acqua.' },
  { id: 'alley', label: 'Vicolo', desc: 'Passaggio stretto tra isolati interni.' },
  { id: 'canal', label: 'Canale', desc: 'Via d’acqua con banchine in pietra aperta verso i fiumi.' },
  { id: 'river', label: 'Fiume', desc: 'Corso d’acqua naturale affusolato cui strade e canali si raccordano.' }
];

const STREET_DRAW_MODE_OPTIONS: ReadonlyArray<{ id: StreetDrawMode; label: string }> = [
  { id: 'smart', label: 'Tratti intelligenti' },
  { id: 'freehand', label: 'Mano libera' }
];

const GRID_STYLE_OPTIONS: ReadonlyArray<{
  id: StreetGridStyle;
  label: string;
  desc: string;
}> = [
  { id: 'orthogonal', label: 'Ortogonale', desc: 'Cardo e decumano ad angolo retto.' },
  { id: 'organic', label: 'Organica', desc: 'Poche arterie principali e fitta rete di vie connesse.' },
  { id: 'radial', label: 'Radiale', desc: 'Anelli concentrici e raggi dal centro.' }
];

const WALL_DRAW_MODE_OPTIONS: ReadonlyArray<{
  id: WallDrawMode;
  label: string;
  hint: string;
}> = [
  {
    id: 'polyline',
    label: 'Cortine',
    hint: 'Fai clic per posare cortine dritte (o trascina per un tratto). Shift: 15° · Clic sul primo nodo per chiudere · Invio o doppio clic termina · Backspace annulla.'
  },
  {
    id: 'arc',
    label: 'Arco',
    hint: 'Fai clic su inizio (A), fine (B) e poi sul raggio (C) per tracciare un arco circolare.'
  },
  {
    id: 'freehand',
    label: 'Mano libera',
    hint: 'Trascina un tracciato continuo: le mura vengono rettificate in cortine nette e torrioni angolari.'
  }
];

const WALL_STYLE_OPTIONS: ReadonlyArray<{
  id: WallStyle;
  label: string;
  desc: string;
}> = [
  { id: 'stone', label: 'Pietra', desc: 'Cortina merlata in conci con cammino di ronda e spalto esterno.' },
  { id: 'palisade', label: 'Palizzata', desc: 'Steccato ligneo di tronchi con passerella interna.' },
  { id: 'bastion', label: 'Bastioni', desc: 'Fortificazione stellare con spalti angolari a punta.' },
  { id: 'low-wall', label: 'Muretto', desc: 'Cinta bassa in pietra a secco senza torri o porte.' }
];

const WALL_TOWER_SHAPE_OPTIONS: ReadonlyArray<{ id: WallTowerShape; label: string }> = [
  { id: 'round', label: 'Tondi' },
  { id: 'square', label: 'Quadrati' }
];

const PLAZA_SHAPE_OPTIONS: ReadonlyArray<{ id: PlazaShape; label: string }> = [
  { id: 'rect', label: 'Rettangolare' },
  { id: 'circle', label: 'Circolare' },
  { id: 'octagon', label: 'Ottagonale' }
];

const PLAZA_CENTERPIECE_OPTIONS: ReadonlyArray<{
  id: PlazaCenterpiece;
  label: string;
}> = [
  { id: 'none', label: 'Libera' },
  { id: 'fountain', label: 'Fontana' },
  { id: 'obelisk', label: 'Obelisco' },
  { id: 'market-stalls', label: 'Bancarelle' },
  { id: 'tree', label: 'Albero monumentale' }
];

export function CityToolPanel({ store }: CityToolPanelProps) {
  const snap = useEditorStore(store);
  const roofColorInputId = useId();
  const { activeTool, doc } = snap;
  const palette = getCityThemePalette(doc.theme);

  if (activeTool === 'district') {
    const activePreset =
      DISTRICT_PRESETS.find((p) => p.id === snap.districtPreset) ?? DISTRICT_PRESETS[0];
    const activeBlock =
      POLYGON_BLOCK_OPTIONS.find((b) => b.id === snap.districtBlockType) ?? POLYGON_BLOCK_OPTIONS[0];
    const activeWealth =
      WEALTH_TIER_OPTIONS.find((w) => w.tier === snap.districtWealthTier) ?? WEALTH_TIER_OPTIONS[1];
    const blockNeedsWealth =
      snap.districtBlockType === 'burgage' ||
      snap.districtBlockType === 'haussmann' ||
      snap.districtBlockType === 'perimeter-row';
    const blockMaterialChoices =
      snap.districtBlockType === 'sawmill' || snap.districtBlockType === 'workshop'
        ? MATERIAL_OPTIONS.filter((m) => m.id === 'wood' || m.id === 'stone')
        : snap.districtBlockType === 'bank'
          ? MATERIAL_OPTIONS.filter((m) => m.id === 'stone' || m.id === 'marble')
          : [];

    return (
      <div className="panel-group">
        <h3 className="panel-subheading">Quartiere e Lotti</h3>

        <div className="form-field">
          <span className="field-label">Modalità</span>
          <div
            className="segmented-group"
            style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}
            role="group"
            aria-label="Modalità quartiere e lotti"
          >
            <button
              type="button"
              className="segmented-btn"
              aria-pressed={snap.districtMode === 'block'}
              onClick={() => store.setDistrictMode('block')}
              style={{ fontSize: '13px', padding: '0 4px' }}
            >
              Lotto / Area
            </button>
            <button
              type="button"
              className="segmented-btn"
              aria-pressed={snap.districtMode === 'paint'}
              onClick={() => store.setDistrictMode('paint')}
              style={{ fontSize: '13px', padding: '0 4px' }}
            >
              Pennello
            </button>
            <button
              type="button"
              className="segmented-btn"
              aria-pressed={snap.districtMode === 'erase'}
              onClick={() => store.setDistrictMode('erase')}
              style={{ fontSize: '13px', padding: '0 4px' }}
            >
              Cancella
            </button>
          </div>
        </div>

        <p className="panel-hint">
          {snap.districtMode === 'erase'
            ? 'Trascina sopra gli edifici esistenti per demolirli senza toccare strade, piazze e mura.'
            : snap.districtMode === 'block'
              ? `${activeBlock.desc} Fai clic per posare i vertici del confine; clic sul primo nodo, Invio o doppio clic per chiudere.`
              : activePreset.description}
        </p>

        {snap.districtMode === 'block' ? (
          <>
            <div className="form-field">
              <span className="field-label">Tipo di area / isolato</span>
              <div className="city-shape-grid" role="group" aria-label="Tipo di isolato poligonale">
                {POLYGON_BLOCK_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    className="segmented-btn"
                    aria-pressed={snap.districtBlockType === opt.id}
                    onClick={() => store.setDistrictBlockType(opt.id)}
                    style={{ fontSize: '13px', lineHeight: '18px' }}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {blockNeedsWealth ? (
              <div className="form-field">
                <div className="slider-header">
                  <span className="field-label">Livello di ricchezza</span>
                  <span style={{ fontSize: '12px', color: 'var(--ui-muted)' }}>
                    {activeWealth.short}
                  </span>
                </div>
                <div className="city-shape-grid" role="group" aria-label="Livello di ricchezza isolato">
                  {WEALTH_TIER_OPTIONS.map((opt) => (
                    <button
                      key={opt.tier}
                      type="button"
                      className="segmented-btn"
                      aria-pressed={snap.districtWealthTier === opt.tier}
                      onClick={() => store.setDistrictWealthTier(opt.tier)}
                      style={{ fontSize: '13px', lineHeight: '18px' }}
                    >
                      {opt.short}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {blockMaterialChoices.length > 0 ? (
              <div className="form-field">
                <span className="field-label">Materiale costruzione</span>
                <div
                  className="segmented-group"
                  style={{ gridTemplateColumns: `repeat(${blockMaterialChoices.length}, minmax(0, 1fr))` }}
                  role="group"
                  aria-label="Materiale isolato"
                >
                  {blockMaterialChoices.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className="segmented-btn"
                      aria-pressed={snap.districtMaterial === opt.id}
                      onClick={() => store.setDistrictMaterial(opt.id)}
                      style={{ fontSize: '13px', lineHeight: '18px' }}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {snap.districtBlockType === 'haussmann' || snap.districtBlockType === 'perimeter-row' ? (
              <SyncedRangeField
                label="Profondità ala"
                value={snap.districtWingDepthDoc}
                min={18}
                max={72}
                step={2}
                unit="u"
                onChange={(v) => store.setDistrictWingDepthDoc(v)}
              />
            ) : null}

            <label className="pencil-check-row">
              <input
                type="checkbox"
                checked={snap.districtAdaptPerimeter}
                onChange={(e) => store.setDistrictAdaptPerimeter(e.target.checked)}
              />
              <span>Adatta automaticamente a strade, edifici e rive</span>
            </label>

            <div className="form-field">
              <span className="field-label">Resa grafica</span>
              <div
                className="segmented-group"
                style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}
                role="group"
                aria-label="Resa grafica isolato"
              >
                {RENDER_STYLE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    className="segmented-btn"
                    aria-pressed={snap.districtRenderStyle === opt.id}
                    onClick={() => store.setDistrictRenderStyle(opt.id)}
                    style={{ fontSize: '13px', lineHeight: '18px', padding: '0 4px' }}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </>
        ) : null}

        {snap.districtMode === 'paint' ? (
          <div className="form-field">
            <span className="field-label">Tipologia di quartiere</span>
            <div className="city-preset-list" role="group" aria-label="Tipologia di quartiere">
              {DISTRICT_PRESETS.map((preset) => {
                const selected = snap.districtPreset === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    className="segmented-btn city-preset-btn"
                    aria-pressed={selected}
                    onClick={() => store.setDistrictPreset(preset.id as DistrictPresetId)}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}

        {snap.districtMode !== 'block' ? (
          <SyncedRangeField
            label="Diametro pennello"
            value={snap.districtDiameterDoc}
            min={28}
            max={320}
            step={4}
            unit="u"
            onChange={(v) => store.setDistrictDiameterDoc(v)}
          />
        ) : null}

        {snap.districtMode === 'paint' ? (
          <>
            <SyncedRangeField
              label="Densità edificazione"
              value={Math.round(snap.districtDensity * 100)}
              min={20}
              max={100}
              step={5}
              unit="%"
              onChange={(v) => store.setDistrictDensityPercent(v)}
            />

            <SyncedRangeField
              label="Scala edifici"
              value={Math.round(snap.districtBuildingScale * 100)}
              min={60}
              max={160}
              step={5}
              unit="%"
              onChange={(v) => store.setDistrictBuildingScale(v / 100)}
            />

            <SyncedRangeField
              label="Irregolarità organica"
              value={Math.round(snap.districtIrregularity * 100)}
              min={0}
              max={100}
              step={5}
              unit="%"
              onChange={(v) => store.setDistrictIrregularityPercent(v)}
            />

            <div className="form-field">
              <span className="field-label">Resa grafica</span>
              <div
                className="segmented-group"
                style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}
                role="group"
                aria-label="Resa grafica quartiere"
              >
                {RENDER_STYLE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    className="segmented-btn"
                    aria-pressed={snap.districtRenderStyle === opt.id}
                    onClick={() => store.setDistrictRenderStyle(opt.id)}
                    style={{ fontSize: '13px', lineHeight: '18px', padding: '0 4px' }}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </>
        ) : null}

        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => store.openDialog('generateCity')}
          style={{ width: '100%', justifyContent: 'center' }}
        >
          <CityEnvIcon size={18} />
          <span>Genera città…</span>
        </button>
      </div>
    );
  }

  if (activeTool === 'building') {
    const normalizedRoof = normalizeColorHex(
      snap.buildingRoofColor,
      palette.roofPalette[0] ?? '#9E4638'
    );
    const isResidential =
      snap.buildingPresetKind === 'rect' ||
      snap.buildingPresetKind === 'l-shape' ||
      snap.buildingPresetKind === 'courtyard';
    const activeSingleOpt =
      SINGLE_BUILDING_OPTIONS.find((o) => o.id === snap.buildingPresetKind) ??
      SINGLE_BUILDING_OPTIONS[0];
    const materialChoices =
      snap.buildingPresetKind === 'bank'
        ? MATERIAL_OPTIONS.filter((m) => m.id === 'stone' || m.id === 'marble')
        : snap.buildingPresetKind === 'sawmill'
          ? MATERIAL_OPTIONS.filter((m) => m.id === 'wood' || m.id === 'stone')
          : MATERIAL_OPTIONS;

    return (
      <div className="panel-group">
        <h3 className="panel-subheading">Edificio singolo</h3>
        <p className="panel-hint">
          {activeSingleOpt.label}. Fai clic sulla carta per posizionare l’edificio.
        </p>

        <div className="form-field">
          <span className="field-label">Tipo edificio</span>
          <div className="city-shape-grid" role="group" aria-label="Tipo edificio singolo">
            {SINGLE_BUILDING_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className="segmented-btn"
                aria-pressed={snap.buildingPresetKind === opt.id}
                onClick={() => store.setBuildingPresetKind(opt.id)}
                style={{ fontSize: '13px', lineHeight: '18px' }}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {isResidential ? (
          <div className="form-field">
            <span className="field-label">Livello di ricchezza</span>
            <div className="city-shape-grid" role="group" aria-label="Livello di ricchezza casa">
              {WEALTH_TIER_OPTIONS.map((opt) => (
                <button
                  key={opt.tier}
                  type="button"
                  className="segmented-btn"
                  aria-pressed={snap.buildingWealthTier === opt.tier}
                  onClick={() => store.setBuildingWealthTier(opt.tier)}
                  style={{ fontSize: '13px', lineHeight: '18px' }}
                >
                  {opt.short}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="form-field">
            <span className="field-label">Materiale</span>
            <div
              className="segmented-group"
              style={{ gridTemplateColumns: `repeat(${materialChoices.length}, minmax(0, 1fr))` }}
              role="group"
              aria-label="Materiale edificio"
            >
              {materialChoices.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className="segmented-btn"
                  aria-pressed={snap.buildingMaterial === opt.id}
                  onClick={() => store.setBuildingMaterial(opt.id)}
                  style={{ fontSize: '13px', lineHeight: '18px' }}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        )}

        <SyncedRangeField
          label="Larghezza"
          value={snap.buildingWidthDoc}
          min={12}
          max={160}
          step={2}
          unit="u"
          onChange={(v) => store.setBuildingWidthDoc(v)}
        />

        <SyncedRangeField
          label="Profondità"
          value={snap.buildingHeightDoc}
          min={12}
          max={160}
          step={2}
          unit="u"
          onChange={(v) => store.setBuildingHeightDoc(v)}
        />

        <SyncedRangeField
          label="Rotazione"
          value={snap.buildingRotationDeg}
          min={0}
          max={355}
          step={5}
          unit="°"
          onChange={(v) => store.setBuildingRotationDeg(v)}
        />

        <label className="pencil-check-row">
          <input
            type="checkbox"
            checked={snap.buildingAutoAlign}
            onChange={(e) => store.setBuildingAutoAlign(e.target.checked)}
          />
          <span>Allinea automaticamente alle strade vicine</span>
        </label>

        <div className="form-field">
          <div className="slider-header">
            <label htmlFor={roofColorInputId} className="field-label">
              Colore tetto / inchiostro
            </label>
            <input
              id={roofColorInputId}
              type="color"
              value={normalizedRoof}
              onChange={(e) => store.setBuildingRoofColor(normalizeColorHex(e.target.value))}
              aria-label="Colore personalizzato edificio"
              style={{
                width: '36px',
                height: '32px',
                padding: '2px',
                backgroundColor: 'var(--ui-raised)',
                border: '1px solid var(--ui-line)',
                borderRadius: 'var(--ui-radius-control)',
                cursor: 'pointer'
              }}
            />
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
            {palette.roofPalette.map((hex) => {
              const selected = normalizedRoof === normalizeColorHex(hex);
              return (
                <button
                  key={hex}
                  type="button"
                  aria-label={`Colore ${hex}`}
                  aria-pressed={selected}
                  onClick={() => store.setBuildingRoofColor(hex)}
                  style={{
                    width: '32px',
                    height: '32px',
                    minWidth: '32px',
                    minHeight: '32px',
                    padding: 0,
                    backgroundColor: hex,
                    border: selected ? '2px solid var(--ui-accent)' : '1px solid var(--ui-line)',
                    borderRadius: 'var(--ui-radius-control)',
                    cursor: 'pointer'
                  }}
                />
              );
            })}
          </div>
        </div>

        <div className="form-field">
          <span className="field-label">Resa grafica</span>
          <div
            className="segmented-group"
            style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}
            role="group"
            aria-label="Resa grafica edificio"
          >
            {RENDER_STYLE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className="segmented-btn"
                aria-pressed={snap.buildingRenderStyle === opt.id}
                onClick={() => store.setBuildingRenderStyle(opt.id)}
                style={{ fontSize: '13px', lineHeight: '18px', padding: '0 4px' }}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (activeTool === 'street') {
    const activeSpec =
      STREET_KIND_OPTIONS.find((s) => s.id === snap.streetPathKind) ?? STREET_KIND_OPTIONS[1];
    const isRoadKind =
      snap.streetPathKind === 'avenue' ||
      snap.streetPathKind === 'road' ||
      snap.streetPathKind === 'alley';

    return (
      <div className="panel-group">
        <h3 className="panel-subheading">Strade e Acque</h3>

        <div className="form-field">
          <span className="field-label">Tipo di arteria</span>
          <div className="city-shape-grid" role="group" aria-label="Tipo di arteria urbana">
            {STREET_KIND_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className="segmented-btn"
                aria-pressed={snap.streetPathKind === opt.id}
                onClick={() => store.setStreetPathKind(opt.id)}
                style={{ fontSize: '13px', lineHeight: '18px' }}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="form-field">
          <span className="field-label">Tracciamento</span>
          <div className="segmented-group" role="group" aria-label="Modalità tracciamento strada">
            {STREET_DRAW_MODE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className="segmented-btn"
                aria-pressed={snap.streetDrawMode === opt.id}
                onClick={() => store.setStreetDrawMode(opt.id)}
                style={{ fontSize: '13px', padding: '0 6px' }}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <p className="panel-hint">
          {activeSpec.desc}{' '}
          {snap.streetDrawMode === 'smart'
            ? 'Fai clic per posare i nodi (o trascina per un tratto); Invio o doppio clic termina.'
            : 'Trascina un tracciato continuo.'}
        </p>

        <SyncedRangeField
          label="Larghezza carreggiata"
          value={snap.streetStrokeWidthDoc}
          min={3}
          max={44}
          step={0.5}
          unit="u"
          onChange={(v) => store.setStreetStrokeWidthDoc(v)}
        />

        <label className="pencil-check-row">
          <input
            type="checkbox"
            checked={snap.streetSnapEnabled}
            onChange={(e) => store.setStreetSnapEnabled(e.target.checked)}
          />
          <span>Aggancia automaticamente agli incroci e fiumi</span>
        </label>

        {isRoadKind ? (
          <label className="pencil-check-row">
            <input
              type="checkbox"
              checked={snap.streetHugEnabled}
              onChange={(e) => store.setStreetHugEnabled(e.target.checked)}
            />
            <span>Aderisci ai bordi di edifici, lotti e rive</span>
          </label>
        ) : null}

        <button
          type="button"
          className="btn btn-secondary btn-compact"
          onClick={() => store.setTool('streetGrid')}
          style={{ justifyContent: 'center' }}
        >
          Passa a Griglia stradale →
        </button>
      </div>
    );
  }

  if (activeTool === 'streetGrid') {
    const activeStyle =
      GRID_STYLE_OPTIONS.find((g) => g.id === snap.streetGridStyle) ?? GRID_STYLE_OPTIONS[0];

    return (
      <div className="panel-group">
        <h3 className="panel-subheading">Griglia stradale</h3>
        <p className="panel-hint">
          {activeStyle.desc} Trascina un rettangolo sulla carta per creare gli isolati.
        </p>

        <div className="form-field">
          <span className="field-label">Impianto viario</span>
          <div
            className="segmented-group"
            style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}
            role="group"
            aria-label="Impianto della griglia stradale"
          >
            {GRID_STYLE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className="segmented-btn"
                aria-pressed={snap.streetGridStyle === opt.id}
                onClick={() => store.setStreetGridStyle(opt.id)}
                style={{ fontSize: '13px', lineHeight: '18px', padding: '0 4px' }}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <SyncedRangeField
          label="Passo isolati"
          value={snap.streetGridSpacingDoc}
          min={48}
          max={220}
          step={4}
          unit="u"
          onChange={(v) => store.setStreetGridSpacingDoc(v)}
        />

        <SyncedRangeField
          label="Orientamento"
          value={snap.streetGridAngleDeg}
          min={-45}
          max={45}
          step={5}
          unit="°"
          onChange={(v) => store.setStreetGridAngleDeg(v)}
        />

        <label className="pencil-check-row">
          <input
            type="checkbox"
            checked={snap.streetGridAutoFill}
            onChange={(e) => store.setStreetGridAutoFill(e.target.checked)}
          />
          <span>Riempi automaticamente gli isolati con edifici</span>
        </label>
      </div>
    );
  }

  if (activeTool === 'plaza') {
    return (
      <div className="panel-group">
        <h3 className="panel-subheading">Piazza</h3>
        <p className="panel-hint">
          {getPlazaShapeLabel(snap.plazaShape)}. Fai clic per posare la piazza; gli edifici sottostanti possono essere sgomberati in automatico.
        </p>

        <div className="form-field">
          <span className="field-label">Forma</span>
          <div
            className="segmented-group"
            style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}
            role="group"
            aria-label="Forma della piazza"
          >
            {PLAZA_SHAPE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className="segmented-btn"
                aria-pressed={snap.plazaShape === opt.id}
                onClick={() => store.setPlazaShape(opt.id)}
                style={{ fontSize: '13px', lineHeight: '18px', padding: '0 4px' }}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <SyncedRangeField
          label="Dimensione piazza"
          value={snap.plazaSizeDoc}
          min={36}
          max={220}
          step={4}
          unit="u"
          onChange={(v) => store.setPlazaSizeDoc(v)}
        />

        <div className="form-field">
          <span className="field-label">Elemento centrale</span>
          <div className="city-preset-list" role="group" aria-label="Elemento centrale della piazza">
            {PLAZA_CENTERPIECE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className="segmented-btn city-preset-btn"
                aria-pressed={snap.plazaCenterpiece === opt.id}
                onClick={() => store.setPlazaCenterpiece(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <label className="pencil-check-row">
          <input
            type="checkbox"
            checked={snap.plazaClearBuildings}
            onChange={(e) => store.setPlazaClearBuildings(e.target.checked)}
          />
          <span>Sgombera automaticamente gli edifici sottostanti</span>
        </label>
      </div>
    );
  }

  const activeWallModeMeta =
    WALL_DRAW_MODE_OPTIONS.find((m) => m.id === snap.wallDrawMode) ?? WALL_DRAW_MODE_OPTIONS[0];
  const activeWallStyleMeta =
    WALL_STYLE_OPTIONS.find((s) => s.id === snap.wallStyle) ?? WALL_STYLE_OPTIONS[0];
  const isLowWall = snap.wallStyle === 'low-wall';

  return (
    <div className="panel-group">
      <h3 className="panel-subheading">Mura cittadine</h3>
      <p className="panel-hint">{activeWallModeMeta.hint}</p>

      <div className="form-field">
        <span className="field-label">Modalità tracciamento</span>
        <div className="segmented-group" role="group" aria-label="Modalità tracciamento mura">
          {WALL_DRAW_MODE_OPTIONS.map((opt) => {
            const active = snap.wallDrawMode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                className="segmented-btn"
                aria-pressed={active}
                onClick={() => store.setWallDrawMode(opt.id)}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {snap.wallDrawMode === 'arc' ? (
        <label className="pencil-check-row">
          <input
            type="checkbox"
            checked={snap.wallArcFaceted}
            onChange={(e) => store.setWallArcFaceted(e.target.checked)}
          />
          <span>Arco sfaccettato a cortine</span>
        </label>
      ) : null}

      <div className="form-field">
        <span className="field-label">Stile fortificazione</span>
        <div className="city-shape-grid" role="group" aria-label="Stile fortificazione mura">
          {WALL_STYLE_OPTIONS.map((opt) => {
            const active = snap.wallStyle === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                className="segmented-btn"
                aria-pressed={active}
                onClick={() => {
                  const prevStyle = snap.wallStyle;
                  store.setWallStyle(opt.id);
                  if (opt.id === 'palisade') {
                    store.setWallTowerShape('square');
                  } else if (prevStyle === 'palisade' && opt.id === 'stone') {
                    store.setWallTowerShape('round');
                  }
                }}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
        <span style={{ fontSize: '13px', lineHeight: '18px', color: 'var(--ui-muted)' }}>
          {activeWallStyleMeta.desc}
        </span>
      </div>

      {!isLowWall ? (
        <div className="form-field">
          <span className="field-label">Forma torrioni</span>
          <div className="segmented-group" role="group" aria-label="Forma torrioni">
            {WALL_TOWER_SHAPE_OPTIONS.map((opt) => {
              const active = snap.wallTowerShape === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  className="segmented-btn"
                  aria-pressed={active}
                  onClick={() => store.setWallTowerShape(opt.id)}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      <SyncedRangeField
        label="Spessore cortina"
        value={snap.wallStrokeWidthDoc}
        min={4}
        max={30}
        step={1}
        unit="u"
        onChange={(v) => store.setWallStrokeWidthDoc(v)}
      />

      {!isLowWall ? (
        <>
          <SyncedRangeField
            label="Passo torrioni"
            value={snap.wallTowerSpacingDoc}
            min={45}
            max={240}
            step={5}
            unit="u"
            onChange={(v) => store.setWallTowerSpacingDoc(v)}
          />

          <label className="pencil-check-row">
            <input
              type="checkbox"
              checked={snap.wallAutoTowers}
              onChange={(e) => store.setWallAutoTowers(e.target.checked)}
            />
            <span>Torrioni difensivi automatici</span>
          </label>

          <label className="pencil-check-row">
            <input
              type="checkbox"
              checked={snap.wallAutoGates}
              onChange={(e) => store.setWallAutoGates(e.target.checked)}
            />
            <span>Porte con torri gemelle sugli incroci stradali</span>
          </label>
        </>
      ) : null}

      <label className="pencil-check-row">
        <input
          type="checkbox"
          checked={snap.wallInvertSide}
          onChange={(e) => store.setWallInvertSide(e.target.checked)}
        />
        <span>Inverti lato esterno</span>
      </label>
    </div>
  );
}

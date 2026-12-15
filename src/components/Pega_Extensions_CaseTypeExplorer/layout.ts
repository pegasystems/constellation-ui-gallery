/*
 * Fixed, grid-based layout. Every layer has a slot, so the picture is always the same shape
 * and edges run through the gutters between panels without crossing:
 *
 *                 Application
 *                  Case type
 *   [ Lifecycle: primary stages -> ... ; alternate stages ]
 *   Experience  <-  Process  ->  Communication
 *                  Decisions      Integration
 *   [ Data model (foundation) ]
 *   [ Other rules ]
 */
import type { Architecture, LayerId, Stage } from './model';

export const COL_W = 360;
export const GAP_X = 140;
export const MARGIN = 32;
export const CHIP_W = 154;
export const CHIP_H = 46;
export const CHIP_GAP = 8;
const PANEL_PAD = 16;
const PANEL_HEAD = 56;
const ROW_GAP = 84;
const STAGE_H = 50;
const STAGE_GAP = 28;

export const INNER_W = COL_W * 3 + GAP_X * 2;

export type Box = { x: number; y: number; w: number; h: number };

export type ChipNode = Box & { id: string; type: string; label: string; count: number; versions: number };

export type PanelNode = Box & { id: LayerId; title: string; summary: string; count: number; chips: ChipNode[] };

export type StageNode = Box & { id: string; stage: Stage };

export type EdgeShape = {
  id: string;
  points: [number, number][];
  label: string;
  label_at: [number, number];
  style: 'solid' | 'dashed';
};

export type Layout = {
  width: number;
  height: number;
  app: Box;
  caseType: Box;
  lane: Box & { primaryRow: number; alternateY: number; empty: boolean };
  stages: StageNode[];
  panels: PanelNode[];
  edges: EdgeShape[];
};

const center = (box: Box) => box.x + box.w / 2;
const bottom = (box: Box) => box.y + box.h;

function panelSize(chips: number, width: number) {
  const columns = Math.max(1, Math.floor((width - PANEL_PAD * 2 + CHIP_GAP) / (CHIP_W + CHIP_GAP)));
  const rows = Math.max(1, Math.ceil(chips / columns));
  return { columns, height: PANEL_HEAD + rows * (CHIP_H + CHIP_GAP) - CHIP_GAP + PANEL_PAD };
}

function placeStages(stages: Stage[], lane: Box, top: number): { nodes: StageNode[]; bottom: number } {
  const nodes: StageNode[] = [];
  const usable = lane.w - PANEL_PAD * 2;
  const perRow = Math.max(1, Math.floor((usable + STAGE_GAP) / (150 + STAGE_GAP)));
  const width = (count: number) => Math.min(200, (usable - STAGE_GAP * (count - 1)) / count);
  let y = top;
  for (let start = 0; start < stages.length; start += perRow) {
    const row = stages.slice(start, start + perRow);
    const w = width(Math.max(row.length, Math.min(stages.length, perRow)));
    const rowWidth = row.length * w + (row.length - 1) * STAGE_GAP;
    let x = lane.x + (lane.w - rowWidth) / 2;
    for (const stage of row) {
      nodes.push({ id: `stage:${stage.id}`, stage, x, y, w, h: STAGE_H });
      x += w + STAGE_GAP;
    }
    y += STAGE_H + 20;
  }
  return { nodes, bottom: stages.length ? y - 20 : top };
}

/** Orthogonal path from (x1, y1) down to (x2, y2) through a horizontal gutter at gy. */
function elbow(x1: number, y1: number, x2: number, y2: number, gy: number): [number, number][] {
  if (Math.abs(x1 - x2) < 1)
    return [
      [x1, y1],
      [x2, y2],
    ];
  return [
    [x1, y1],
    [x1, gy],
    [x2, gy],
    [x2, y2],
  ];
}

function labelAt(points: [number, number][]): [number, number] {
  let best = 0;
  let at: [number, number] = points[0];
  for (let i = 1; i < points.length; i += 1) {
    const [ax, ay] = points[i - 1];
    const [bx, by] = points[i];
    const length = Math.hypot(bx - ax, by - ay);
    if (length > best) {
      best = length;
      at = [(ax + bx) / 2, (ay + by) / 2];
    }
  }
  return at;
}

export function layout(architecture: Architecture, stages: Stage[]): Layout {
  const left = MARGIN;
  const col = (index: number) => left + index * (COL_W + GAP_X);
  const app: Box = { x: left + INNER_W / 2 - 180, y: MARGIN, w: 360, h: 64 };
  const caseType: Box = { x: left + INNER_W / 2 - 240, y: bottom(app) + 44, w: 480, h: 76 };

  // Lifecycle lane
  const laneTop = bottom(caseType) + 44;
  const laneBox: Box = { x: left, y: laneTop, w: INNER_W, h: 0 };
  const primary = stages.filter((stage) => stage.kind === 'primary');
  const alternate = stages.filter((stage) => stage.kind === 'alternate');
  const placedPrimary = placeStages(primary, laneBox, laneTop + PANEL_HEAD);
  const alternateY = placedPrimary.bottom + (alternate.length ? 36 : 0);
  const placedAlternate = placeStages(alternate, laneBox, alternateY);
  const empty = stages.length === 0;
  laneBox.h = (empty ? PANEL_HEAD + 28 : Math.max(placedPrimary.bottom, placedAlternate.bottom) - laneTop) + PANEL_PAD;

  // Layer panels
  const panels: PanelNode[] = [];
  const byId = new Map(architecture.layers.map((layer) => [layer.id, layer]));
  const makePanel = (id: LayerId, x: number, y: number, w: number): PanelNode | null => {
    const layer = byId.get(id);
    if (!layer) return null;
    const { columns, height } = panelSize(layer.types.length, w);
    // A single, partly filled row is centred like full rows.
    const used = Math.min(columns, layer.types.length);
    const chipsWidth = used * CHIP_W + (used - 1) * CHIP_GAP;
    const chipLeft = x + (w - chipsWidth) / 2;
    const chips = layer.types.map((group, index) => ({
      id: `type:${group.type.toLowerCase()}`,
      type: group.type,
      label: group.label,
      count: group.rules.length,
      versions: group.versionCount,
      x: chipLeft + (index % columns) * (CHIP_W + CHIP_GAP),
      y: y + PANEL_HEAD + Math.floor(index / columns) * (CHIP_H + CHIP_GAP),
      w: CHIP_W,
      h: CHIP_H,
    }));
    const panel = { id, title: layer.title, summary: layer.summary, count: layer.ruleCount, chips, x, y, w, h: height };
    panels.push(panel);
    return panel;
  };
  const rowSize = (ids: LayerId[], width = COL_W) =>
    Math.max(0, ...ids.filter((id) => byId.has(id)).map((id) => panelSize(byId.get(id)!.types.length, width).height));

  const rowA = bottom(laneBox) + ROW_GAP;
  const experience = makePanel('experience', col(0), rowA, COL_W);
  const process = makePanel('process', col(1), rowA, COL_W);
  const communication = makePanel('communication', col(2), rowA, COL_W);
  const rowAHeight = rowSize(['experience', 'process', 'communication']);

  const rowB = rowA + rowAHeight + (rowAHeight ? ROW_GAP : 0);
  const decisions = makePanel('decisions', col(1), rowB, COL_W);
  const integration = makePanel('integration', col(2), rowB, COL_W);
  const rowBHeight = rowSize(['decisions', 'integration']);

  const rowC = rowB + rowBHeight + (rowBHeight ? ROW_GAP : 0);
  const data = makePanel('data', left, rowC, INNER_W);
  const rowCHeight = data ? data.h : 0;

  const rowD = rowC + rowCHeight + (rowCHeight ? 48 : 0);
  const other = makePanel('other', left, rowD, INNER_W);
  const height = (other ? bottom(other) : rowD) + MARGIN;

  // Edges
  const edges: EdgeShape[] = [];
  const add = (id: string, points: [number, number][], label = '', style: EdgeShape['style'] = 'solid') =>
    edges.push({ id, points, label, style, label_at: labelAt(points) });
  add('app-case', [
    [center(app), bottom(app)],
    [center(caseType), caseType.y],
  ]);
  add(
    'case-lifecycle',
    [
      [center(caseType), bottom(caseType)],
      [center(laneBox), laneBox.y],
    ],
    'lifecycle',
  );

  const panelOf = { experience, process, communication, decisions, integration, data };
  const gutterAB = rowA + rowAHeight + ROW_GAP / 2;
  for (const link of architecture.links) {
    const to = panelOf[link.to as keyof typeof panelOf];
    if (!to) continue;
    const id = `${link.from}-${link.to}`;
    if (link.from === 'lifecycle') {
      add(
        id,
        [
          [center(to), bottom(laneBox)],
          [center(to), to.y],
        ],
        link.label,
        'dashed',
      );
      continue;
    }
    const from = panelOf[link.from as keyof typeof panelOf];
    if (!from) continue;
    if (from === process && (to === experience || to === communication)) {
      const y = from.y + Math.min(from.h, to.h) / 2;
      const x1 = to === experience ? from.x : from.x + from.w;
      const x2 = to === experience ? to.x + to.w : to.x;
      add(
        id,
        [
          [x1, y],
          [x2, y],
        ],
        link.label,
        'dashed',
      );
      // Horizontal edges carry their label above the line, clear of the arrowhead.
      edges[edges.length - 1].label_at = [(x1 + x2) / 2, y - 16];
    } else if (from === process && to === integration) {
      add(id, elbow(center(from) + 70, bottom(from), center(to), to.y, gutterAB), link.label, 'dashed');
    } else if (from === process && to === decisions) {
      add(
        id,
        [
          [center(from), bottom(from)],
          [center(to), to.y],
        ],
        link.label,
        'dashed',
      );
    } else if (to === data) {
      // Straight down into the foundation, at the source column.
      add(
        id,
        [
          [center(from), bottom(from)],
          [center(from), to.y],
        ],
        link.label,
        'dashed',
      );
    }
  }

  return {
    width: INNER_W + MARGIN * 2,
    height,
    app,
    caseType,
    lane: { ...laneBox, primaryRow: laneTop + PANEL_HEAD, alternateY, empty },
    stages: [...placedPrimary.nodes, ...placedAlternate.nodes],
    panels,
    edges,
  };
}

/** Fits text into a width in an SVG with no measuring: about 0.53em per character for Open Sans. */
export function clip(value: string, width: number, fontSize: number): string {
  const max = Math.max(3, Math.floor(width / (fontSize * 0.53)));
  return value.length > max ? value.slice(0, max - 1) + '…' : value;
}

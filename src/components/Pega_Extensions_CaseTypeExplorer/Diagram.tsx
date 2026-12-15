import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, Ref } from 'react';
import type { Box, EdgeShape, Layout } from './layout';
import { clip } from './layout';
import type { LayerId } from './model';

/* Layer accents. Text always uses the theme foreground; accents only tint fills and strokes. */
export const ACCENTS: Record<LayerId | 'lifecycle' | 'root', string> = {
  root: '#334155',
  lifecycle: '#7c3aed',
  process: '#4f46e5',
  experience: '#0e7490',
  communication: '#a21caf',
  decisions: '#b45309',
  integration: '#047857',
  data: '#1d4ed8',
  other: '#475569',
};

export type Palette = { foreground: string; background: string; muted: string; focus: string };

export type Header = { appTitle: string; appSubtitle: string; caseTitle: string; caseSubtitle: string };

type Props = {
  layout: Layout;
  header: Header;
  palette: Palette;
  height: string;
  selected: string;
  /** Node ids that match the search; empty means no search is active. */
  matches: Set<string> | null;
  onSelect: (id: string) => void;
  svgRef: Ref<SVGSVGElement>;
};

type View = { scale: number; x: number; y: number };

const MIN_SCALE = 0.2;
const MAX_SCALE = 3;
const clamp = (value: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, value));
const FONT = "'Open Sans', 'Segoe UI', system-ui, sans-serif";

function path(points: [number, number][]): string {
  if (points.length < 3) return points.map(([x, y], i) => `${i ? 'L' : 'M'} ${x} ${y}`).join(' ');
  // Rounded corners on orthogonal routes.
  const r = 10;
  let d = `M ${points[0][0]} ${points[0][1]}`;
  for (let i = 1; i < points.length - 1; i += 1) {
    const [px, py] = points[i - 1];
    const [cx, cy] = points[i];
    const [nx, ny] = points[i + 1];
    const inLen = Math.hypot(cx - px, cy - py) || 1;
    const outLen = Math.hypot(nx - cx, ny - cy) || 1;
    const a = Math.min(r, inLen / 2, outLen / 2);
    d += ` L ${cx - ((cx - px) / inLen) * a} ${cy - ((cy - py) / inLen) * a}`;
    d += ` Q ${cx} ${cy} ${cx + ((nx - cx) / outLen) * a} ${cy + ((ny - cy) / outLen) * a}`;
  }
  const [lx, ly] = points[points.length - 1];
  return `${d} L ${lx} ${ly}`;
}

function activate(event: ReactKeyboardEvent, run: () => void) {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    run();
  }
}

export default function Diagram({ layout, header, palette, height, selected, matches, onSelect, svgRef }: Props) {
  const frameRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>({ scale: 1, x: 0, y: 0 });
  const auto = height === 'auto';
  const [frameWidth, setFrameWidth] = useState(0);
  const frameHeight = auto
    ? frameWidth
      ? `${Math.ceil(layout.height * Math.min(frameWidth / layout.width, 1))}px`
      : '40rem'
    : height;
  const dragRef = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);

  const fit = useCallback(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const { width, height: boxHeight } = frame.getBoundingClientRect();
    if (!width || (!auto && !boxHeight)) {
      setView({ scale: 1, x: 0, y: 0 });
      return;
    }
    // Auto height: fit the width and let the frame grow to the diagram. Fixed height: fit both.
    const scale = auto
      ? clamp(Math.min(width / layout.width, 1))
      : clamp(Math.min(width / layout.width, boxHeight / layout.height, 1.2));
    setView({
      scale,
      x: (width - layout.width * scale) / 2,
      y: Math.max(0, (boxHeight - layout.height * scale) / 2),
    });
  }, [layout.width, layout.height, auto]);

  // Fit on first paint and when the layout changes; refit once when the frame first gets a size.
  useLayoutEffect(() => fit(), [fit]);
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame || typeof ResizeObserver === 'undefined') return undefined;
    let last = 0;
    const observer = new ResizeObserver((entries) => {
      const width = Math.round(entries[0]?.contentRect.width || 0);
      if (width && width !== last) {
        last = width;
        setFrameWidth(width);
        fit();
      }
    });
    observer.observe(frame);
    return () => observer.disconnect();
  }, [fit]);

  const zoomAt = useCallback((factor: number, cx?: number, cy?: number) => {
    const frame = frameRef.current;
    const rect = frame?.getBoundingClientRect();
    const px = cx ?? (rect ? rect.width / 2 : 0);
    const py = cy ?? (rect ? rect.height / 2 : 0);
    setView((current) => {
      const scale = clamp(current.scale * factor);
      const ratio = scale / current.scale;
      return { scale, x: px - (px - current.x) * ratio, y: py - (py - current.y) * ratio };
    });
  }, []);

  // Ctrl/Cmd + wheel zooms; a plain wheel keeps scrolling the page.
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return undefined;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const rect = frame.getBoundingClientRect();
      zoomAt(event.deltaY < 0 ? 1.12 : 1 / 1.12, event.clientX - rect.left, event.clientY - rect.top);
    };
    frame.addEventListener('wheel', onWheel, { passive: false });
    return () => frame.removeEventListener('wheel', onWheel);
  }, [zoomAt]);

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    dragRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const state = dragRef.current;
    if (!state || state.id !== event.pointerId) return;
    const dx = event.clientX - state.x;
    const dy = event.clientY - state.y;
    if (!state.moved && Math.hypot(dx, dy) < 4) return;
    if (!state.moved) {
      state.moved = true;
      event.currentTarget.setPointerCapture?.(event.pointerId);
    }
    state.x = event.clientX;
    state.y = event.clientY;
    setView((current) => ({ ...current, x: current.x + dx, y: current.y + dy }));
  };
  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.moved) event.currentTarget.releasePointerCapture?.(event.pointerId);
    dragRef.current = null;
  };
  // A drag must not count as a click on the node under the pointer.
  const select = (id: string) => () => {
    if (!dragRef.current?.moved) onSelect(id);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    const step = 48;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [step, 0],
      ArrowRight: [-step, 0],
      ArrowUp: [0, step],
      ArrowDown: [0, -step],
    };
    if (moves[event.key]) {
      event.preventDefault();
      const [dx, dy] = moves[event.key];
      setView((current) => ({ ...current, x: current.x + dx, y: current.y + dy }));
    } else if (event.key === '+' || event.key === '=') zoomAt(1.2);
    else if (event.key === '-') zoomAt(1 / 1.2);
    else if (event.key === '0') fit();
  };

  const dim = (id: string) => (matches && !matches.has(id) ? 0.28 : 1);
  const ring = (id: string, box: Box, color: string, radius: number) =>
    selected === id ? (
      <rect
        x={box.x - 4}
        y={box.y - 4}
        width={box.w + 8}
        height={box.h + 8}
        rx={radius + 4}
        fill='none'
        stroke={color}
        strokeWidth={2.5}
      />
    ) : null;

  const edge = (shape: EdgeShape) => {
    const [lx, ly] = shape.label_at;
    const width = shape.label.length * 6.2 + 16;
    return (
      <g key={shape.id} data-edge={shape.id}>
        <path
          d={path(shape.points)}
          fill='none'
          stroke={palette.muted}
          strokeWidth={1.5}
          strokeDasharray={shape.style === 'dashed' ? '6 5' : undefined}
          markerEnd='url(#cte-arrow)'
        />
        {shape.label && (
          <g>
            <rect
              x={lx - width / 2}
              y={ly - 10}
              width={width}
              height={20}
              rx={10}
              fill={palette.background}
              stroke={palette.muted}
              strokeOpacity={0.4}
            />
            <text x={lx} y={ly + 4} textAnchor='middle' fontSize={11} fill={palette.foreground} fontStyle='italic'>
              {shape.label}
            </text>
          </g>
        )}
      </g>
    );
  };

  const { app, caseType, lane } = layout;

  return (
    <div className='cte-frame' style={{ height: frameHeight }}>
      <div className='cte-zoom' role='toolbar' aria-label='Diagram zoom'>
        <button type='button' aria-label='Zoom in' title='Zoom in (+)' onClick={() => zoomAt(1.2)}>
          +
        </button>
        <button type='button' aria-label='Zoom out' title='Zoom out (−)' onClick={() => zoomAt(1 / 1.2)}>
          −
        </button>
        <button type='button' aria-label='Fit to screen' title='Fit to screen (0)' onClick={fit}>
          ⤢
        </button>
        <span aria-live='polite'>{Math.round(view.scale * 100)}%</span>
      </div>
      <div
        ref={frameRef}
        className='cte-canvas'
        role='application'
        aria-label='Case type architecture diagram. Drag or use arrow keys to move, plus and minus to zoom, 0 to fit. Tab to the nodes.'
        tabIndex={0}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={onKeyDown}
      >
        <svg
          ref={svgRef}
          xmlns='http://www.w3.org/2000/svg'
          width='100%'
          height='100%'
          fontFamily={FONT}
          role='img'
          aria-label={`Architecture of ${header.caseTitle}`}
        >
          <defs>
            <marker id='cte-arrow' viewBox='0 0 10 10' refX='9' refY='5' markerWidth='7' markerHeight='7' orient='auto'>
              <path d='M 0 0 L 10 5 L 0 10 z' fill={palette.muted} />
            </marker>
          </defs>
          <g transform={`translate(${view.x} ${view.y}) scale(${view.scale})`}>
            {layout.edges.map(edge)}

            {/* Application */}
            <g
              role='button'
              tabIndex={0}
              aria-label={`Application ${header.appTitle} ${header.appSubtitle}`}
              aria-pressed={selected === 'app'}
              onClick={select('app')}
              onKeyDown={(event) => activate(event, () => onSelect('app'))}
              style={{ cursor: 'pointer' }}
            >
              {ring('app', app, ACCENTS.root, 14)}
              <rect x={app.x} y={app.y} width={app.w} height={app.h} rx={14} fill={ACCENTS.root} />
              <text x={app.x + app.w / 2} y={app.y + 27} textAnchor='middle' fontSize={15} fontWeight={700} fill='#fff'>
                {clip(header.appTitle, app.w - 24, 15)}
              </text>
              <text x={app.x + app.w / 2} y={app.y + 47} textAnchor='middle' fontSize={12} fill='#e2e8f0'>
                {clip(header.appSubtitle, app.w - 24, 12)}
              </text>
            </g>

            {/* Case type */}
            <g
              role='button'
              tabIndex={0}
              aria-label={`Case type ${header.caseTitle}, ${header.caseSubtitle}`}
              aria-pressed={selected === 'case'}
              onClick={select('case')}
              onKeyDown={(event) => activate(event, () => onSelect('case'))}
              style={{ cursor: 'pointer' }}
            >
              {ring('case', caseType, ACCENTS.process, 16)}
              <rect
                x={caseType.x}
                y={caseType.y}
                width={caseType.w}
                height={caseType.h}
                rx={16}
                fill={palette.background}
                stroke={ACCENTS.process}
                strokeWidth={2}
              />
              <rect x={caseType.x} y={caseType.y} width={8} height={caseType.h} rx={4} fill={ACCENTS.process} />
              <text
                x={caseType.x + caseType.w / 2}
                y={caseType.y + 32}
                textAnchor='middle'
                fontSize={17}
                fontWeight={700}
                fill={palette.foreground}
              >
                {clip(header.caseTitle, caseType.w - 32, 17)}
              </text>
              <text
                x={caseType.x + caseType.w / 2}
                y={caseType.y + 54}
                textAnchor='middle'
                fontSize={12}
                fill={palette.foreground}
                opacity={0.75}
              >
                {clip(header.caseSubtitle, caseType.w - 32, 12)}
              </text>
            </g>

            {/* Lifecycle lane */}
            <g aria-label='Lifecycle'>
              <rect
                x={lane.x}
                y={lane.y}
                width={lane.w}
                height={lane.h}
                rx={14}
                fill={ACCENTS.lifecycle}
                fillOpacity={0.06}
                stroke={ACCENTS.lifecycle}
                strokeOpacity={0.45}
              />
              <text x={lane.x + 16} y={lane.y + 26} fontSize={14} fontWeight={700} fill={palette.foreground}>
                Lifecycle
              </text>
              <text x={lane.x + 16} y={lane.y + 44} fontSize={11} fill={palette.foreground} opacity={0.7}>
                {lane.empty
                  ? 'Stages come from the case. Add this widget to a case view to see them.'
                  : 'Primary stages in order · alternate stages below'}
              </text>
              {layout.stages.some((node) => node.stage.kind === 'alternate') && (
                <text x={lane.x + 16} y={lane.alternateY - 10} fontSize={11} fill={palette.foreground} opacity={0.7}>
                  Alternate stages
                </text>
              )}
              {layout.stages.map((node, index) => {
                const next = layout.stages[index + 1];
                const chained =
                  next &&
                  node.stage.kind === 'primary' &&
                  next.stage.kind === 'primary' &&
                  Math.abs(next.y - node.y) < 1;
                const current = node.stage.status === 'current';
                const done = node.stage.status === 'completed';
                const color = node.stage.kind === 'alternate' ? ACCENTS.other : ACCENTS.lifecycle;
                return (
                  <g key={node.id}>
                    {chained && (
                      <path
                        d={`M ${node.x + node.w + 2} ${node.y + node.h / 2} L ${next.x - 3} ${next.y + next.h / 2}`}
                        stroke={ACCENTS.lifecycle}
                        strokeWidth={1.75}
                        markerEnd='url(#cte-arrow)'
                      />
                    )}
                    <g
                      role='button'
                      tabIndex={0}
                      aria-label={`${node.stage.kind} stage ${node.stage.name}, ${node.stage.status}`}
                      aria-pressed={selected === node.id}
                      onClick={select(node.id)}
                      onKeyDown={(event) => activate(event, () => onSelect(node.id))}
                      opacity={dim(node.id)}
                      style={{ cursor: 'pointer' }}
                    >
                      {ring(node.id, node, color, 25)}
                      <rect
                        x={node.x}
                        y={node.y}
                        width={node.w}
                        height={node.h}
                        rx={25}
                        fill={current ? color : palette.background}
                        stroke={color}
                        strokeWidth={current ? 0 : 1.5}
                        strokeDasharray={node.stage.kind === 'alternate' ? '5 4' : undefined}
                      />
                      <text
                        x={node.x + node.w / 2}
                        y={node.y + node.h / 2 + 4}
                        textAnchor='middle'
                        fontSize={12.5}
                        fontWeight={current ? 700 : 600}
                        fill={current ? '#fff' : palette.foreground}
                      >
                        {clip((done ? '✓ ' : '') + node.stage.name, node.w - 20, 12.5)}
                      </text>
                    </g>
                  </g>
                );
              })}
            </g>

            {/* Layer panels */}
            {layout.panels.map((panel) => {
              const accent = ACCENTS[panel.id];
              return (
                <g key={panel.id} aria-label={`${panel.title} layer`}>
                  <rect
                    x={panel.x}
                    y={panel.y}
                    width={panel.w}
                    height={panel.h}
                    rx={14}
                    fill={accent}
                    fillOpacity={0.06}
                    stroke={accent}
                    strokeOpacity={0.5}
                  />
                  <g
                    role='button'
                    tabIndex={0}
                    aria-label={`${panel.title} layer, ${panel.count} ${panel.count === 1 ? 'rule' : 'rules'}`}
                    aria-pressed={selected === `layer:${panel.id}`}
                    onClick={select(`layer:${panel.id}`)}
                    onKeyDown={(event) => activate(event, () => onSelect(`layer:${panel.id}`))}
                    style={{ cursor: 'pointer' }}
                  >
                    <rect x={panel.x + 12} y={panel.y + 12} width={6} height={30} rx={3} fill={accent} />
                    <text x={panel.x + 26} y={panel.y + 26} fontSize={14} fontWeight={700} fill={palette.foreground}>
                      {clip(panel.title, panel.w - 90, 14)}
                    </text>
                    <text x={panel.x + 26} y={panel.y + 42} fontSize={11} fill={palette.foreground} opacity={0.7}>
                      {clip(panel.summary, panel.w - 40, 11)}
                    </text>
                    <text
                      x={panel.x + panel.w - 16}
                      y={panel.y + 27}
                      textAnchor='end'
                      fontSize={13}
                      fontWeight={700}
                      fill={accent}
                    >
                      {panel.count}
                    </text>
                  </g>
                  {panel.chips.map((chip) => (
                    <g
                      key={chip.id}
                      role='button'
                      tabIndex={0}
                      aria-label={`${chip.label}: ${chip.count} ${chip.count === 1 ? 'rule' : 'rules'}${chip.versions > chip.count ? `, ${chip.versions} versions` : ''}`}
                      aria-pressed={selected === chip.id}
                      onClick={select(chip.id)}
                      onKeyDown={(event) => activate(event, () => onSelect(chip.id))}
                      opacity={dim(chip.id)}
                      style={{ cursor: 'pointer' }}
                    >
                      <title>{`${chip.label} · ${chip.type}`}</title>
                      {ring(chip.id, chip, accent, 10)}
                      <rect
                        x={chip.x}
                        y={chip.y}
                        width={chip.w}
                        height={chip.h}
                        rx={10}
                        fill={palette.background}
                        stroke={accent}
                        strokeOpacity={0.7}
                      />
                      <text x={chip.x + 10} y={chip.y + 19} fontSize={11.5} fontWeight={600} fill={palette.foreground}>
                        {clip(chip.label, chip.w - 18, 11.5)}
                      </text>
                      <text x={chip.x + 10} y={chip.y + 36} fontSize={11} fill={accent} fontWeight={700}>
                        {chip.count}
                        <tspan fill={palette.foreground} fontWeight={400} opacity={0.7}>
                          {chip.count === 1 ? ' rule' : ' rules'}
                          {chip.versions > chip.count ? ` · ${chip.versions} versions` : ''}
                        </tspan>
                      </text>
                    </g>
                  ))}
                </g>
              );
            })}
          </g>
        </svg>
      </div>
    </div>
  );
}

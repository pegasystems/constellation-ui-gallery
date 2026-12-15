import { Component, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, ErrorInfo, ReactNode } from 'react';
import {
  Banner,
  Button,
  Card,
  CardContent,
  CardHeader,
  Input,
  Progress,
  Select,
  Option,
  Text,
  useTheme,
  withConfiguration,
} from '@pega/cosmos-react-core';
import '../shared/create-nonce';
import Diagram, { ACCENTS } from './Diagram';
import type { Header, Palette } from './Diagram';
import { layout as computeLayout } from './layout';
import { describeFailure, InventoryError, loadInventory } from './load';
import type { Attempt } from './load';
import {
  buildArchitecture,
  chooseOwner,
  classCounts,
  flowsForStage,
  groupRules,
  LAYERS,
  parseRows,
  parseXml,
  readStages,
  sameNamed,
  splitAppName,
  toMermaid,
  typeInfo,
} from './model';
import type { Architecture, LayerId, Rule, RuleInstance, Stage } from './model';
import Shell from './styles';
import { caseSummary, purposeOf, ruleSummary } from './summary';
import { copyText, DEFAULT_OPEN_TEMPLATE, openRule } from './open';
import { loadAiSummary } from './ai';

export const DEFAULT_PAGE = 'D_CaseTypeExplorer';
export const MAX_XML_BYTES = 25 * 1024 * 1024;

export type CaseTypeExplorerProps = {
  /** Card heading. */
  heading?: string;
  /** List data page that returns the rule inventory. */
  rulePage?: string;
  /** Class to show when the widget is not on a case, or the case class has no rules. */
  initialClass?: string;
  /** Height of the diagram area, or 'auto' to fit the width and grow to the diagram. */
  height?: string;
  /**
   * Where Open takes a rule. Tokens: {app}, {key}, {name}, {type}, {class}. Same-server links only.
   * 'none' hides Open. Default: Infinity Studio in its own session, with the rule name copied.
   */
  openRuleUrl?: string;
  /** Optional data page (parameter RuleKey, returns Summary) that gives AI summaries from inside Pega. */
  summaryPage?: string;
  getPConnect: () => typeof PConnect;
};

const LAYER_DETAIL: Record<LayerId, string> = {
  process:
    'The case type rule defines the stages. Each stage runs flows; flow actions are the forms users submit at assignments, and validations check what they submit.',
  experience:
    'Views are the Constellation UI: the forms for flow actions and the case summary and details. Sections and harnesses are older UI rules kept for compatibility.',
  communication:
    'Correspondence and notifications are sent from flow steps or automations. Attachment categories decide which files a case accepts and who may see them.',
  decisions:
    'When conditions guard flow connectors and field visibility. Decision tables and declare expressions calculate values for the case.',
  integration: 'Activities, connectors and AI connects run automated steps and call other systems.',
  data: 'Properties are the case fields. Data pages load reference data, data transforms set defaults and map data, and report definitions query it.',
  other: 'Rule types this explorer does not place in a layer. They are listed so that nothing is hidden.',
};

type Source = { kind: 'datapage'; name: string; api: string } | { kind: 'xml'; files: string[] };

type Inventory = {
  rules: Rule[];
  source: Source;
  rows: number;
  skipped: number;
  skippedReasons: string[];
  truncated: boolean;
};

type LoadState =
  | { phase: 'loading' }
  | { phase: 'ready'; inventory: Inventory }
  | { phase: 'error'; error: InventoryError | Error; previous?: Inventory };

type Notice = { variant: 'urgent' | 'warning' | 'success' | 'info'; text: string; items?: string[] };

/* ---------- Case and environment, read defensively ---------- */

type CaseContext = { className: string; caseTypeName: string; stages: Stage[]; currentStage: string };

function readCase(pConnect: typeof PConnect): CaseContext {
  const keys = PCore.getConstants?.()?.CASE_INFO;
  const get = (path?: string): unknown => {
    if (!path) return undefined;
    try {
      return pConnect.getValue(path);
    } catch {
      return undefined;
    }
  };
  const str = (value: unknown) => (typeof value === 'string' ? value : '');
  const currentStage = str(get(keys?.STAGEID));
  let className = str(get(keys?.CASE_INFO_CLASSNAME));
  if (!className) {
    try {
      className = pConnect.getCaseInfo?.()?.getClassName?.() || '';
    } catch {
      className = '';
    }
  }
  return {
    className,
    caseTypeName: str(get(keys?.CASE_TYPE_NAME)),
    stages: readStages(get(keys?.STAGES), currentStage),
    currentStage,
  };
}

type AppInfo = { label: string; name: string; version: string; builtOn: string };

function readApp(): AppInfo {
  const env = PCore.getEnvironmentInfo?.();
  const call = (run: () => unknown) => {
    try {
      const value = run();
      return typeof value === 'string' ? value : '';
    } catch {
      return '';
    }
  };
  const full = call(() => env?.getApplicationName?.());
  const { name, version } = splitAppName(full);
  const builtOn = (() => {
    try {
      const value: unknown = env?.getBuiltOnAppNames?.();
      return Array.isArray(value)
        ? value.filter((item) => typeof item === 'string').join(', ')
        : typeof value === 'string'
          ? value
          : '';
    } catch {
      return '';
    }
  })();
  return { label: call(() => env?.getApplicationLabel?.()), name, version, builtOn };
}

/** Case type classes the application declares; entries may be strings or objects. */
function appCaseClasses(): string[] {
  try {
    const list: unknown = PCore.getEnvironmentInfo?.()?.getCaseTypeList?.();
    if (!Array.isArray(list)) return [];
    return list.flatMap((item) => {
      if (typeof item === 'string') return [item];
      if (item && typeof item === 'object') {
        return Object.values(item as Record<string, unknown>).filter(
          (value): value is string => typeof value === 'string' && /-Work-/i.test(value),
        );
      }
      return [];
    });
  } catch {
    return [];
  }
}

/** File.text() where available, FileReader otherwise (older embedded browsers). */
export function readFileText(file: File): Promise<string> {
  if (typeof file.text === 'function') return file.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error || new Error('The file could not be read.'));
    reader.readAsText(file);
  });
}

/* ---------- Formatting ---------- */

function formatStamp(iso: string): string {
  if (!iso) return 'Time unknown';
  try {
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
  } catch {
    return iso;
  }
}

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

function versionLabel(item: RuleInstance): string {
  if (item.ruleSet || item.ruleSetVersion) return [item.ruleSet, item.ruleSetVersion].filter(Boolean).join(' ');
  return 'Ruleset not in report';
}

/* ---------- Error boundary: a drawing failure must not blank the widget ---------- */

type BoundaryProps = { fallback: (error: Error) => ReactNode; children: ReactNode };

class DiagramBoundary extends Component<BoundaryProps, { error: Error | null }> {
  override state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    // Keep the cause visible to developers; users get the table fallback.
    console.error('Case Type Explorer: the diagram failed to draw.', error, info.componentStack);
  }

  override render() {
    return this.state.error ? this.props.fallback(this.state.error) : this.props.children;
  }
}

/* ---------- Table view: the accessible alternative and the fallback ---------- */

function TableView({
  architecture,
  stages,
  onSelect,
}: {
  architecture: Architecture;
  stages: Stage[];
  onSelect: (id: string) => void;
}) {
  return (
    <div className='cte-panel' style={{ maxHeight: 'none' }}>
      {stages.length > 0 && (
        <table className='cte-table'>
          <caption className='cte-sr'>Lifecycle stages</caption>
          <thead>
            <tr>
              <th scope='col'>Stage</th>
              <th scope='col'>Kind</th>
              <th scope='col'>Status</th>
            </tr>
          </thead>
          <tbody>
            {stages.map((stage) => (
              <tr key={stage.id}>
                <td>
                  <Button variant='link' onClick={() => onSelect(`stage:${stage.id}`)}>
                    {stage.name}
                  </Button>
                </td>
                <td>{stage.kind}</td>
                <td>{stage.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <table className='cte-table'>
        <caption className='cte-sr'>Rules by layer and type</caption>
        <thead>
          <tr>
            <th scope='col'>Layer</th>
            <th scope='col'>Rule type</th>
            <th scope='col'>Rules</th>
            <th scope='col'>Versions</th>
          </tr>
        </thead>
        <tbody>
          {architecture.layers.flatMap((layer) =>
            layer.types.map((group, index) => (
              <tr key={group.type}>
                <td>{index === 0 ? layer.title : ''}</td>
                <td>
                  <Button variant='link' onClick={() => onSelect(`type:${group.type.toLowerCase()}`)}>
                    {group.label}
                  </Button>
                </td>
                <td>{group.rules.length}</td>
                <td>{group.versionCount}</td>
              </tr>
            )),
          )}
        </tbody>
      </table>
    </div>
  );
}

/* ---------- Detail panel ---------- */

type DetailProps = {
  selected: string;
  query: string;
  architecture: Architecture;
  allRules: Rule[];
  stages: Stage[];
  app: AppInfo;
  caseTypeName: string;
  inventory: Inventory;
  onSelect: (id: string) => void;
  openTemplate: string;
  summaryPage: string;
  context: string;
};

/* ---------- Rule actions and summaries ---------- */

function RuleActions({ rule, openTemplate }: { rule: Rule; openTemplate: string }) {
  const key = rule.versions[0]?.insKey || '';
  const [message, setMessage] = useState<Notice | null>(null);
  // Messages stay next to the buttons that caused them; they reset when another rule is shown.
  useEffect(() => setMessage(null), [rule.id]);
  const notify = setMessage;
  const open = async () => {
    const result = await openRule(rule, openTemplate);
    const paste = result.copied
      ? `The name “${rule.name}” is copied: paste it into the studio search to open the rule.`
      : `Search the studio for “${rule.name}” to open the rule.`;
    if (result.status === 'opened') {
      notify({
        variant: 'info',
        text: result.direct
          ? `Opening ${rule.name} in a new tab.`
          : `Infinity Studio is opening in a new tab. ${paste}`,
      });
    } else if (result.status === 'blocked') {
      notify({
        variant: 'warning',
        text: `The browser blocked the new tab. Allow pop-ups for this site and try again. ${paste}`,
      });
    } else {
      notify({
        variant: 'warning',
        text: `Open is not available here because the Pega application address is unknown. ${paste}`,
      });
    }
  };
  const copy = async (text: string, what: string) => {
    notify(
      (await copyText(text))
        ? { variant: 'success', text: `${what} copied.` }
        : { variant: 'warning', text: `The clipboard is blocked here. ${what}: ${text}` },
    );
  };
  return (
    <div className='cte-actions'>
      {openTemplate !== 'none' && (
        <Button variant='primary' onClick={() => void open()} aria-label={`Open ${rule.name} in Pega`}>
          Open
        </Button>
      )}
      <Button onClick={() => void copy(rule.name, 'Rule name')}>Copy name</Button>
      {key && <Button onClick={() => void copy(key, 'Instance key')}>Copy key</Button>}
      {message && (
        <p className={`cte-note cte-message ${message.variant}`} role='status'>
          {message.text}
        </p>
      )}
    </div>
  );
}

function AiSummary({ page, context, ruleKey }: { page: string; context: string; ruleKey: string }) {
  const [state, setState] = useState<{ phase: 'loading' | 'ready' | 'error'; text: string }>({
    phase: 'loading',
    text: '',
  });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setState({ phase: 'loading', text: '' });
    loadAiSummary(page, context, ruleKey).then(
      (text) => live && setState({ phase: 'ready', text }),
      (error: unknown) =>
        live &&
        setState({ phase: 'error', text: error instanceof Error ? error.message : 'The summary could not be loaded.' }),
    );
    return () => {
      live = false;
    };
  }, [page, context, ruleKey, attempt]);
  return (
    <div className='cte-summary' aria-live='polite'>
      <span className='cte-kicker'>AI summary · Pega GenAI</span>
      {state.phase === 'loading' && <p className='cte-note'>Asking {page} for a summary…</p>}
      {state.phase === 'ready' && <p>{state.text}</p>}
      {state.phase === 'error' && (
        <>
          <p className='cte-note'>{state.text}</p>
          <Button variant='link' onClick={() => setAttempt((value) => value + 1)}>
            Try again
          </Button>
        </>
      )}
      {state.phase === 'ready' && (
        <p className='cte-note'>Generated by AI from the rule. Check it against the rule before you rely on it.</p>
      )}
    </div>
  );
}

function RuleButton({ rule, onSelect, current }: { rule: Rule; onSelect: (id: string) => void; current?: boolean }) {
  const latest = rule.versions[0];
  return (
    <li>
      <button type='button' aria-current={current ? 'true' : undefined} onClick={() => onSelect(`rule:${rule.id}`)}>
        <span className='cte-name'>{rule.name}</span>
        <small>
          {rule.versions.length > 1
            ? `${rule.versions.length} versions`
            : latest?.stamp
              ? formatStamp(latest.stamp)
              : typeInfo(rule.type).label}
        </small>
      </button>
    </li>
  );
}

function DetailPanel({
  selected,
  query,
  architecture,
  allRules,
  stages,
  app,
  caseTypeName,
  inventory,
  onSelect,
  openTemplate,
  summaryPage,
  context,
}: DetailProps) {
  const { rules } = architecture;
  const needle = query.trim().toLowerCase();

  if (needle) {
    const hits = rules.filter(
      (rule) => rule.name.toLowerCase().includes(needle) || typeInfo(rule.type).label.toLowerCase().includes(needle),
    );
    return (
      <section className='cte-panel' aria-label='Search results'>
        <span className='cte-kicker'>Search</span>
        <h3>
          {plural(hits.length, 'rule')} match “{query.trim()}”
        </h3>
        {hits.length === 0 ? (
          <p className='cte-note'>No rule name or rule type in this class contains that text.</p>
        ) : (
          <ul className='cte-list'>
            {hits.slice(0, 200).map((rule) => (
              <RuleButton key={rule.id} rule={rule} onSelect={onSelect} current={selected === `rule:${rule.id}`} />
            ))}
          </ul>
        )}
        {hits.length > 200 && <p className='cte-note'>Showing the first 200. Refine the search to see the rest.</p>}
      </section>
    );
  }

  if (selected === 'app') {
    const source =
      inventory.source.kind === 'datapage'
        ? `${inventory.source.name} (${inventory.source.api})`
        : `Rule XML: ${inventory.source.files.join(', ')}`;
    return (
      <section className='cte-panel' aria-label='Application details'>
        <span className='cte-kicker'>Application</span>
        <h3>{app.label || app.name || 'Application'}</h3>
        <dl className='cte-facts'>
          <dt>Name</dt>
          <dd>{app.name || 'Not available'}</dd>
          <dt>Version</dt>
          <dd>{app.version || 'Not available'}</dd>
          {app.builtOn && (
            <>
              <dt>Built on</dt>
              <dd>{app.builtOn}</dd>
            </>
          )}
          <dt>Source</dt>
          <dd>{source}</dd>
          <dt>Rows read</dt>
          <dd>
            {inventory.rows}
            {inventory.skipped ? ` (${inventory.skipped} skipped)` : ''}
          </dd>
          <dt>All rules</dt>
          <dd>{allRules.length}</dd>
        </dl>
      </section>
    );
  }

  if (selected.startsWith('stage:')) {
    const stage = stages.find((item) => `stage:${item.id}` === selected);
    if (stage) {
      const flows = flowsForStage(stage, rules);
      return (
        <section className='cte-panel' aria-label='Stage details'>
          <span className='cte-kicker'>{stage.kind === 'primary' ? 'Primary stage' : 'Alternate stage'}</span>
          <h3>{stage.name}</h3>
          <dl className='cte-facts'>
            <dt>Status</dt>
            <dd>
              {stage.status === 'current'
                ? 'Current stage'
                : stage.status === 'completed'
                  ? 'Completed'
                  : 'Not reached'}
            </dd>
            <dt>Stage ID</dt>
            <dd>{stage.id}</dd>
            {stage.transition && (
              <>
                <dt>Transition</dt>
                <dd>{stage.transition}</dd>
              </>
            )}
            {stage.entered && (
              <>
                <dt>Entered</dt>
                <dd>{formatStamp(stage.entered)}</dd>
              </>
            )}
          </dl>
          <span className='cte-kicker'>Flows matched by name</span>
          {flows.length ? (
            <ul className='cte-list'>
              {flows.map((rule) => (
                <RuleButton key={rule.id} rule={rule} onSelect={onSelect} />
              ))}
            </ul>
          ) : (
            <p className='cte-note'>
              No flow is named after this stage. Open the case type in App Studio to see its processes.
            </p>
          )}
          <p className='cte-note'>Matched by name only: the inventory does not record which flows a stage runs.</p>
        </section>
      );
    }
  }

  if (selected.startsWith('layer:')) {
    const layer = architecture.layers.find((item) => `layer:${item.id}` === selected);
    if (layer) {
      return (
        <section className='cte-panel' aria-label='Layer details'>
          <span className='cte-kicker'>Layer · {plural(layer.ruleCount, 'rule')}</span>
          <h3>{layer.title}</h3>
          <p className='cte-note'>{LAYER_DETAIL[layer.id]}</p>
          <ul className='cte-list'>
            {layer.types.map((group) => (
              <li key={group.type}>
                <button type='button' onClick={() => onSelect(`type:${group.type.toLowerCase()}`)}>
                  <span className='cte-name'>{group.label}</span>
                  <small>{group.rules.length}</small>
                </button>
              </li>
            ))}
          </ul>
        </section>
      );
    }
  }

  if (selected.startsWith('type:')) {
    const group = architecture.layers
      .flatMap((layer) => layer.types)
      .find((item) => `type:${item.type.toLowerCase()}` === selected);
    if (group) {
      return (
        <section className='cte-panel' aria-label='Rule type details'>
          <span className='cte-kicker'>{LAYERS[group.layer].title}</span>
          <h3>{group.label}</h3>
          <p className='cte-note'>{purposeOf(group.type)}</p>
          <dl className='cte-facts'>
            <dt>Rule class</dt>
            <dd>{group.type}</dd>
            <dt>Rules</dt>
            <dd>{group.rules.length}</dd>
            <dt>Versions</dt>
            <dd>{group.versionCount}</dd>
          </dl>
          <ul className='cte-list'>
            {group.rules.map((rule) => (
              <RuleButton key={rule.id} rule={rule} onSelect={onSelect} />
            ))}
          </ul>
        </section>
      );
    }
  }

  if (selected.startsWith('rule:')) {
    const rule = rules.find((item) => `rule:${item.id}` === selected);
    if (rule) {
      const info = typeInfo(rule.type);
      const twins = sameNamed(rule, rules);
      const noRuleset = rule.versions.every((item) => !item.ruleSet && !item.ruleSetVersion);
      return (
        <section className='cte-panel' aria-label='Rule details'>
          <span className='cte-kicker'>
            {info.label} · {LAYERS[info.layer].title}
          </span>
          <h3 className='cte-name'>{rule.name}</h3>
          <RuleActions rule={rule} openTemplate={openTemplate} />
          <div className='cte-summary'>
            <span className='cte-kicker'>Summary</span>
            {ruleSummary(rule, rules, stages).map((sentence) => (
              <p key={sentence}>{sentence}</p>
            ))}
          </div>
          {summaryPage && rule.versions[0]?.insKey && (
            <AiSummary page={summaryPage} context={context} ruleKey={rule.versions[0].insKey} />
          )}
          <dl className='cte-facts'>
            <dt>Rule class</dt>
            <dd>{rule.type}</dd>
            <dt>Applies to</dt>
            <dd>{rule.owner}</dd>
          </dl>
          <span className='cte-kicker'>{plural(rule.versions.length, 'version')} · newest first</span>
          <ol className='cte-versions'>
            {rule.versions.map((item, index) => (
              <li key={item.key}>
                <strong>{versionLabel(item)}</strong>
                {index === 0 && rule.versions.length > 1 ? ' · latest' : ''}
                <br />
                {formatStamp(item.stamp)}
                {item.updatedBy ? ` · ${item.updatedBy}` : ''}
                <br />
                <code>{item.key}</code>
              </li>
            ))}
          </ol>
          {noRuleset && (
            <p className='cte-note'>
              Add pyRuleSet, pyRuleSetVersion and pxUpdateOperator to the inventory report to see ruleset versions and
              authors.
            </p>
          )}
          {twins.length > 0 && (
            <>
              <span className='cte-kicker'>Same name, other rule types</span>
              <ul className='cte-list'>
                {twins.map((other) => (
                  <li key={other.id}>
                    <button type='button' onClick={() => onSelect(`rule:${other.id}`)}>
                      <span className='cte-name'>{other.name}</span>
                      <small>{typeInfo(other.type).label}</small>
                    </button>
                  </li>
                ))}
              </ul>
              <p className='cte-note'>
                Rules that share a name usually work together, such as a flow action and its view.
              </p>
            </>
          )}
        </section>
      );
    }
  }

  // Case type (default)
  const current = stages.find((stage) => stage.status === 'current');
  return (
    <section className='cte-panel' aria-label='Case type details'>
      <span className='cte-kicker'>Case type</span>
      <h3>{caseTypeName || architecture.owner}</h3>
      <div className='cte-summary'>
        <span className='cte-kicker'>What this case type does</span>
        {caseSummary(architecture, stages, caseTypeName, app).map((sentence) => (
          <p key={sentence}>{sentence}</p>
        ))}
      </div>
      <dl className='cte-facts'>
        <dt>Class</dt>
        <dd>{architecture.owner}</dd>
        <dt>Rules</dt>
        <dd>{architecture.ruleCount}</dd>
        <dt>Rule types</dt>
        <dd>{architecture.typeCount}</dd>
        <dt>With versions</dt>
        <dd>{architecture.versionedRules}</dd>
        {stages.length > 0 && (
          <>
            <dt>Stages</dt>
            <dd>
              {stages.filter((stage) => stage.kind === 'primary').length} primary,{' '}
              {stages.filter((stage) => stage.kind === 'alternate').length} alternate
            </dd>
          </>
        )}
        {current && (
          <>
            <dt>Current</dt>
            <dd>{current.name}</dd>
          </>
        )}
      </dl>
      <span className='cte-kicker'>Layers</span>
      <ul className='cte-list'>
        {architecture.layers.map((layer) => (
          <li key={layer.id}>
            <button type='button' onClick={() => onSelect(`layer:${layer.id}`)}>
              <span className='cte-name'>
                <span className='cte-swatch' style={{ background: ACCENTS[layer.id], marginInlineEnd: '0.5rem' }} />
                {layer.title}
              </span>
              <small>{layer.ruleCount}</small>
            </button>
          </li>
        ))}
      </ul>
      <p className='cte-note'>Select any box in the diagram to see what it contains.</p>
    </section>
  );
}

/* ---------- Widget ---------- */

export function CaseTypeExplorer({
  heading = 'Case Type Explorer',
  rulePage,
  initialClass,
  height = 'auto',
  openRuleUrl,
  summaryPage,
  getPConnect,
}: CaseTypeExplorerProps) {
  const openTemplate = openRuleUrl?.trim() || DEFAULT_OPEN_TEMPLATE;
  const pConnect = getPConnect();
  const context = (() => {
    try {
      return pConnect.getContextName?.() || 'app/primary_1';
    } catch {
      return 'app/primary_1';
    }
  })();
  const dataPage = rulePage?.trim() || DEFAULT_PAGE;
  const theme = useTheme();
  const palette: Palette = {
    foreground: theme?.base?.palette?.['foreground-color'] || '#1f2937',
    background: theme?.base?.palette?.['primary-background'] || '#ffffff',
    muted: '#64748b',
    focus: theme?.base?.palette?.interactive || '#2563eb',
  };

  const caseContext = readCase(pConnect);
  const stagesKey = JSON.stringify(caseContext.stages);
  const stages = useMemo(() => caseContext.stages, [stagesKey]);
  const app = useMemo(() => readApp(), []);

  const [state, setState] = useState<LoadState>({ phase: 'loading' });
  const [reload, setReload] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [pickedClass, setPickedClass] = useState('');
  const [selected, setSelected] = useState('case');
  const [query, setQuery] = useState('');
  const [view, setView] = useState<'diagram' | 'table'>('diagram');
  const [notices, setNotices] = useState<Notice[]>([]);
  const requestRef = useRef(0);
  const svgRef = useRef<SVGSVGElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // Load the inventory. A newer request always wins; unmounting cancels.
  useEffect(() => {
    const token = ++requestRef.current;
    setState((previous) => (previous.phase === 'ready' ? previous : { phase: 'loading' }));
    setRefreshing(true);
    loadInventory(dataPage, context)
      .then((result) => {
        if (token !== requestRef.current) return;
        setRefreshing(false);
        const parsed = parseRows(result.rows);
        const rules = groupRules(parsed.instances);
        if (!rules.length) {
          const error = new InventoryError('empty', [
            {
              api: result.api,
              kind: 'empty',
              detail: `${plural(result.rows.length, 'row')} returned, none readable as a rule (${[...new Set(parsed.skippedReasons)].slice(0, 3).join('; ')}).`,
            },
          ]);
          setState({ phase: 'error', error });
          return;
        }
        setState({
          phase: 'ready',
          inventory: {
            rules,
            source: { kind: 'datapage', name: dataPage, api: result.api },
            rows: result.rows.length,
            skipped: parsed.skipped,
            skippedReasons: parsed.skippedReasons,
            truncated: result.truncated,
          },
        });
      })
      .catch((error: unknown) => {
        if (token !== requestRef.current) return;
        setRefreshing(false);
        setState((previous) => ({
          phase: 'error',
          error: error instanceof Error ? error : new Error(String(error)),
          previous: previous.phase === 'ready' ? previous.inventory : undefined,
        }));
      });
    return () => {
      requestRef.current += 1;
    };
  }, [dataPage, context, reload]);

  const inventory = state.phase === 'ready' ? state.inventory : state.phase === 'error' ? state.previous : undefined;
  const allRules = useMemo(() => inventory?.rules ?? [], [inventory]);
  const classes = useMemo(() => classCounts(allRules), [allRules]);
  const choice = useMemo(
    () => chooseOwner(allRules, [pickedClass, caseContext.className, initialClass || '', ...appCaseClasses()]),
    [allRules, pickedClass, caseContext.className, initialClass],
  );
  const owner = choice.owner;
  // Stages belong to the case's class; do not draw them on another class.
  const ownStages = useMemo(
    () => (caseContext.className && owner.toLowerCase() === caseContext.className.toLowerCase() ? stages : []),
    [owner, caseContext.className, stages],
  );
  const architecture = useMemo(
    () => buildArchitecture(allRules, owner, ownStages.length > 0),
    [allRules, owner, ownStages],
  );
  const drawn = useMemo(() => {
    try {
      return { layout: computeLayout(architecture, ownStages), error: null };
    } catch (error) {
      return { layout: null, error: error instanceof Error ? error : new Error(String(error)) };
    }
  }, [architecture, ownStages]);

  const caseTitle =
    (owner &&
      caseContext.className &&
      owner.toLowerCase() === caseContext.className.toLowerCase() &&
      caseContext.caseTypeName) ||
    owner.split('-').pop() ||
    'Case type';
  const header: Header = {
    appTitle: app.label || app.name || 'Application',
    appSubtitle: [app.name, app.version ? `v${app.version}` : 'version not available'].filter(Boolean).join(' · '),
    caseTitle,
    caseSubtitle: `${owner} · ${plural(architecture.ruleCount, 'rule')} · ${plural(architecture.typeCount, 'type')}`,
  };

  // Keep the selection valid when the data or class changes.
  useEffect(() => setSelected('case'), [owner, inventory]);

  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return null;
    const ids = new Set<string>();
    for (const rule of architecture.rules) {
      if (rule.name.toLowerCase().includes(needle) || typeInfo(rule.type).label.toLowerCase().includes(needle)) {
        ids.add(`type:${rule.type.toLowerCase()}`);
      }
    }
    for (const stage of ownStages) if (stage.name.toLowerCase().includes(needle)) ids.add(`stage:${stage.id}`);
    return ids;
  }, [query, architecture.rules, ownStages]);

  const notify = useCallback(
    (notice: Notice) => setNotices((list) => [...list.filter((item) => item.text !== notice.text), notice]),
    [],
  );

  const select = useCallback((id: string) => {
    setSelected(id);
    if (id.startsWith('rule:')) setQuery('');
  }, []);

  /* ----- Rule XML import ----- */
  const importXml = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    if (!files.length) return;
    const token = ++requestRef.current;
    const failures: string[] = [];
    const instances: RuleInstance[] = [];
    let skipped = 0;
    const reasons: string[] = [];
    const used: string[] = [];
    for (const file of files) {
      if (file.size > MAX_XML_BYTES) {
        failures.push(`${file.name}: larger than ${MAX_XML_BYTES / 1024 / 1024} MB.`);
        continue;
      }
      try {
        const report = parseXml(await readFileText(file));
        if (!report.instances.length) {
          failures.push(`${file.name}: no Pega rule records found.`);
          continue;
        }
        instances.push(...report.instances);
        skipped += report.skipped;
        reasons.push(...report.skippedReasons);
        used.push(file.name);
      } catch (error) {
        failures.push(`${file.name}: ${error instanceof Error ? error.message : 'could not be read.'}`);
      }
    }
    if (token !== requestRef.current) return;
    setRefreshing(false);
    if (failures.length)
      notify({ variant: 'warning', text: `${plural(failures.length, 'file')} could not be used.`, items: failures });
    if (!instances.length) return;
    setPickedClass('');
    setState({
      phase: 'ready',
      inventory: {
        rules: groupRules(instances),
        source: { kind: 'xml', files: used },
        rows: instances.length + skipped,
        skipped,
        skippedReasons: reasons,
        truncated: false,
      },
    });
    notify({
      variant: 'success',
      text: `Loaded ${plural(instances.length, 'rule')} from ${plural(used.length, 'file')}.`,
    });
  };

  /* ----- Export ----- */
  const download = (content: string, type: string, name: string) => {
    const url = URL.createObjectURL(new Blob([content], { type }));
    try {
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = name;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 0);
    }
  };
  const fileBase = (owner || 'case-type').replace(/[^a-z0-9-]+/gi, '_');

  const copyMermaid = async () => {
    const source = toMermaid(architecture, ownStages, app, caseTitle);
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard not available');
      await navigator.clipboard.writeText(source);
      notify({ variant: 'success', text: 'Mermaid source copied to the clipboard.' });
    } catch {
      try {
        download(source, 'text/plain', `${fileBase}.mmd`);
        notify({
          variant: 'info',
          text: 'The clipboard is blocked here, so the Mermaid source was downloaded instead.',
        });
      } catch {
        notify({ variant: 'urgent', text: 'The Mermaid source could not be copied or downloaded.' });
      }
    }
  };

  const exportSvg = () => {
    try {
      const svg = svgRef.current;
      if (!svg || !drawn.layout) throw new Error('No diagram');
      const clone = svg.cloneNode(true) as SVGSVGElement;
      clone.setAttribute('viewBox', `0 0 ${drawn.layout.width} ${drawn.layout.height}`);
      clone.setAttribute('width', String(drawn.layout.width));
      clone.setAttribute('height', String(drawn.layout.height));
      clone.querySelector('g[transform]')?.removeAttribute('transform');
      const background = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      background.setAttribute('width', '100%');
      background.setAttribute('height', '100%');
      background.setAttribute('fill', palette.background);
      clone.insertBefore(background, clone.firstChild);
      download(new XMLSerializer().serializeToString(clone), 'image/svg+xml', `${fileBase}.svg`);
    } catch {
      notify({
        variant: 'urgent',
        text: 'The diagram could not be exported. Switch to the diagram view and try again.',
      });
    }
  };

  /* ----- Render ----- */
  const problems: ReactNode[] = [];
  if (state.phase === 'error') {
    const kind = state.error instanceof InventoryError ? state.error.kind : 'unknown';
    const { title, fix } = describeFailure(kind);
    const attempts: Attempt[] = state.error instanceof InventoryError ? state.error.attempts : [];
    problems.push(
      <section key='load' aria-label='Rule inventory problem'>
        <Banner
          variant={state.previous ? 'warning' : 'urgent'}
          headingText={state.previous ? 'Showing the last loaded rules' : title}
          messages={[state.previous ? `${title} ${fix}` : fix]}
        />
        {attempts.length > 0 && (
          <details>
            <summary className='cte-note'>Details for {dataPage}</summary>
            <ul className='cte-attempts'>
              {attempts.map((attempt) => (
                <li key={attempt.api}>
                  {attempt.api}
                  {attempt.status ? ` (HTTP ${attempt.status})` : ''}: {attempt.detail}
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>,
    );
  }
  if (inventory?.truncated) {
    problems.push(
      <Banner
        key='truncated'
        variant='warning'
        messages={[
          'The data page returned only part of the inventory. Raise its row limit so that every rule is shown.',
        ]}
      />,
    );
  }
  if (inventory && inventory.skipped > 0) {
    const reasons = [...new Set(inventory.skippedReasons)].slice(0, 3).join('; ');
    problems.push(
      <Banner
        key='skipped'
        variant='info'
        messages={[`${plural(inventory.skipped, 'row')} skipped because they are not rules: ${reasons}.`]}
      />,
    );
  }
  if (inventory && choice.missing && !pickedClass) {
    problems.push(
      <Banner
        key='missing'
        variant='info'
        messages={[`The inventory has no rules for ${choice.missing}. Showing ${owner || 'nothing'} instead.`]}
      />,
    );
  }
  notices.forEach((notice) =>
    problems.push(
      <Banner
        key={notice.text}
        variant={notice.variant}
        messages={[notice.items ? { label: notice.text, items: notice.items } : notice.text]}
        onDismiss={() => setNotices((list) => list.filter((item) => item !== notice))}
      />,
    ),
  );

  const actions = (
    <div className='cte-toolbar'>
      <Input
        label='Search rules'
        value={query}
        placeholder='Rule name or type'
        onChange={(event: ChangeEvent<HTMLInputElement>) => setQuery(event.target.value)}
        disabled={!inventory}
      />
      <Select
        label='Case class'
        value={owner}
        disabled={classes.length < 2}
        onChange={(event: ChangeEvent<HTMLSelectElement>) => setPickedClass(event.target.value)}
      >
        {classes.map((item) => (
          <Option key={item.owner} value={item.owner}>
            {`${item.owner} (${item.count})`}
          </Option>
        ))}
      </Select>
      <Button onClick={() => setView(view === 'diagram' ? 'table' : 'diagram')} disabled={!inventory}>
        {view === 'diagram' ? 'Table view' : 'Diagram view'}
      </Button>
      <Button onClick={copyMermaid} disabled={!inventory}>
        Copy Mermaid
      </Button>
      <Button onClick={exportSvg} disabled={!inventory || view !== 'diagram'}>
        Export SVG
      </Button>
      <Button onClick={() => fileRef.current?.click()}>Import rule XML</Button>
      <Button onClick={() => setReload((value) => value + 1)} disabled={refreshing}>
        {state.phase === 'error' ? 'Retry' : 'Reload'}
      </Button>
      <input
        ref={fileRef}
        type='file'
        accept='.xml,text/xml,application/xml'
        multiple
        hidden
        aria-label='Rule XML files'
        onChange={(event) => void importXml(event)}
      />
    </div>
  );

  return (
    <Card>
      <CardHeader>
        <Text variant='h2'>{heading}</Text>
      </CardHeader>
      <CardContent>
        <Shell>
          <div className='cte-header'>
            <div className='cte-stats' aria-label='Summary'>
              <div className='cte-stat'>
                <Text variant='secondary'>Application</Text>
                <strong>{app.version ? `v${app.version}` : app.name || '—'}</strong>
              </div>
              <div className='cte-stat'>
                <Text variant='secondary'>Rules</Text>
                <strong>{inventory ? architecture.ruleCount : '—'}</strong>
              </div>
              <div className='cte-stat'>
                <Text variant='secondary'>Rule types</Text>
                <strong>{inventory ? architecture.typeCount : '—'}</strong>
              </div>
              <div className='cte-stat'>
                <Text variant='secondary'>Stages</Text>
                <strong>{ownStages.length || '—'}</strong>
              </div>
              <div className='cte-stat'>
                <Text variant='secondary'>Multi-version rules</Text>
                <strong>{inventory ? architecture.versionedRules : '—'}</strong>
              </div>
            </div>
          </div>
          {actions}
          {problems.length > 0 && <div className='cte-problems'>{problems}</div>}
          {refreshing && !inventory && <Progress placement='local' message={`Reading ${dataPage}…`} />}
          {refreshing && inventory && (
            <Text variant='secondary' aria-live='polite'>
              Refreshing the rule inventory…
            </Text>
          )}
          {inventory && !owner && (
            <Banner
              variant='warning'
              messages={['The rules in the inventory have no applies-to class, so there is nothing to draw.']}
            />
          )}
          {inventory && owner && (
            <div className='cte-body'>
              <div>
                {view === 'table' || !drawn.layout ? (
                  <TableView architecture={architecture} stages={ownStages} onSelect={select} />
                ) : (
                  <DiagramBoundary
                    key={`${owner}|${allRules.length}`}
                    fallback={() => (
                      <>
                        <Banner
                          variant='warning'
                          messages={['The diagram could not be drawn, so the rules are shown as a table.']}
                        />
                        <TableView architecture={architecture} stages={ownStages} onSelect={select} />
                      </>
                    )}
                  >
                    <Diagram
                      layout={drawn.layout}
                      header={header}
                      palette={palette}
                      height={height}
                      selected={selected}
                      matches={matches}
                      onSelect={select}
                      svgRef={svgRef}
                    />
                  </DiagramBoundary>
                )}
                {drawn.error && (
                  <Banner
                    variant='warning'
                    messages={['The diagram could not be laid out, so the rules are shown as a table.']}
                  />
                )}
                <div className='cte-legend' aria-label='Legend'>
                  {architecture.layers.map((layer) => (
                    <span key={layer.id}>
                      <span className='cte-swatch' style={{ background: ACCENTS[layer.id] }} />
                      {layer.title}
                    </span>
                  ))}
                  <span>
                    <span className='cte-line' />
                    From data
                  </span>
                  <span>
                    <span className='cte-line dashed' />
                    How Pega connects the layers
                  </span>
                </div>
              </div>
              <DetailPanel
                selected={selected}
                query={query}
                architecture={architecture}
                allRules={allRules}
                stages={ownStages}
                app={app}
                caseTypeName={caseTitle}
                openTemplate={openTemplate}
                summaryPage={summaryPage?.trim() || ''}
                context={context}
                inventory={inventory}
                onSelect={select}
              />
            </div>
          )}
        </Shell>
      </CardContent>
    </Card>
  );
}

export default withConfiguration(CaseTypeExplorer);

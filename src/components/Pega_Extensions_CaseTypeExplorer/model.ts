/*
 * The rule inventory and the architecture built from it.
 *
 * Every node the diagram draws comes from data: rules from the inventory (report data page
 * or imported rule XML), stages from the case, the application from the environment.
 * Nothing is inferred from free text. The only links that are not data are the layer links,
 * which describe how Pega uses each kind of rule and are labelled as such.
 */

/** One instance of a rule. Rules that share type, class and name are versions of one rule. */
export type RuleInstance = {
  /** Unique key: pzInsKey when present. */
  key: string;
  /** The rule's real instance key from Pega, '' when the source had none. Only this may be used to open the rule. */
  insKey: string;
  /** Rule class, for example Rule-UI-View. */
  type: string;
  /** Applies-to class. */
  owner: string;
  name: string;
  ruleSet: string;
  ruleSetVersion: string;
  /** ISO time from the instance key or the update time, '' when unknown. */
  stamp: string;
  updatedBy: string;
  /** The rule's own description from Pega (short description or usage), '' when the source has none. */
  description: string;
};

export type Rule = {
  /** Stable id: type, class and lower-case name. */
  id: string;
  type: string;
  owner: string;
  name: string;
  /** Newest first. */
  versions: RuleInstance[];
};

export type ParseReport = {
  instances: RuleInstance[];
  skipped: number;
  skippedReasons: string[];
};

const text = (value: unknown) =>
  typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '';

/** "... #20260724T072249.619 GMT" -> "2026-07-24T07:22:49.619Z". */
export function stampFromKey(key: string): string {
  const match = /#(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(?:\.(\d{1,3}))?\s*GMT\s*$/i.exec(key);
  if (!match) return '';
  const [, y, mo, d, h, mi, s, ms = '0'] = match;
  const iso = `${y}-${mo}-${d}T${h}:${mi}:${s}.${ms.padEnd(3, '0')}Z`;
  return Number.isNaN(Date.parse(iso)) ? '' : iso;
}

/** Pega date-time strings ("20260724T072249.619 GMT") or ISO strings to ISO, '' when unreadable. */
export function toIso(value: string): string {
  if (!value) return '';
  const pega = stampFromKey('#' + value.replace(/^#/, ''));
  if (pega) return pega;
  const time = Date.parse(value);
  return Number.isNaN(time) ? '' : new Date(time).toISOString();
}

function instance(fields: (name: string) => string): RuleInstance | string {
  const type = fields('pyClass') || fields('pxObjClass');
  const owner = fields('pyClassName') || fields('AppliesTo');
  const key = fields('pzInsKey') || fields('pxInsID');
  const name =
    fields('pyRuleName') ||
    fields('pyPropertyName') ||
    fields('pyActivityName') ||
    fields('pyFlowType') ||
    fields('pyStreamName') ||
    fields('Name');
  if (!/^Rule-/i.test(type)) return type ? `"${type}" is not a rule class` : 'no rule type';
  if (!name) return 'no rule name';
  const ruleSetVersion = fields('pyRuleSetVersion');
  return {
    key: key || [type, owner, name, ruleSetVersion].join(' '),
    insKey: key,
    type,
    owner,
    name,
    ruleSet: fields('pyRuleSet'),
    ruleSetVersion,
    stamp: stampFromKey(key) || toIso(fields('pxUpdateDateTime')) || toIso(fields('pxCreateDateTime')),
    updatedBy: fields('pxUpdateOperator') || fields('pxUpdateOpName'),
    description: fields('pyDescription') || fields('pyUsage'),
  };
}

/** Rows from a list data page. Data-Rule-Summary rows carry the rule class in pyClass. */
export function parseRows(rows: unknown[]): ParseReport {
  const report: ParseReport = { instances: [], skipped: 0, skippedReasons: [] };
  for (const row of rows) {
    if (!row || typeof row !== 'object') {
      report.skipped += 1;
      report.skippedReasons.push('not an object');
      continue;
    }
    const record = row as Record<string, unknown>;
    const xml = text(record.RuleXML);
    if (xml) {
      const nested = parseXml(xml);
      report.instances.push(...nested.instances);
      report.skipped += nested.skipped;
      report.skippedReasons.push(...nested.skippedReasons);
      continue;
    }
    const result = instance((name) => text(record[name]));
    if (typeof result === 'string') {
      report.skipped += 1;
      report.skippedReasons.push(result);
    } else report.instances.push(result);
  }
  return report;
}

/** Rule XML exported from Pega: every element with a Rule-* pxObjClass child is one rule. */
export function parseXml(xml: string): ParseReport {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('The file is not well-formed XML.');
  const report: ParseReport = { instances: [], skipped: 0, skippedReasons: [] };
  const records = Array.from(doc.getElementsByTagName('*')).filter((element) =>
    Array.from(element.children).some(
      (child) => child.localName === 'pxObjClass' && /^Rule-/i.test(child.textContent?.trim() || ''),
    ),
  );
  for (const record of records) {
    const fields = new Map<string, string>();
    for (const child of Array.from(record.children)) {
      if (!child.children.length) fields.set(child.localName, child.textContent?.trim() || '');
    }
    // In XML the rule class is pxObjClass; pyClass is not used for it.
    const result = instance((name) => (name === 'pyClass' ? '' : fields.get(name) || ''));
    if (typeof result === 'string') {
      report.skipped += 1;
      report.skippedReasons.push(result);
    } else report.instances.push(result);
  }
  return report;
}

const ruleId = (item: { type: string; owner: string; name: string }) =>
  [item.type.toLowerCase(), item.owner.toLowerCase(), item.name.toLowerCase()].join('|');

/** Groups instances into rules; instances with the same key are counted once. */
export function groupRules(instances: RuleInstance[]): Rule[] {
  const byKey = new Map<string, RuleInstance>();
  for (const item of instances) if (!byKey.has(item.key)) byKey.set(item.key, item);
  const rules = new Map<string, Rule>();
  for (const item of byKey.values()) {
    const id = ruleId(item);
    const rule = rules.get(id) || { id, type: item.type, owner: item.owner, name: item.name, versions: [] };
    rule.versions.push(item);
    rules.set(id, rule);
  }
  const order = (a: RuleInstance, b: RuleInstance) =>
    b.stamp.localeCompare(a.stamp) || compareVersions(b.ruleSetVersion, a.ruleSetVersion) || a.key.localeCompare(b.key);
  return [...rules.values()]
    .map((rule) => ({ ...rule, versions: [...rule.versions].sort(order) }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

/** "01-01-10" vs "01-01-02" compared part by part. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[-.]/).map(Number);
  const pb = b.split(/[-.]/).map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (Number.isNaN(pa[i]) ? -1 : (pa[i] ?? -1)) - (Number.isNaN(pb[i]) ? -1 : (pb[i] ?? -1));
    if (diff) return diff;
  }
  return 0;
}

/* ---------- Layers ---------- */

export type LayerId = 'process' | 'experience' | 'communication' | 'decisions' | 'integration' | 'data' | 'other';

export type LayerInfo = { id: LayerId; title: string; summary: string };

export const LAYERS: Record<LayerId, LayerInfo> = {
  process: { id: 'process', title: 'Process', summary: 'Case type, flows and the actions users take' },
  experience: { id: 'experience', title: 'Experience', summary: 'Views, sections and portals users see' },
  communication: { id: 'communication', title: 'Communication', summary: 'Correspondence, notifications, attachments' },
  decisions: { id: 'decisions', title: 'Decisions', summary: 'Conditions, tables and calculated values' },
  integration: { id: 'integration', title: 'Integration & automation', summary: 'Activities, connectors and AI' },
  data: { id: 'data', title: 'Data model', summary: 'Properties, data pages and data transforms' },
  other: { id: 'other', title: 'Other rules', summary: 'Rule types without a layer' },
};

type TypeInfo = { label: string; layer: LayerId };

/** Known rule classes. Anything else is placed by prefix, or in "other"; nothing is dropped. */
const TYPES: Record<string, TypeInfo> = {
  'rule-obj-casetype': { label: 'Case type', layer: 'process' },
  'rule-obj-flow': { label: 'Flows', layer: 'process' },
  'rule-obj-flowaction': { label: 'Flow actions', layer: 'process' },
  'rule-obj-validate': { label: 'Validations', layer: 'process' },
  'rule-obj-workparties': { label: 'Work parties', layer: 'process' },
  'rule-obj-servicelevel': { label: 'Service levels', layer: 'process' },
  'rule-ui-view': { label: 'Views', layer: 'experience' },
  'rule-html-section': { label: 'Sections', layer: 'experience' },
  'rule-html-harness': { label: 'Harnesses', layer: 'experience' },
  'rule-mobile-view-list': { label: 'Mobile lists', layer: 'experience' },
  'rule-ui-insight': { label: 'Insights', layer: 'experience' },
  'rule-obj-fieldvalue': { label: 'Field values', layer: 'experience' },
  'rule-portal': { label: 'Portals', layer: 'experience' },
  'rule-obj-corr': { label: 'Correspondence', layer: 'communication' },
  'rule-notification': { label: 'Notifications', layer: 'communication' },
  'rule-obj-attachmentcategory': { label: 'Attachment categories', layer: 'communication' },
  'rule-obj-when': { label: 'When conditions', layer: 'decisions' },
  'rule-declare-decisiontable': { label: 'Decision tables', layer: 'decisions' },
  'rule-declare-decisiontree': { label: 'Decision trees', layer: 'decisions' },
  'rule-declare-expressions': { label: 'Declare expressions', layer: 'decisions' },
  'rule-decision-ddf': { label: 'Decision data', layer: 'decisions' },
  'rule-obj-mapvalue': { label: 'Map values', layer: 'decisions' },
  'rule-obj-activity': { label: 'Activities', layer: 'integration' },
  'rule-connect-generativeai': { label: 'GenAI connects', layer: 'integration' },
  'rule-obj-jobscheduler': { label: 'Job schedulers', layer: 'integration' },
  'rule-obj-queueprocessor': { label: 'Queue processors', layer: 'integration' },
  'rule-obj-property': { label: 'Properties', layer: 'data' },
  'rule-declare-pages': { label: 'Data pages', layer: 'data' },
  'rule-obj-model': { label: 'Data transforms', layer: 'data' },
  'rule-obj-report-definition': { label: 'Report definitions', layer: 'data' },
  'rule-obj-class': { label: 'Classes', layer: 'data' },
  'rule-classmetadata': { label: 'Class metadata', layer: 'data' },
};

/** Readable name for an unknown rule class: Rule-Declare-OnChange -> "Declare on change". */
function readable(type: string): string {
  const words = type
    .replace(/^Rule-(Obj-)?/i, '')
    .replace(/-/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .trim()
    .toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : type;
}

export function typeInfo(type: string): TypeInfo {
  const known = TYPES[type.toLowerCase()];
  if (known) return known;
  const lower = type.toLowerCase();
  let layer: LayerId = 'other';
  if (/^rule-(declare|decision)-/.test(lower)) layer = 'decisions';
  else if (/^rule-(connect|service)-/.test(lower)) layer = 'integration';
  else if (/^rule-(ui|html)-/.test(lower)) layer = 'experience';
  else if (/^rule-(obj-corr|notification)/.test(lower)) layer = 'communication';
  return { label: readable(type), layer };
}

/* ---------- Lifecycle ---------- */

export type Stage = {
  id: string;
  name: string;
  kind: 'primary' | 'alternate';
  status: 'completed' | 'current' | 'future';
  transition: string;
  entered: string;
};

/** caseInfo.stages from the case. Unknown entries are skipped, never guessed. */
export function readStages(value: unknown, currentId: string): Stage[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry, index) => {
    if (!entry || typeof entry !== 'object') return [];
    const item = entry as Record<string, unknown>;
    const name = text(item.name);
    if (!name) return [];
    const id = text(item.ID) || `stage-${index}`;
    const visited = text(item.visited_status).toLowerCase();
    let status: Stage['status'] = 'future';
    if (id === currentId || visited === 'active' || visited === 'current') status = 'current';
    else if (visited === 'completed') status = 'completed';
    return [
      {
        id,
        name,
        kind: /^alt/i.test(text(item.type)) || /^ALT/.test(id) ? 'alternate' : 'primary',
        status,
        transition: text(item.transitionType),
        entered: toIso(text(item.entryTime)),
      },
    ];
  });
}

/* ---------- Architecture ---------- */

export type TypeGroup = { type: string; label: string; layer: LayerId; rules: Rule[]; versionCount: number };

export type LayerGroup = LayerInfo & { types: TypeGroup[]; ruleCount: number };

export type LayerLink = { from: LayerId | 'lifecycle'; to: LayerId; label: string };

/** How the platform connects the layers. Drawn only when both ends have rules. */
export const LAYER_LINKS: LayerLink[] = [
  { from: 'lifecycle', to: 'process', label: 'stages run flows' },
  { from: 'process', to: 'experience', label: 'assignments show views' },
  { from: 'process', to: 'communication', label: 'steps send messages' },
  { from: 'process', to: 'decisions', label: 'flows branch on conditions' },
  { from: 'process', to: 'integration', label: 'steps call automations' },
  { from: 'experience', to: 'data', label: 'views bind fields' },
  { from: 'decisions', to: 'data', label: 'evaluate fields' },
  { from: 'integration', to: 'data', label: 'load and save data' },
];

export type Architecture = {
  owner: string;
  rules: Rule[];
  layers: LayerGroup[];
  links: LayerLink[];
  ruleCount: number;
  typeCount: number;
  versionedRules: number;
};

const LAYER_ORDER: LayerId[] = ['process', 'experience', 'communication', 'decisions', 'integration', 'data', 'other'];

export function buildArchitecture(rules: Rule[], owner: string, hasLifecycle: boolean): Architecture {
  const own = rules.filter((rule) => rule.owner === owner);
  const types = new Map<string, TypeGroup>();
  for (const rule of own) {
    const key = rule.type.toLowerCase();
    const info = typeInfo(rule.type);
    const group = types.get(key) || {
      type: rule.type,
      label: info.label,
      layer: info.layer,
      rules: [],
      versionCount: 0,
    };
    group.rules.push(rule);
    group.versionCount += rule.versions.length;
    types.set(key, group);
  }
  const layers = LAYER_ORDER.map((id) => {
    const members = [...types.values()]
      .filter((group) => group.layer === id)
      .sort((a, b) => b.rules.length - a.rules.length || a.label.localeCompare(b.label));
    return { ...LAYERS[id], types: members, ruleCount: members.reduce((sum, group) => sum + group.rules.length, 0) };
  }).filter((layer) => layer.types.length > 0);
  const present = new Set<string>(layers.map((layer) => layer.id));
  if (hasLifecycle) present.add('lifecycle');
  return {
    owner,
    rules: own,
    layers,
    links: LAYER_LINKS.filter((link) => present.has(link.from) && present.has(link.to)),
    ruleCount: own.length,
    typeCount: types.size,
    versionedRules: own.filter((rule) => rule.versions.length > 1).length,
  };
}

/** Applies-to classes with their rule counts, most rules first. */
export function classCounts(rules: Rule[]): { owner: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const rule of rules) if (rule.owner) counts.set(rule.owner, (counts.get(rule.owner) || 0) + 1);
  return [...counts]
    .map(([owner, count]) => ({ owner, count }))
    .sort((a, b) => b.count - a.count || a.owner.localeCompare(b.owner));
}

/** The class to show: the requested one if the inventory has it, else the one with most rules. */
export function chooseOwner(rules: Rule[], wanted: string[]): { owner: string; missing: string } {
  const counts = classCounts(rules);
  const known = new Set(counts.map((item) => item.owner.toLowerCase()));
  const hit = wanted.find((candidate) => candidate && known.has(candidate.toLowerCase()));
  if (hit) return { owner: counts.find((item) => item.owner.toLowerCase() === hit.toLowerCase())!.owner, missing: '' };
  return { owner: counts[0]?.owner || '', missing: wanted.find(Boolean) || '' };
}

/** "PolicyVerification_Flow_1" -> "policyverification". Used only for "matched by name" hints. */
export const nameKey = (value: string) =>
  value
    .toLowerCase()
    .replace(/(_flow)?(_\d+)?$/i, '')
    .replace(/[^a-z0-9]/g, '');

/** Flows whose name matches a stage name, for example stage "Policy Verification" and flow "PolicyVerification_Flow". */
export function flowsForStage(stage: Stage, rules: Rule[]): Rule[] {
  const key = nameKey(stage.name);
  if (!key) return [];
  return rules.filter((rule) => /^rule-obj-flow$/i.test(rule.type) && nameKey(rule.name) === key);
}

/** Rules of other types with exactly the same name, for example a flow action and its view. */
export function sameNamed(rule: Rule, rules: Rule[]): Rule[] {
  const key = rule.name.toLowerCase();
  return rules.filter((other) => other.id !== rule.id && other.name.toLowerCase() === key);
}

/** "MotorIns 01.01.01" -> name and version. */
export function splitAppName(value: string): { name: string; version: string } {
  const match = /^(.*?)[\s:]+(\d+(?:[.-]\d+)+)$/.exec(value.trim());
  return match ? { name: match[1], version: match[2] } : { name: value.trim(), version: '' };
}

/* ---------- Mermaid export ---------- */

const mermaidText = (value: string) => value.replace(/["<>]/g, "'").replace(/[\r\n]+/g, ' ');

export function toMermaid(
  architecture: Architecture,
  stages: Stage[],
  app: { label: string; name: string; version: string },
  caseTypeName: string,
): string {
  const lines = ['flowchart TB'];
  const appLine = [app.label || app.name, app.version && `v${app.version}`].filter(Boolean).join(' · ');
  lines.push(`  app["${mermaidText(appLine || 'Application')}"]`);
  lines.push(
    `  case["${mermaidText(caseTypeName || architecture.owner)}<br/>${mermaidText(architecture.owner)} · ${architecture.ruleCount} rules"]`,
  );
  lines.push('  app --> case');
  const primary = stages.filter((stage) => stage.kind === 'primary');
  if (stages.length) {
    lines.push('  subgraph lifecycle["Lifecycle"]');
    stages.forEach((stage, index) => lines.push(`    s${index}["${mermaidText(stage.name)}"]`));
    lines.push('  end');
    lines.push('  case --> lifecycle');
    for (let i = 1; i < primary.length; i += 1) {
      lines.push(`  s${stages.indexOf(primary[i - 1])} --> s${stages.indexOf(primary[i])}`);
    }
  }
  for (const layer of architecture.layers) {
    lines.push(`  subgraph ${layer.id}["${mermaidText(layer.title)}"]`);
    layer.types.forEach((group, index) =>
      lines.push(`    ${layer.id}${index}["${mermaidText(group.label)} (${group.rules.length})"]`),
    );
    lines.push('  end');
  }
  if (!stages.length && architecture.layers.some((layer) => layer.id === 'process')) lines.push('  case --> process');
  for (const link of architecture.links) lines.push(`  ${link.from} -. "${mermaidText(link.label)}" .-> ${link.to}`);
  return lines.join('\n');
}

/*
 * Plain-language summaries built only from data: the rule inventory, the case stages and the
 * application. They work for any case type because nothing here is specific to one application.
 * They describe what a rule is for, never what its code does: that needs the rule content, which
 * the optional AI summary data page provides (see ai.ts).
 */
import type { Architecture, Rule, Stage } from './model';
import { flowsForStage, sameNamed, typeInfo } from './model';

/** What each kind of rule is for, in one sentence. */
const PURPOSE: Record<string, string> = {
  'rule-obj-casetype': 'The case type rule defines the stages, processes and settings of the case.',
  'rule-obj-flow': 'A flow is a process: it routes the case through assignments, automated steps and decisions.',
  'rule-obj-flowaction': 'A flow action is the form or action a user submits at an assignment.',
  'rule-obj-validate': 'A validate rule checks submitted values and shows errors when they are wrong.',
  'rule-obj-workparties': 'Work parties define the people and roles involved in the case.',
  'rule-obj-servicelevel': 'A service level sets goals and deadlines, and what happens when they pass.',
  'rule-ui-view': 'A view is a screen layout in the Constellation UI: the fields and sections users see.',
  'rule-html-section': 'A section is a UI layout from the older UI architecture.',
  'rule-html-harness': 'A harness is a page frame from the older UI architecture.',
  'rule-mobile-view-list': 'A mobile list defines how a list appears in the mobile app.',
  'rule-ui-insight': 'An insight is a saved chart or list built on case or data records.',
  'rule-obj-fieldvalue': 'A field value holds localised text, such as a label, caption or message.',
  'rule-portal': 'A portal defines a workspace users sign in to.',
  'rule-obj-corr': 'Correspondence is an email, letter or text message template sent from the case.',
  'rule-notification': 'A notification alerts users in the portal, by email or by push message.',
  'rule-obj-attachmentcategory': 'An attachment category controls which files can be attached and who can see them.',
  'rule-obj-when': 'A when condition is true or false; it guards flow paths, visibility and validation.',
  'rule-declare-decisiontable': 'A decision table returns a result from rows of conditions.',
  'rule-declare-decisiontree': 'A decision tree returns a result from nested if-then branches.',
  'rule-declare-expressions': 'A declare expression recalculates a field automatically when its inputs change.',
  'rule-decision-ddf': 'Decision data holds values business users can change without a new release.',
  'rule-obj-mapvalue': 'A map value looks up a result from one or two input values.',
  'rule-obj-activity':
    'An activity runs a sequence of server-side steps, such as changing data or calling other rules.',
  'rule-connect-generativeai': 'A GenAI connect sends a prompt to Pega GenAI and returns the answer to the case.',
  'rule-obj-jobscheduler': 'A job scheduler runs an activity on a timetable.',
  'rule-obj-queueprocessor': 'A queue processor runs queued work in the background.',
  'rule-obj-property': 'A property is a field on the case or on a data object.',
  'rule-declare-pages':
    'A data page loads data on demand from a source, such as a report, connector or data transform, and caches it.',
  'rule-obj-model': 'A data transform sets or copies field values, for example defaults or mappings between pages.',
  'rule-obj-report-definition': 'A report definition queries cases or data records with filters and columns.',
  'rule-obj-class': 'A class rule defines a class: where data and rules live and what they inherit.',
  'rule-classmetadata': 'Class metadata holds extra settings for a class, such as its display name.',
};

export function purposeOf(type: string): string {
  const known = PURPOSE[type.toLowerCase()];
  if (known) return known;
  return `A ${singular(typeInfo(type).label).toLowerCase()} rule (${type}).`;
}

/** "Flow actions" -> "Flow action", "Properties" -> "Property", "Classes" -> "Class". */
export function singular(label: string): string {
  if (/ies$/i.test(label)) return label.replace(/ies$/i, 'y');
  if (/sses$/i.test(label)) return label.replace(/es$/i, '');
  if (/[^s]s$/i.test(label)) return label.slice(0, -1);
  return label;
}

const PREFIXES = new Set(['act', 'dt', 'd', 'wr', 'rd', 'fa', 'sec', 'v', 'dp', 'nt', 'corr', 'py', 'pz', 'px']);

/**
 * Suffixes shared by many rule names in a class, such as "_MIC" in "ACT_DetermineApprover_MIC".
 * Found from the data, so it adapts to each application's naming convention.
 */
export function commonSuffixes(rules: Rule[]): Set<string> {
  const counts = new Map<string, number>();
  for (const rule of rules) {
    const parts = rule.name.split('_');
    if (parts.length > 1) {
      const last = parts[parts.length - 1].toLowerCase();
      if (/^[a-z]{2,5}$/.test(last)) counts.set(last, (counts.get(last) || 0) + 1);
    }
  }
  return new Set([...counts].filter(([, count]) => count >= 3).map(([suffix]) => suffix));
}

/** "ACT_DetermineApprover_MIC" -> "Determine approver"; "pyCaseSummary" -> "Case summary". */
export function readableName(name: string, suffixes: Set<string> = new Set()): string {
  let parts = name.split(/[_\s]+/).filter(Boolean);
  if (parts.length > 1 && PREFIXES.has(parts[0].toLowerCase())) parts = parts.slice(1);
  if (parts.length > 1 && suffixes.has(parts[parts.length - 1].toLowerCase())) parts = parts.slice(0, -1);
  const words = parts
    .join(' ')
    .replace(/^(py|pz|px)(?=[A-Z])/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-zA-Z])(\d)/g, '$1 $2')
    .trim()
    .toLowerCase();
  if (!words) return name;
  return words[0].toUpperCase() + words.slice(1);
}

const list = (items: string[]) =>
  items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;

const count = (value: number, label: string) =>
  `${value} ${value === 1 ? singular(label).toLowerCase() : label.toLowerCase()}`;

/** A few sentences on what the case type is and how it is built. */
export function caseSummary(
  architecture: Architecture,
  stages: Stage[],
  caseTypeName: string,
  app: { label: string; name: string; version: string },
): string[] {
  const sentences: string[] = [];
  const appName = app.label || app.name;
  sentences.push(
    `${caseTypeName || architecture.owner} is a case type in class ${architecture.owner}` +
      (appName ? ` of ${appName}${app.version ? ` version ${app.version}` : ''}.` : '.'),
  );
  const primary = stages.filter((stage) => stage.kind === 'primary');
  const alternate = stages.filter((stage) => stage.kind === 'alternate');
  if (primary.length) {
    sentences.push(
      `A case moves through ${count(primary.length, 'stages')}: ${primary.map((stage) => stage.name).join(' → ')}.`,
    );
  }
  if (alternate.length) {
    sentences.push(`It can leave that path for ${list(alternate.map((stage) => stage.name))}.`);
  }
  if (!stages.length) sentences.push('Stages are shown when the widget is placed on a case of this type.');

  const groups = new Map(
    architecture.layers.flatMap((layer) => layer.types).map((group) => [group.type.toLowerCase(), group]),
  );
  const has = (type: string) => groups.get(type)?.rules.length || 0;
  const parts = (pairs: [string, string][]) =>
    pairs.filter(([type]) => has(type)).map(([type, label]) => count(has(type), label));

  const work = parts([
    ['rule-obj-flow', 'Flows'],
    ['rule-obj-flowaction', 'Flow actions'],
    ['rule-ui-view', 'Views'],
  ]);
  if (work.length) sentences.push(`Users work through ${list(work)}.`);
  const logic = parts([
    ['rule-obj-when', 'When conditions'],
    ['rule-declare-decisiontable', 'Decision tables'],
    ['rule-declare-expressions', 'Declare expressions'],
    ['rule-obj-validate', 'Validations'],
  ]);
  if (logic.length) sentences.push(`Business logic lives in ${list(logic)}.`);
  const automation = parts([
    ['rule-obj-activity', 'Activities'],
    ['rule-connect-generativeai', 'GenAI connects'],
    ['rule-obj-queueprocessor', 'Queue processors'],
    ['rule-obj-jobscheduler', 'Job schedulers'],
  ]);
  if (automation.length) sentences.push(`Automation uses ${list(automation)}.`);
  const data = parts([
    ['rule-obj-property', 'Properties'],
    ['rule-declare-pages', 'Data pages'],
    ['rule-obj-model', 'Data transforms'],
    ['rule-obj-report-definition', 'Report definitions'],
  ]);
  if (data.length) sentences.push(`Its data model has ${list(data)}.`);
  const messages = parts([
    ['rule-obj-corr', 'Correspondence'],
    ['rule-notification', 'Notifications'],
  ]);
  if (messages.length) sentences.push(`It communicates through ${list(messages)}.`);
  if (architecture.versionedRules) {
    sentences.push(
      `${count(architecture.versionedRules, 'Rules')} have more than one instance, so check which one is in use before changing them.`,
    );
  }
  return sentences;
}

/** A few sentences on one rule: what kind of rule it is, its name in words, and how it connects. */
export function ruleSummary(rule: Rule, rules: Rule[], stages: Stage[]): string[] {
  const info = typeInfo(rule.type);
  const suffixes = commonSuffixes(rules);
  const sentences = [
    `${singular(info.label)} “${readableName(rule.name, suffixes)}” in ${rule.owner}.`,
    purposeOf(rule.type),
  ];
  const description = rule.versions.find((item) => item.description)?.description;
  if (description) sentences.push(`Pega description: ${description}`);

  if (/^rule-obj-flow$/i.test(rule.type)) {
    const stage = stages.find((item) => flowsForStage(item, [rule]).length > 0);
    if (stage) sentences.push(`Its name matches the ${stage.name} stage, so it most likely runs there.`);
  }
  const twins = sameNamed(rule, rules);
  if (twins.length) {
    sentences.push(
      `It shares its name with ${list(twins.map((other) => singular(typeInfo(other.type).label).toLowerCase()))}; rules with one name usually work together.`,
    );
  }
  if (rule.versions.length > 1) {
    sentences.push(`There are ${rule.versions.length} instances; the newest is listed first.`);
  }
  return sentences;
}

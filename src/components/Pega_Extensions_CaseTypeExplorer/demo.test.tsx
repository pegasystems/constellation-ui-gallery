import {
  buildArchitecture,
  chooseOwner,
  compareVersions,
  flowsForStage,
  groupRules,
  parseRows,
  parseXml,
  readStages,
  splitAppName,
  stampFromKey,
  toMermaid,
  typeInfo,
} from './model';
import { classify, InventoryError, loadInventory, rowsFrom } from './load';
import { layout } from './layout';
import { CASE_CLASS, inventoryRows, installPCore, STAGES } from './demo.fixtures';

const rules = () => groupRules(parseRows(inventoryRows()).instances);

describe('model', () => {
  test('reads the instance time from pzInsKey', () => {
    expect(stampFromKey('RULE-UI-VIEW X Y #20260724T072249.619 GMT')).toBe('2026-07-24T07:22:49.619Z');
    expect(stampFromKey('RULE-OBJ-CLASS MYORG-MOTORINS-WORK')).toBe('');
    expect(stampFromKey('X #20261399T999999.000 GMT')).toBe('');
  });

  test('skips rows that are not rules and says why', () => {
    const report = parseRows([
      null,
      'text',
      { pyClass: 'Data-Party' },
      { pyClass: 'Rule-Obj-When' },
      ...inventoryRows(),
    ]);
    expect(report.skipped).toBe(4);
    expect(report.skippedReasons).toEqual([
      'not an object',
      'not an object',
      '"Data-Party" is not a rule class',
      'no rule name',
    ]);
  });

  test('groups instances of one rule into versions, newest first, and ignores duplicate keys', () => {
    const rows = [...inventoryRows(), inventoryRows()[0]];
    const grouped = groupRules(parseRows(rows).instances);
    const when = grouped.find((rule) => rule.name === 'wr_manageremail_null_mic')!;
    expect(when.versions).toHaveLength(2);
    expect(when.versions[0].stamp > when.versions[1].stamp).toBe(true);
    expect(grouped.filter((rule) => rule.name === 'pyDefault')[0].versions).toHaveLength(1);
  });

  test('compares ruleset versions part by part', () => {
    expect(compareVersions('01-01-10', '01-01-02')).toBeGreaterThan(0);
    expect(compareVersions('01-01', '01-01-01')).toBeLessThan(0);
    expect(compareVersions('01-01-01', '01-01-01')).toBe(0);
  });

  test('gives every rule type a label and a layer, including unknown ones', () => {
    expect(typeInfo('Rule-UI-View')).toEqual({ label: 'Views', layer: 'experience' });
    expect(typeInfo('rule-obj-property')).toEqual({ label: 'Properties', layer: 'data' });
    expect(typeInfo('Rule-Declare-OnChange')).toEqual({ label: 'Declare on change', layer: 'decisions' });
    expect(typeInfo('Rule-Something-New').layer).toBe('other');
  });

  test('places every rule class of the live MotorIns inventory in a named layer', () => {
    const live = [
      'Rule-ClassMetadata',
      'Rule-Connect-GenerativeAI',
      'Rule-Decision-DDF',
      'Rule-Declare-DecisionTable',
      'Rule-Declare-Expressions',
      'Rule-Declare-Pages',
      'Rule-HTML-Harness',
      'Rule-HTML-Section',
      'Rule-Mobile-View-List',
      'Rule-Notification',
      'Rule-Obj-Activity',
      'Rule-Obj-AttachmentCategory',
      'Rule-Obj-CaseType',
      'Rule-Obj-Class',
      'Rule-Obj-Corr',
      'Rule-Obj-FieldValue',
      'Rule-Obj-Flow',
      'Rule-Obj-FlowAction',
      'Rule-Obj-Model',
      'Rule-Obj-Property',
      'Rule-Obj-Report-Definition',
      'Rule-Obj-Validate',
      'Rule-Obj-When',
      'Rule-Obj-WorkParties',
      'Rule-UI-Insight',
      'Rule-UI-View',
    ];
    const unplaced = live.filter((type) => typeInfo(type).layer === 'other');
    expect(unplaced).toEqual([]);
    // Labels are consistent: no "Rule-" prefixes leak through.
    expect(live.map((type) => typeInfo(type).label).filter((label) => /rule-/i.test(label))).toEqual([]);
  });

  test('builds layers only from rules of the chosen class', () => {
    const architecture = buildArchitecture(rules(), CASE_CLASS, true);
    expect(architecture.rules.every((rule) => rule.owner === CASE_CLASS)).toBe(true);
    expect(architecture.layers.map((layer) => layer.id)).toEqual([
      'process',
      'experience',
      'communication',
      'decisions',
      'integration',
      'data',
    ]);
    expect(architecture.versionedRules).toBe(2);
    expect(architecture.links.some((link) => link.from === 'lifecycle')).toBe(true);
    expect(buildArchitecture(rules(), CASE_CLASS, false).links.some((link) => link.from === 'lifecycle')).toBe(false);
  });

  test('chooses the wanted class when present, otherwise the largest and reports the miss', () => {
    expect(chooseOwner(rules(), ['', 'myorg-motorins-work'])).toEqual({ owner: 'MyOrg-MotorIns-Work', missing: '' });
    expect(chooseOwner(rules(), ['Nope-Work-X'])).toEqual({ owner: CASE_CLASS, missing: 'Nope-Work-X' });
    expect(chooseOwner([], ['A'])).toEqual({ owner: '', missing: 'A' });
  });

  test('reads stages, marks the current one and ignores junk', () => {
    const stages = readStages([...STAGES, null, { ID: 'X' }], 'PRIM7');
    expect(stages).toHaveLength(7);
    expect(stages.find((stage) => stage.status === 'current')?.name).toBe('Damage Assessment');
    expect(stages.filter((stage) => stage.kind === 'alternate').map((stage) => stage.id)).toEqual(['ALT2', 'ALT3']);
    expect(readStages(undefined, '')).toEqual([]);
  });

  test('matches flows to stages by name only', () => {
    const [, verification] = readStages(STAGES, '');
    expect(flowsForStage(verification, rules()).map((rule) => rule.name)).toEqual(['PolicyVerification_Flow']);
  });

  test('splits the application name and version', () => {
    expect(splitAppName('MotorIns 01.01.01')).toEqual({ name: 'MotorIns', version: '01.01.01' });
    expect(splitAppName('MotorIns')).toEqual({ name: 'MotorIns', version: '' });
  });

  test('reads rule XML and rejects malformed XML', () => {
    const report = parseXml(
      `<pagedata><pxObjClass>Rule-Obj-Flow</pxObjClass><pyClassName>${CASE_CLASS}</pyClassName><pyFlowType>Main</pyFlowType>` +
        '<pyRuleSet>MotorIns</pyRuleSet><pyRuleSetVersion>01-01-02</pyRuleSetVersion></pagedata>',
    );
    expect(report.instances).toHaveLength(1);
    expect(report.instances[0]).toMatchObject({ type: 'Rule-Obj-Flow', name: 'Main', ruleSetVersion: '01-01-02' });
    expect(() => parseXml('<')).toThrow('not well-formed');
  });

  test('exports Mermaid with escaped labels', () => {
    const architecture = buildArchitecture(rules(), CASE_CLASS, true);
    const source = toMermaid(
      architecture,
      readStages(STAGES, 'PRIM7'),
      { label: 'Motor "Claims"', name: 'MotorIns', version: '01.01.01' },
      'Claim',
    );
    expect(source.startsWith('flowchart TB')).toBe(true);
    expect(source).toContain("Motor 'Claims' · v01.01.01");
    expect(source).toContain('subgraph lifecycle');
    expect(source).toContain('s0 --> s1');
    expect(source).not.toContain('"Motor "');
  });
});

describe('layout', () => {
  test('places every node inside the canvas without overlaps between panels', () => {
    const architecture = buildArchitecture(rules(), CASE_CLASS, true);
    const result = layout(architecture, readStages(STAGES, 'PRIM7'));
    expect(result.stages).toHaveLength(7);
    for (const panel of result.panels) {
      expect(panel.x + panel.w).toBeLessThanOrEqual(result.width);
      expect(panel.y + panel.h).toBeLessThanOrEqual(result.height);
      for (const chip of panel.chips) {
        expect(chip.x).toBeGreaterThanOrEqual(panel.x);
        expect(chip.x + chip.w).toBeLessThanOrEqual(panel.x + panel.w);
        expect(chip.y + chip.h).toBeLessThanOrEqual(panel.y + panel.h);
      }
      for (const other of result.panels) {
        if (other === panel) continue;
        const apart =
          panel.x + panel.w <= other.x ||
          other.x + other.w <= panel.x ||
          panel.y + panel.h <= other.y ||
          other.y + other.h <= panel.y;
        expect(apart).toBe(true);
      }
    }
    expect(result.edges.map((edge) => edge.id)).toEqual(
      expect.arrayContaining(['app-case', 'case-lifecycle', 'process-experience', 'experience-data']),
    );
  });

  test('handles a class with one rule type and no stages', () => {
    const one = groupRules(parseRows([{ pyClass: 'Rule-Obj-Property', pyClassName: 'A', pyRuleName: 'P' }]).instances);
    const result = layout(buildArchitecture(one, 'A', false), []);
    expect(result.lane.empty).toBe(true);
    expect(result.panels.map((panel) => panel.id)).toEqual(['data']);
    expect(result.edges.map((edge) => edge.id)).toEqual(['app-case', 'case-lifecycle']);
  });
});

describe('loader', () => {
  test('finds rows in both response shapes', () => {
    expect(rowsFrom({ data: { data: [1], hasMoreResults: true } })).toEqual({ rows: [1], truncated: true });
    expect(rowsFrom({ pxResults: [1, 2] })).toEqual({ rows: [1, 2], truncated: false });
    expect(rowsFrom({ nothing: true })).toBeNull();
  });

  test('classifies failures', () => {
    expect(classify({ response: { status: 403 } })).toBe('access');
    expect(classify({ response: { status: 404 } })).toBe('missing');
    expect(classify({ response: { status: 422 } })).toBe('rejected');
    expect(classify({ response: { status: 503 } })).toBe('server');
    expect(classify(new Error('Network Error'))).toBe('network');
    expect(classify(Object.assign(new Error('x'), { name: 'TimeoutError' }))).toBe('timeout');
  });

  test('falls back to the data page API when the data view API fails', async () => {
    const { calls } = installPCore({ fail: { status: 422 }, failFirstOnly: true });
    const result = await loadInventory('D_CaseTypeExplorer', 'app/primary_1');
    expect(result.api).toBe('Data page API');
    expect(calls.getData[0]).toEqual(['D_CaseTypeExplorer', {}, 'app/primary_1']);
    expect(calls.getPageDataAsync[0]).toEqual([
      'D_CaseTypeExplorer',
      'app/primary_1',
      undefined,
      { invalidateCache: true },
    ]);
  });

  test('reports the most useful cause with every attempt when both APIs fail', async () => {
    installPCore({ fail: { status: 403, message: 'Denied' } });
    const error = (await loadInventory('D_X', 'ctx').catch((caught: unknown) => caught)) as InventoryError;
    expect(error).toBeInstanceOf(InventoryError);
    expect(error.kind).toBe('access');
    expect(error.attempts.map((attempt) => [attempt.api, attempt.status, attempt.detail])).toEqual([
      ['Data view API', 403, 'Denied'],
      ['Data page API', 403, 'Denied'],
    ]);
  });

  test('times out a request that never answers', async () => {
    installPCore({ delayMs: 200 });
    const error = (await loadInventory('D_X', 'ctx', 20).catch((caught: unknown) => caught)) as InventoryError;
    expect(error.kind).toBe('timeout');
  });

  test('treats an empty result as empty, not as success', async () => {
    installPCore({ rows: [] });
    const error = (await loadInventory('D_X', 'ctx').catch((caught: unknown) => caught)) as InventoryError;
    expect(error.kind).toBe('empty');
  });
});

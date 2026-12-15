/* Sample data shaped like the real D_CaseTypeExplorer rows (Data-Rule-Summary) and caseInfo. */

export const CASE_CLASS = 'MyOrg-MotorIns-Work-MotorInsuranceClaim';

const NAMES: Record<string, string[]> = {
  'Rule-Obj-CaseType': ['pyDefault'],
  'Rule-Obj-Flow': [
    'PolicyVerification_Flow',
    'DamageAssessment_Flow',
    'ApprovalStage_Flow',
    'PaymentClosure_Flow',
    'RejectCase_Flow',
    'ApprovalRejection_Flow',
    'CreateForm_Default',
  ],
  'Rule-Obj-FlowAction': [
    'AssessDamage',
    'CloseClaim',
    'Create',
    'DetermineApprover',
    'EnterPolicyNumber',
    'VerifyCoverage',
  ],
  'Rule-Obj-Validate': ['ValidateClaim'],
  'Rule-Obj-WorkParties': ['pyCaseManagementDefault'],
  'Rule-UI-View': [
    'AssessDamage',
    'CloseClaim',
    'Create',
    'pyEdit',
    'pyDetails',
    'pyCaseSummary',
    'VerifyCoverage',
    'EnterPolicyNumber',
  ],
  'Rule-HTML-Harness': ['Perform'],
  'Rule-Obj-FieldValue': ['pyCaption'],
  'Rule-Obj-Corr': ['ClaimApproved', 'ClaimRejected'],
  'Rule-Notification': ['ClaimSubmitted'],
  'Rule-Obj-AttachmentCategory': ['PDFReview', 'Claim_Summary'],
  'Rule-Obj-When': ['IsHighValue', 'wr_manageremail_null_mic'],
  'Rule-Declare-Expressions': ['TotalEstimate'],
  'Rule-Declare-DecisionTable': ['ApproverByAmount'],
  'Rule-Obj-Activity': ['act_sendclaimnotification_mic'],
  'Rule-Connect-GenerativeAI': ['SummariseDamage'],
  'Rule-Obj-Property': ['PolicyNumber', 'ClaimAmount', 'DamageDescription', 'PDF_JSON_1', 'Approver'],
  'Rule-Declare-Pages': ['D_PolicyDetails'],
  'Rule-Obj-Model': ['pySetFieldDefaults'],
  'Rule-Obj-Report-Definition': ['pyDefaultReport'],
  'Rule-Obj-Class': [CASE_CLASS],
  'Rule-Declare-OnChange': ['RecalculateTotals'],
};

const key = (type: string, name: string, stamp: string) =>
  `${type.toUpperCase()} ${CASE_CLASS.toUpperCase()} ${name.toUpperCase()} #${stamp} GMT`;

/** Report rows. Two rules have a second, newer instance: that is how versions appear in the inventory. */
export function inventoryRows(withRuleSets = false): Record<string, string>[] {
  const rows: Record<string, string>[] = [];
  let minute = 10;
  for (const [type, names] of Object.entries(NAMES)) {
    for (const name of names) {
      minute = (minute + 7) % 60;
      const stamp = `20260724T07${String(minute).padStart(2, '0')}49.619`;
      rows.push({
        pxObjClass: 'Data-Rule-Summary',
        pyClass: type,
        pyClassName: CASE_CLASS,
        pyRuleName: name,
        pzInsKey: key(type, name, stamp),
        ...(withRuleSets
          ? { pyRuleSet: 'MotorIns', pyRuleSetVersion: '01-01-01', pxUpdateOperator: 'author@example.com' }
          : {}),
      });
    }
  }
  for (const [type, name] of [
    ['Rule-Obj-Activity', 'act_sendclaimnotification_mic'],
    ['Rule-Obj-When', 'wr_manageremail_null_mic'],
  ]) {
    rows.push({
      pxObjClass: 'Data-Rule-Summary',
      pyClass: type,
      pyClassName: CASE_CLASS,
      pyRuleName: name,
      pzInsKey: key(type, name, '20261102T101500.000'),
      ...(withRuleSets && type === 'Rule-Obj-Activity'
        ? { pyDescription: 'Sends the claim status email to the claimant.' }
        : {}),
      ...(withRuleSets
        ? { pyRuleSet: 'MotorIns', pyRuleSetVersion: '01-01-02', pxUpdateOperator: 'author@example.com' }
        : {}),
    });
  }
  rows.push({
    pxObjClass: 'Data-Rule-Summary',
    pyClass: 'Rule-Obj-Class',
    pyClassName: 'MyOrg-MotorIns-Work',
    pyRuleName: 'MyOrg-MotorIns-Work',
    pzInsKey: 'RULE-OBJ-CLASS MYORG-MOTORINS-WORK',
  });
  return rows;
}

export const STAGES = [
  {
    ID: 'PRIM0',
    name: 'Claim Registration',
    type: 'Primary',
    visited_status: 'completed',
    transitionType: 'create',
    entryTime: '2026-12-13T12:07:39.666Z',
  },
  {
    ID: 'PRIM6',
    name: 'Policy Verification',
    type: 'Primary',
    visited_status: 'completed',
    transitionType: 'automatic',
    entryTime: '2026-12-13T12:07:56.004Z',
  },
  {
    ID: 'PRIM7',
    name: 'Damage Assessment',
    type: 'Primary',
    visited_status: 'active',
    transitionType: 'automatic',
    entryTime: '2026-12-13T12:10:02.000Z',
  },
  { ID: 'PRIM3', name: 'Approval Stage', type: 'Primary', visited_status: 'future', transitionType: 'automatic' },
  { ID: 'PRIM4', name: 'Payment & Closure', type: 'Primary', visited_status: 'future', transitionType: 'resolution' },
  { ID: 'ALT2', name: 'Reject Case', type: 'Alternate', visited_status: 'future' },
  { ID: 'ALT3', name: 'Approval Rejection', type: 'Alternate', visited_status: 'future' },
];

const CASE_INFO = {
  CASE_INFO_CLASSNAME: 'caseInfo.className',
  CASE_TYPE_NAME: 'caseInfo.caseTypeName',
  STAGES: 'caseInfo.stages',
  STAGEID: 'caseInfo.stageID',
};

export type Scenario = {
  /** Rows the data page returns, or an error to throw. */
  rows?: unknown[];
  fail?: { status: number; message?: string };
  /** Fail only the first API, to exercise the fallback. */
  failFirstOnly?: boolean;
  truncated?: boolean;
  onCase?: boolean;
  delayMs?: number;
  /** How the AI summary data page (D_RuleSummary) answers: a fixed text, or a failure status. */
  summary?: { text?: string; status?: number };
};

export const SUMMARY_PAGE = 'D_RuleSummary';

export type Calls = { getData: unknown[][]; getPageDataAsync: unknown[][] };

/** Installs a complete PCore stub and returns a pConnect for the widget. */
export function installPCore(scenario: Scenario): { getPConnect: () => typeof PConnect; calls: Calls } {
  const calls: Calls = { getData: [], getPageDataAsync: [] };
  const rows = scenario.rows ?? inventoryRows();
  const wait = () => new Promise((resolve) => setTimeout(resolve, scenario.delayMs ?? 0));
  const failure = () =>
    Object.assign(new Error(scenario.fail?.message || 'Request failed'), {
      response: { status: scenario.fail?.status },
    });

  (window as unknown as { PCore: unknown }).PCore = {
    getConstants: () => ({ CASE_INFO }),
    getEnvironmentInfo: () => ({
      getApplicationName: () => 'MotorIns 01.01.01',
      getApplicationLabel: () => 'Motor Insurance Claim Processing',
      getBuiltOnAppNames: () => ['PegaRULES'],
      getCaseTypeList: () => [CASE_CLASS],
      getKeyMapping: () => undefined,
    }),
    getNameSpaceUtils: () => ({ getDefaultQualifiedName: (name: string) => name }),
    getDataApiUtils: () => ({
      getData: async (...args: unknown[]) => {
        calls.getData.push(args);
        await wait();
        if (scenario.fail) throw failure();
        return { data: { data: rows, hasMoreResults: scenario.truncated === true } };
      },
    }),
    getDataPageUtils: () => ({
      getPageDataAsync: async (...args: unknown[]) => {
        calls.getPageDataAsync.push(args);
        await wait();
        if (args[0] === SUMMARY_PAGE) {
          if (scenario.summary?.status) {
            throw Object.assign(new Error('Summary failed'), { response: { status: scenario.summary.status } });
          }
          const key = (args[2] as { RuleKey?: string } | undefined)?.RuleKey || '';
          return { Summary: scenario.summary?.text ?? `AI summary for ${key}` };
        }
        if (scenario.fail && !scenario.failFirstOnly) throw failure();
        return { pxResults: rows };
      },
    }),
  };

  const values: Record<string, unknown> = scenario.onCase
    ? {
        'caseInfo.className': CASE_CLASS,
        'caseInfo.caseTypeName': 'Motor Insurance Claim',
        'caseInfo.stages': STAGES,
        'caseInfo.stageID': 'PRIM7',
      }
    : {};
  const pConnect = {
    getContextName: () => 'app/primary_1',
    getValue: (path: string) => values[path],
    getCaseInfo: () => ({ getClassName: () => (scenario.onCase ? CASE_CLASS : '') }),
  };
  return { getPConnect: () => pConnect as unknown as typeof PConnect, calls };
}

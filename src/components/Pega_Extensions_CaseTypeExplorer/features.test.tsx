import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { CaseTypeExplorer } from './index';
import { buildArchitecture, groupRules, parseRows, readStages } from './model';
import type { Rule } from './model';
import { caseSummary, commonSuffixes, purposeOf, readableName, ruleSummary, singular } from './summary';
import { appPath, buildOpenUrl, DEFAULT_OPEN_TEMPLATE, openRule } from './open';
import { AI_TIMEOUT_MS, clearSummaryCache, loadAiSummary, summaryFrom } from './ai';
import { CASE_CLASS, installPCore, inventoryRows, STAGES, SUMMARY_PAGE, type Scenario } from './demo.fixtures';

const rules = (rows = inventoryRows()) => groupRules(parseRows(rows).instances);
const find = (list: Rule[], name: string) => list.find((rule) => rule.name === name)!;
const here = { origin: 'https://pega.example.com', pathname: '/prweb/PRAuth/app/motor-claims/claims/MIC-1' };

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
  clearSummaryCache();
});

describe('summaries from data', () => {
  test('turns rule names into words, dropping prefixes and the app suffix found in the data', () => {
    const suffixes = commonSuffixes(['A_X_MIC', 'B_Y_MIC', 'C_Z_MIC', 'D_W_ABC'].map((name) => ({ name }) as Rule));
    expect([...suffixes]).toEqual(['mic']);
    expect(readableName('ACT_DetermineApprover_MIC', suffixes)).toBe('Determine approver');
    expect(readableName('DT_CalculateFraudRisk_MIC', suffixes)).toBe('Calculate fraud risk');
    expect(readableName('pyCaseSummary')).toBe('Case summary');
    expect(readableName('D_PolicyDetails')).toBe('Policy details');
    expect(readableName('ClaimSummaryS5')).toBe('Claim summary s 5');
    expect(readableName('_')).toBe('_');
  });

  test('makes labels singular', () => {
    expect(['Flow actions', 'Properties', 'Classes', 'Correspondence', 'Decision data', 'Views'].map(singular)).toEqual(
      ['Flow action', 'Property', 'Class', 'Correspondence', 'Decision data', 'View'],
    );
  });

  test('explains every rule type, with a fallback for unknown ones', () => {
    expect(purposeOf('Rule-Obj-Activity')).toMatch(/server-side steps/);
    expect(purposeOf('Rule-Something-New')).toBe('A something new rule (Rule-Something-New).');
  });

  test('summarises the case type from its stages and rules', () => {
    const architecture = buildArchitecture(rules(), CASE_CLASS, true);
    const text = caseSummary(architecture, readStages(STAGES, 'PRIM7'), 'Motor Insurance Claim', {
      label: 'Motor Insurance Claim Processing',
      name: 'MotorIns',
      version: '01.01.01',
    }).join(' ');
    expect(text).toContain('Motor Insurance Claim is a case type in class ' + CASE_CLASS);
    expect(text).toContain('version 01.01.01');
    expect(text).toContain('5 stages: Claim Registration → Policy Verification → Damage Assessment');
    expect(text).toContain('It can leave that path for Reject Case and Approval Rejection.');
    expect(text).toContain('Users work through 7 flows, 6 flow actions and 8 views.');
    expect(text).toContain('Automation uses 1 activity and 1 genai connect.');
    expect(text).toContain('2 rules have more than one instance');
  });

  test('explains when stages are missing', () => {
    const architecture = buildArchitecture(rules(), CASE_CLASS, false);
    expect(caseSummary(architecture, [], '', { label: '', name: '', version: '' }).join(' ')).toContain(
      'Stages are shown when the widget is placed on a case',
    );
  });

  test('summarises a rule with its stage, its twins, its description and its instances', () => {
    const all = rules(inventoryRows(true));
    const stages = readStages(STAGES, '');
    expect(ruleSummary(find(all, 'PolicyVerification_Flow'), all, stages).join(' ')).toContain(
      'matches the Policy Verification stage',
    );
    expect(ruleSummary(find(all, 'AssessDamage'), all, stages).join(' ')).toMatch(/shares its name with view/);
    const activity = ruleSummary(find(all, 'act_sendclaimnotification_mic'), all, stages).join(' ');
    expect(activity).toContain('Activity “Sendclaimnotification mic”');
    expect(activity).toContain('Pega description: Sends the claim status email to the claimant.');
    expect(activity).toContain('There are 2 instances');
  });
});

describe('open', () => {
  const rule = (key = 'RULE-OBJ-ACTIVITY X A #20260101T000000.000 GMT') =>
    ({ name: 'A', type: 'Rule-Obj-Activity', owner: 'X', versions: [{ insKey: key }] }) as unknown as Rule;

  test('finds the application path', () => {
    expect(appPath(here.pathname)).toBe('/prweb/PRAuth/app/motor-claims');
    expect(appPath('/iframe.html')).toBe('');
  });

  test('builds same-server links only', () => {
    expect(buildOpenUrl(DEFAULT_OPEN_TEMPLATE, rule(), here)).toBe(
      'https://pega.example.com/prweb/PRAuth/app/motor-claims/!CaseTypeExplorer?portal=Developer',
    );
    expect(buildOpenUrl('{app}/x?key={key}&n={name}', rule(), here)).toBe(
      'https://pega.example.com/prweb/PRAuth/app/motor-claims/x?key=RULE-OBJ-ACTIVITY%20X%20A%20%2320260101T000000.000%20GMT&n=A',
    );
    expect(buildOpenUrl('https://evil.example.com/{name}', rule(), here)).toBe('');
    expect(buildOpenUrl('javascript:alert(1)', rule(), here)).toBe('');
    expect(buildOpenUrl('//evil.example.com/x', rule(), here)).toBe('');
    expect(buildOpenUrl('{app}/x', rule(), { ...here, pathname: '/' })).toBe('');
    expect(buildOpenUrl('{app}/x?key={key}', rule(''), here)).toBe('');
  });

  test('reports a blocked pop-up and copies the name', async () => {
    const writeText = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    jest.spyOn(window, 'open').mockReturnValue(null);
    window.history.pushState({}, '', '/prweb/PRAuth/app/motor-claims/claims');
    await expect(openRule(rule(), DEFAULT_OPEN_TEMPLATE)).resolves.toEqual({
      status: 'blocked',
      copied: true,
      direct: false,
    });
    expect(writeText).toHaveBeenCalledWith('A');
    window.history.pushState({}, '', '/');
  });
});

describe('AI summary data page', () => {
  test('reads Summary from a page or a list', () => {
    expect(summaryFrom({ Summary: ' Text ' })).toBe('Text');
    expect(summaryFrom({ data: { Summary: 'A' } })).toBe('A');
    expect(summaryFrom({ pxResults: [{ Summary: 'B' }] })).toBe('B');
    expect(summaryFrom({ nothing: 1 })).toBe('');
  });

  test('asks once per rule, keeps the answer, and forgets failures', async () => {
    const { calls } = installPCore({ summary: { text: 'It routes the claim.' } });
    await expect(loadAiSummary(SUMMARY_PAGE, 'ctx', 'K1')).resolves.toBe('It routes the claim.');
    await loadAiSummary(SUMMARY_PAGE, 'ctx', 'K1');
    expect(calls.getPageDataAsync).toEqual([[SUMMARY_PAGE, 'ctx', { RuleKey: 'K1' }]]);

    installPCore({ summary: { status: 403 } });
    await expect(loadAiSummary(SUMMARY_PAGE, 'ctx', 'K2')).rejects.toThrow('You do not have access to the summary.');
    const second = installPCore({ summary: { text: 'Now it works.' } });
    await expect(loadAiSummary(SUMMARY_PAGE, 'ctx', 'K2')).resolves.toBe('Now it works.');
    expect(second.calls.getPageDataAsync).toHaveLength(1);
  });

  test('reports an empty answer and a timeout', async () => {
    installPCore({ summary: { text: '' } });
    await expect(loadAiSummary(SUMMARY_PAGE, 'ctx', 'K3')).rejects.toThrow('returned no Summary text');
    installPCore({ delayMs: 200 });
    await expect(loadAiSummary(SUMMARY_PAGE, 'ctx', 'K4', 20)).rejects.toThrow('No summary after');
    expect(AI_TIMEOUT_MS).toBe(60000);
  });
});

describe('widget', () => {
  function renderWidget(scenario: Scenario, props: Partial<Parameters<typeof CaseTypeExplorer>[0]> = {}) {
    const { getPConnect, calls } = installPCore(scenario);
    return { ...render(<CaseTypeExplorer getPConnect={getPConnect} {...props} />), calls };
  }
  const panel = () => screen.getByRole('region', { name: /details/i });
  const openActivity = async () => {
    fireEvent.click(await screen.findByRole('button', { name: /^Activities: 1 rule/ }));
    fireEvent.click(within(panel()).getByRole('button', { name: /act_sendclaimnotification_mic/ }));
  };

  test('shows what the case type does', async () => {
    renderWidget({ onCase: true });
    const details = await screen.findByRole('region', { name: 'Case type details' });
    expect(within(details).getByText('What this case type does')).toBeInTheDocument();
    expect(within(details).getByText(/A case moves through 5 stages/)).toBeInTheDocument();
  });

  test('a rule shows its summary and opens Infinity Studio with the name copied', async () => {
    const writeText = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    window.history.pushState({}, '', '/prweb/PRAuth/app/motor-claims/claims');
    const open = jest.spyOn(window, 'open').mockReturnValue({} as Window);
    renderWidget({ onCase: true });
    await openActivity();
    expect(within(panel()).getByText(/runs a sequence of server-side steps/)).toBeInTheDocument();

    fireEvent.click(within(panel()).getByRole('button', { name: 'Open act_sendclaimnotification_mic in Pega' }));
    expect(await within(panel()).findByRole('status')).toHaveTextContent(
      'Infinity Studio is opening in a new tab. The name “act_sendclaimnotification_mic” is copied',
    );
    expect(open).toHaveBeenCalledWith(
      `${window.location.origin}/prweb/PRAuth/app/motor-claims/!CaseTypeExplorer?portal=Developer`,
      'pega-case-type-explorer-studio',
    );
    window.history.pushState({}, '', '/');
  });

  test('Open explains itself where the Pega address is unknown, and can be hidden', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    const { unmount } = renderWidget({ onCase: true });
    await openActivity();
    fireEvent.click(within(panel()).getByRole('button', { name: /^Open / }));
    expect(await within(panel()).findByRole('status')).toHaveTextContent(
      'Open is not available here because the Pega application address is unknown. Search the studio for',
    );
    unmount();

    renderWidget({ onCase: true }, { openRuleUrl: 'none' });
    await openActivity();
    expect(within(panel()).queryByRole('button', { name: /^Open / })).toBeNull();
    expect(within(panel()).getByRole('button', { name: 'Copy name' })).toBeInTheDocument();
  });

  test('shows the AI summary when a summary data page is set, and recovers from a failure', async () => {
    const { calls } = renderWidget({ onCase: true, summary: { status: 500 } }, { summaryPage: SUMMARY_PAGE });
    await openActivity();
    expect(await within(panel()).findByText('The server failed while reading the summary.')).toBeInTheDocument();

    installPCore({ onCase: true, summary: { text: 'Sends the claim email.' } });
    fireEvent.click(within(panel()).getByRole('button', { name: 'Try again' }));
    expect(await within(panel()).findByText('Sends the claim email.')).toBeInTheDocument();
    expect(within(panel()).getByText(/Generated by AI/)).toBeInTheDocument();
    expect(calls.getPageDataAsync.some((args) => args[0] === SUMMARY_PAGE)).toBe(true);
  });

  test('no AI request is made without a summary page', async () => {
    const { calls } = renderWidget({ onCase: true });
    await openActivity();
    await waitFor(() => expect(within(panel()).getByText('Summary')).toBeInTheDocument());
    expect(calls.getPageDataAsync).toHaveLength(0);
  });
});

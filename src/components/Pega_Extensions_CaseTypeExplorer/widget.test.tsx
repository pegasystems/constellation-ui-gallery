import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { CaseTypeExplorer } from './index';
import { CASE_CLASS, installPCore, inventoryRows, type Scenario } from './demo.fixtures';

function renderWidget(scenario: Scenario, props: Partial<Parameters<typeof CaseTypeExplorer>[0]> = {}) {
  const { getPConnect, calls } = installPCore(scenario);
  const view = render(<CaseTypeExplorer getPConnect={getPConnect} {...props} />);
  return { ...view, calls };
}

const diagram = () => screen.findByRole('img', { name: /^Architecture of/ });
const panel = () => screen.getByRole('region', { name: /details|search results/i });

afterEach(() => jest.restoreAllMocks());

test('draws the application version, the lifecycle and the layers on a case', async () => {
  const { calls } = renderWidget({ onCase: true });
  const diagram = await screen.findByRole('img', { name: 'Architecture of Motor Insurance Claim' });

  expect(calls.getData[0]).toEqual(['D_CaseTypeExplorer', {}, 'app/primary_1']);
  expect(within(diagram).getByText('Motor Insurance Claim Processing')).toBeInTheDocument();
  expect(within(diagram).getByText('MotorIns · v01.01.01')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'primary stage Damage Assessment, current' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'alternate stage Reject Case, future' })).toBeInTheDocument();
  for (const layer of [
    'Process',
    'Experience',
    'Communication',
    'Decisions',
    'Integration & automation',
    'Data model',
  ]) {
    expect(
      screen.getByRole('button', { name: new RegExp(`^${layer.replace('&', '\\&')} layer, \\d+ rules?$`) }),
    ).toBeInTheDocument();
  }
  // Unknown rule types are kept, in "Other rules".
  expect(screen.getByRole('button', { name: 'Declare on change: 1 rule' })).toBeInTheDocument();
  expect(within(panel()).getByText(CASE_CLASS)).toBeInTheDocument();
});

test('opens a rule type, then a rule with its version history', async () => {
  renderWidget({ onCase: true });
  fireEvent.click(await screen.findByRole('button', { name: 'When conditions: 2 rules, 3 versions' }));
  expect(within(panel()).getByRole('heading', { name: 'When conditions' })).toBeInTheDocument();

  fireEvent.click(within(panel()).getByRole('button', { name: /wr_manageremail_null_mic/ }));
  const details = panel();
  expect(within(details).getByText('2 versions · newest first')).toBeInTheDocument();
  expect(within(details).getByText(/latest/)).toBeInTheDocument();
  expect(within(details).getByText(/#20261102T101500.000 GMT/)).toBeInTheDocument();
  expect(within(details).getByText(/Add pyRuleSet, pyRuleSetVersion/)).toBeInTheDocument();
});

test('shows ruleset versions when the report returns them', async () => {
  renderWidget({ onCase: true, rows: inventoryRows(true) });
  fireEvent.click(await screen.findByRole('button', { name: 'Activities: 1 rule, 2 versions' }));
  fireEvent.click(within(panel()).getByRole('button', { name: /act_sendclaimnotification_mic/ }));
  expect(within(panel()).getByText('MotorIns 01-01-02')).toBeInTheDocument();
  expect(within(panel()).getByText('MotorIns 01-01-01')).toBeInTheDocument();
  expect(within(panel()).queryByText(/Add pyRuleSet/)).toBeNull();
});

test('a stage lists the flows named after it, labelled as a name match', async () => {
  renderWidget({ onCase: true });
  fireEvent.click(await screen.findByRole('button', { name: 'primary stage Policy Verification, completed' }));
  expect(within(panel()).getByRole('button', { name: /PolicyVerification_Flow/ })).toBeInTheDocument();
  expect(within(panel()).getByText(/Matched by name only/)).toBeInTheDocument();
});

test('search highlights matching types and lists the rules', async () => {
  renderWidget({ onCase: true });
  await diagram();
  fireEvent.change(screen.getByLabelText('Search rules'), { target: { value: 'verify' } });
  expect(within(panel()).getByRole('heading', { name: /2 rules match “verify”/ })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Views: 8 rules' })).toHaveAttribute('opacity', '1');
  expect(screen.getByRole('button', { name: 'Properties: 5 rules' })).toHaveAttribute('opacity', '0.28');
});

test('falls back to the second API when the first is rejected', async () => {
  const { calls } = renderWidget({ onCase: true, fail: { status: 422 }, failFirstOnly: true });
  await diagram();
  expect(calls.getPageDataAsync).toHaveLength(1);
  expect(screen.queryByRole('region', { name: 'Rule inventory problem' })).toBeNull();
});

test('explains an access failure, lists both attempts and retries', async () => {
  const { calls } = renderWidget({ fail: { status: 403, message: 'Denied' } });
  const alert = await screen.findByRole('region', { name: 'Rule inventory problem' });
  expect(within(alert).getByText('You do not have access to the rule inventory.')).toBeInTheDocument();
  expect(within(alert).getByText(/Data view API \(HTTP 403\): Denied/)).toBeInTheDocument();
  expect(within(alert).getByText(/Data page API \(HTTP 403\): Denied/)).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(calls.getData).toHaveLength(2));
});

test('reports an inventory with no readable rules', async () => {
  renderWidget({ rows: [{ pyClass: 'Data-Party', pyRuleName: 'x' }] });
  const alert = await screen.findByRole('region', { name: 'Rule inventory problem' });
  expect(within(alert).getByText('The rule inventory has no rules.')).toBeInTheDocument();
  expect(within(alert).getByText(/"Data-Party" is not a rule class/)).toBeInTheDocument();
});

test('warns about skipped rows and a truncated inventory', async () => {
  renderWidget({ onCase: true, truncated: true, rows: [...inventoryRows(), { pyClass: 'Rule-Obj-When' }] });
  await diagram();
  expect(screen.getByText(/returned only part of the inventory/)).toBeInTheDocument();
  expect(screen.getByText(/1 row skipped because they are not rules: no rule name/)).toBeInTheDocument();
});

test('on a page, uses the configured class and explains the empty lifecycle', async () => {
  renderWidget({}, { initialClass: 'MyOrg-MotorIns-Work' });
  await diagram();
  expect(screen.getByLabelText('Case class')).toHaveValue('MyOrg-MotorIns-Work');
  expect(screen.getByText(/Stages come from the case/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /stage/ })).toBeNull();
});

test('switches class, and to and from the table view', async () => {
  renderWidget({ onCase: true });
  await diagram();
  fireEvent.change(screen.getByLabelText('Case class'), { target: { value: 'MyOrg-MotorIns-Work' } });
  expect(screen.getByRole('button', { name: 'Classes: 1 rule' })).toBeInTheDocument();
  // Stages belong to the case class only.
  expect(screen.queryByRole('button', { name: /primary stage/ })).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Table view' }));
  expect(screen.getByRole('table', { name: 'Rules by layer and type' })).toBeInTheDocument();
  expect(screen.queryByRole('img', { name: /^Architecture of/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Diagram view' }));
  expect(await diagram()).toBeInTheDocument();
});

test('imports rule XML, keeping good files and reporting bad ones', async () => {
  const { container } = renderWidget({ fail: { status: 404 } });
  await screen.findByRole('region', { name: 'Rule inventory problem' });
  const input = container.querySelector('input[type=file]') as HTMLInputElement;
  const good = new File(
    [
      '<pagedata><pxObjClass>Rule-Obj-Flow</pxObjClass><pyClassName>Imported-Work-Case</pyClassName>' +
        '<pyFlowType>Main</pyFlowType><pyRuleSetVersion>01-01-03</pyRuleSetVersion><pyRuleSet>Imp</pyRuleSet></pagedata>',
    ],
    'good.xml',
    { type: 'text/xml' },
  );
  const bad = new File(['<'], 'bad.xml', { type: 'text/xml' });
  const empty = new File(['<root/>'], 'empty.xml', { type: 'text/xml' });
  fireEvent.change(input, { target: { files: [good, bad, empty] } });

  expect(await screen.findByText('Loaded 1 rule from 1 file.')).toBeInTheDocument();
  expect(screen.getByText('2 files could not be used.')).toBeInTheDocument();
  expect(screen.getByText('bad.xml: The file is not well-formed XML.')).toBeInTheDocument();
  expect(screen.getByText('empty.xml: no Pega rule records found.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Flows: 1 rule' })).toBeInTheDocument();
});

test('copies Mermaid, and downloads it when the clipboard is blocked', async () => {
  renderWidget({ onCase: true });
  await diagram();
  const writeText = jest.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  fireEvent.click(screen.getByRole('button', { name: 'Copy Mermaid' }));
  expect(await screen.findByText('Mermaid source copied to the clipboard.')).toBeInTheDocument();
  expect(writeText.mock.calls[0][0]).toMatch(/^flowchart TB/);

  Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
  const createObjectURL = jest.fn(() => 'blob:x');
  Object.assign(URL, { createObjectURL, revokeObjectURL: jest.fn() });
  jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  fireEvent.click(screen.getByRole('button', { name: 'Copy Mermaid' }));
  expect(await screen.findByText(/downloaded instead/)).toBeInTheDocument();
  expect(createObjectURL).toHaveBeenCalled();
});

test('the diagram can be zoomed and fitted', async () => {
  renderWidget({ onCase: true });
  await diagram();
  const level = screen.getByRole('toolbar', { name: 'Diagram zoom' });
  fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
  expect(within(level).getByText('120%')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Fit to screen' }));
  expect(within(level).getByText('100%')).toBeInTheDocument();
});

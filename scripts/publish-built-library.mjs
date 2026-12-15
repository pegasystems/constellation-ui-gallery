import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const projectRoot = resolve(import.meta.dirname, '..');
const packageConfig = JSON.parse(readFileSync(resolve(projectRoot, 'package.json'), 'utf8'));
const tasksConfig = JSON.parse(readFileSync(resolve(projectRoot, 'tasks.config.json'), 'utf8'));
const builder = resolve(projectRoot, 'node_modules/@pega/custom-dx-components/bin/index.js');
const library = packageConfig.organization + '_' + tasksConfig.component.library;
const version = tasksConfig.component.version;
const rulesetName = tasksConfig['server-config'].rulesetName;
const rulesetVersion = tasksConfig['server-config'].rulesetVersion;

if (!existsSync(builder)) {
  throw new Error('Install project dependencies before publishing: npm install');
}
if (!library || !version || !rulesetName || !rulesetVersion) {
  throw new Error('Complete the library and ruleset settings in tasks.config.json before publishing.');
}

const runBuilder = (args) => {
  const result = spawnSync(process.execPath, [builder, ...args], {
    cwd: projectRoot,
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
};

console.log('Building ' + library + '/' + version + ' before publishing.');
const prepare = spawnSync(process.execPath, [resolve(projectRoot, 'scripts/prepare-pdf-worker.mjs')], {
  cwd: projectRoot,
  stdio: 'inherit',
});
if (prepare.error) throw prepare.error;
if (prepare.status !== 0) process.exit(prepare.status || 1);
runBuilder(['buildAllComponents']);

const manifest = resolve(projectRoot, library, version, 'manifest.json');
if (!existsSync(manifest)) {
  throw new Error('Build finished without a library manifest: ' + manifest);
}

console.log('Publishing ' + library + '/' + version + ' to ' + rulesetName + ':' + rulesetVersion + '.');
runBuilder(['publishLibrary', library, version, rulesetName, rulesetVersion]);

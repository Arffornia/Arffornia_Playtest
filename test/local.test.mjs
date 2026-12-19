// `--local` light environment: the plan and the server waiter. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { plan, waitForLog, writeFile, runSteps } from '../kit/lib/local.mjs';

const PR = { repo: 'Arffornia_Mods', slug: 'Arffornia/Arffornia_Mods', n: 250, ref: 'Arffornia/Arffornia_Mods#250' };
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'playtest-'));
const tmpLog = () => path.join(tmpDir(), 'server.log');
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

function child(log, lines, { code = null } = {}) {
  const body = `require('fs').writeFileSync(${JSON.stringify(log)}, ${JSON.stringify(lines.join('\n') + '\n')});`
    + (code === null ? 'setTimeout(() => {}, 60000);' : `process.exit(${code});`);
  const c = spawn(process.execPath, ['-e', body], { stdio: 'ignore' });
  let gone = null;
  c.on('exit', (exitCode, signal) => { gone = signal ? `signal ${signal}` : `exit code ${exitCode}`; });
  return { c, exited: () => gone };
}

test('light plan never passes --args to a ModDevGradle run task', () => {
  const { steps } = plan(PR, 'light');

  const commands = steps.filter(([cmd]) => cmd === 'sh').map(([, args]) => args[1]);

  assert.ok(commands.length === 2 && commands.every((c) => !c.includes('--args')), commands.join('\n'));
});

test('light plan starts the client after the server is ready, joining it through an init script', () => {
  const { steps } = plan(PR, 'light');

  const bg = steps.filter(([, , o]) => o?.background).map(([, args, o]) => ({ name: o.background, cmd: args[1], wait: o.wait }));

  assert.deepEqual(bg.map((b) => b.name), ['server', 'client']);
  assert.ok(bg[0].wait.test('[Server thread/INFO] [minecraft/DedicatedServer]: Done (12.345s)! For help, type "help"'));
  assert.match(bg[1].cmd, /runClient --init-script \S+quickplay\.init\.gradle/);
});

test('light plan accepts the EULA and turns online mode off for the offline dev client', () => {
  const { steps } = plan(PR, 'light');

  const writes = Object.fromEntries(steps.filter(([cmd]) => cmd === 'write').map(([, [file], o]) => [path.basename(file), o]));

  assert.deepEqual([writes['eula.txt'].set, writes['server.properties'].set], [{ eula: 'true' }, { 'online-mode': 'false' }]);
});

test('waitForLog returns once the server prints Done', async () => {
  const log = tmpLog();
  const { c, exited } = child(log, ['Loading', 'Done (3.2s)! For help, type "help"']);

  await waitForLog(log, /Done \(\d/, { exited, timeoutMs: 10000, everyMs: 50 });

  c.kill();
});

test('waitForLog stops when the server dies, with the last 30 lines of its log', async () => {
  const log = tmpLog();
  const lines = Array.from({ length: 40 }, (_, i) => `line ${i}`).concat('Error: Could not find main class or main method. Given main class: nogui');
  const { exited } = child(log, lines, { code: 1 });

  const err = await waitForLog(log, /Done \(\d/, { exited, timeoutMs: 10000, everyMs: 50, name: 'server' }).catch((e) => e);

  assert.match(err.message, /the server stopped \(exit code 1\)[\s\S]*line 11\n[\s\S]*Given main class: nogui$/);
  assert.doesNotMatch(err.message, /line 10\n/);
});

test('waitForLog times out with a clear message while the server hangs', async () => {
  const log = tmpLog();
  const { c, exited } = child(log, ['Preparing spawn area']);
  while (!fs.existsSync(log)) await new Promise((s) => setTimeout(s, 20));

  const err = await waitForLog(log, /Done \(\d/, { exited, timeoutMs: 1000, everyMs: 50, name: 'server' }).catch((e) => e);

  c.kill();
  assert.match(err.message, /the server was not ready after 1 s[\s\S]*Preparing spawn area/);
});

test('writeFile fixes a stale eula=false left by an earlier run', () => {
  const file = path.join(tmpDir(), 'eula.txt');
  fs.writeFileSync(file, '#By changing the setting below to TRUE\neula=false\n');

  writeFile(file, { content: 'eula=true\n', set: { eula: 'true' } });

  assert.equal(fs.readFileSync(file, 'utf8'), '#By changing the setting below to TRUE\neula=true\n');
});

test('writeFile appends a missing key and keeps the other settings', () => {
  const file = path.join(tmpDir(), 'options.txt');
  fs.writeFileSync(file, 'version:3955\nlang:fr_fr');

  writeFile(file, { content: '', set: { onboardAccessibility: 'false' }, sep: ':' });

  assert.equal(fs.readFileSync(file, 'utf8'), 'version:3955\nlang:fr_fr\nonboardAccessibility:false\n');
});

const quiet = { log: () => {}, progress: () => {}, everyMs: 50 };
const bg = (name, script, logDir, wait) => ['sh', ['-c', script], { background: name, logDir, wait, timeoutMin: 1 }];

test('runSteps stops with the log tail when the server dies, and never starts the client', async () => {
  const dir = tmpDir();
  const steps = [
    bg('server', 'echo "Could not find main class or main method. Given main class: nogui"; exit 1', dir, /Done \(\d/),
    bg('client', 'echo started', dir),
  ];

  const err = await runSteps(steps, quiet).catch((e) => e);

  assert.match(err.message, /the server stopped \(exit code 1\)[\s\S]*server\.log:\nCould not find main class/);
  assert.equal(fs.existsSync(path.join(dir, 'client.log')), false);
});

test('runSteps stops the server when the client dies before joining', async () => {
  const dir = tmpDir();
  const steps = [
    bg('server', `echo $$ > ${dir}/server.pid; echo "Done (1.0s)!"; exec sleep 60`, dir, /Done \(\d/),
    bg('client', 'echo "BUILD FAILED"; exit 1', dir, /Connecting to localhost/),
  ];

  const err = await runSteps(steps, quiet).catch((e) => e);
  await new Promise((s) => setTimeout(s, 200));

  assert.match(err.message, /the client stopped \(exit code 1\)[\s\S]*client\.log:\nBUILD FAILED/);
  assert.equal(alive(Number(fs.readFileSync(path.join(dir, 'server.pid'), 'utf8'))), false);
});

test('runSteps returns the pids once the server is up and the client joins', async () => {
  const dir = tmpDir();
  const steps = [
    bg('server', 'echo "Done (1.0s)!"; sleep 60', dir, /Done \(\d/),
    bg('client', 'echo "Connecting to localhost, 25565"; sleep 60', dir, /Connecting to localhost/),
  ];

  const pids = await runSteps(steps, quiet);

  const running = pids.map(alive);
  pids.forEach((pid) => process.kill(-pid));
  assert.deepEqual(running, [true, true]);
});

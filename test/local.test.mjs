// `--local` light environment: the plan and the server waiter. Run: npm test
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { plan, opsInit, offlineUuid, clientReport, HOST_GL, glRenderer, waitForLog, writeFile, runSteps, setToml, apiEnv, apiReady, newApiCredentials, startApi, downLocal, upLocal, watchClient, API_BASE } from '../kit/lib/local.mjs';
import { parseArgs } from '../kit/playtest.mjs';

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

  const { pids } = await runSteps(steps, quiet);

  const running = pids.map(alive);
  pids.forEach((pid) => process.kill(-pid));
  assert.deepEqual(running, [true, true]);
});

test('light plan starts the website API before the server, then the client', () => {
  const { steps } = plan(PR, 'light');

  const order = steps.filter(([cmd, , o]) => cmd === 'api' || o?.background).map(([cmd, , o]) => o?.background || cmd);

  assert.deepEqual(order, ['api', 'server', 'client']);
});

test('light plan with --no-api starts no website API', () => {
  const { steps } = plan(PR, 'light', { api: false });

  assert.equal(steps.some(([cmd]) => cmd === 'api'), false);
});

test('setToml points an existing NeoForge config at the local API and keeps its comments', () => {
  const file = path.join(tmpDir(), 'arffornia-common.toml');
  fs.writeFileSync(file, '[rewards]\n\tallowedRankGroups = []\n\n#Configuration for the Arffornia API connection\n[api]\n\t#The base URL for the Arffornia API.\n\tbaseUrl = "https://arffornia.com/api"\n');

  setToml(file, 'api', { baseUrl: API_BASE });

  assert.equal(fs.readFileSync(file, 'utf8'), '[rewards]\n\tallowedRankGroups = []\n\n#Configuration for the Arffornia API connection\n[api]\n\t#The base URL for the Arffornia API.\n\tbaseUrl = "http://127.0.0.1:8000/api"\n');
});

test('setToml writes the service account into a fresh run, readable by its owner only', () => {
  const file = path.join(tmpDir(), 'config', 'arffornia-server.toml');

  setToml(file, 'api', { clientId: 'id', clientSecret: 's"x' });

  assert.deepEqual([fs.readFileSync(file, 'utf8'), fs.statSync(file).mode & 0o777], ['[api]\n\tclientId = "id"\n\tclientSecret = "s\\"x"\n', 0o600]);
});

test('setToml adds a missing key under its table instead of a second table', () => {
  const file = path.join(tmpDir(), 'arffornia-server.toml');
  fs.writeFileSync(file, '[api]\n\tclientId = ""\n\n[admin]\n\tallowAccountReset = "false"\n');

  setToml(file, 'api', { clientId: 'id', clientSecret: 'secret' });

  assert.equal(fs.readFileSync(file, 'utf8'), '[api]\n\tclientSecret = "secret"\n\tclientId = "id"\n\n[admin]\n\tallowAccountReset = "false"\n');
});

test('each run gets a new service account in the API env file', () => {
  const [a, b] = [newApiCredentials(), newApiCredentials()];

  const env = apiEnv(a);

  assert.ok(a.clientSecret !== b.clientSecret && a.clientId !== b.clientId);
  assert.match(env, new RegExp(`^SVC_ACCOUNT_MINECRAFT_CLIENT_ID=${a.clientId}$[\\s\\S]*^SVC_ACCOUNT_MINECRAFT_CLIENT_SECRET=${a.clientSecret}$`, 'm'));
});

test('apiReady needs both the service token and the progression model', async () => {
  const creds = { clientId: 'id', clientSecret: 'secret' };
  const fake = (token, model) => async (url) => ({ status: url.endsWith('/auth/token/svc') ? token : model });

  const results = await Promise.all([fake(200, 200), fake(401, 200), fake(200, 500)].map((f) => apiReady(API_BASE, creds, f)));

  assert.deepEqual(results, [true, false, false]);
});

test('runSteps stops the website API when the server fails after it started', async () => {
  const dir = tmpDir();
  const calls = [];
  const api = { start: async () => calls.push('start'), stop: () => calls.push('stop') };
  const steps = [['api', ['compose.yaml'], {}], bg('server', 'exit 1', dir, /Done \(\d/)];

  await runSteps(steps, { ...quiet, api }).catch(() => {});

  assert.deepEqual(calls, ['start', 'stop']);
});

// A docker compose stand-in: records the subcommands and answers `ps` with the given container states.
function fakeCompose({ ps = 'db running\napp running\nweb running\n' } = {}) {
  const calls = [];
  const run = (args) => { const sub = args.find((a) => ['down', 'pull', 'up', 'ps', 'logs'].includes(a)); calls.push(sub); return sub === 'ps' ? ps : sub === 'logs' ? 'SQLSTATE[23505]: Unique violation' : ''; };
  return { calls, run };
}
const okFetch = async () => ({ status: 200 });
const apiOpts = (dir) => ({ runDir: path.join(dir, 'run'), envFile: path.join(dir, 'home', 'api.env'), timeoutMin: 1 });

test('startApi writes the API URL and a working service account into the run config, after clearing an old stack', async () => {
  const dir = tmpDir();
  const { calls, run } = fakeCompose();
  let sent;
  const fetchImpl = async (url, init) => { if (init?.body) sent = JSON.parse(init.body); return { status: 200 }; };

  await startApi(apiOpts(dir), { ...quiet, run, fetchImpl });

  const server = fs.readFileSync(path.join(dir, 'run', 'config', 'arffornia-server.toml'), 'utf8');
  const common = fs.readFileSync(path.join(dir, 'run', 'config', 'arffornia-common.toml'), 'utf8');
  assert.deepEqual(
    { calls: calls.slice(0, 3), common, server, configMode: fs.statSync(path.join(dir, 'run', 'config')).mode & 0o777 },
    { calls: ['down', 'pull', 'up'], common: `[api]\n\tbaseUrl = "${API_BASE}"\n`, server: `[api]\n\tclientId = "${sent.client_id}"\n\tclientSecret = "${sent.client_secret}"\n`, configMode: 0o700 },
  );
});

test('startApi never prints the service account secret', async () => {
  const dir = tmpDir();
  const out = [];
  const record = (t) => out.push(String(t));

  await startApi(apiOpts(dir), { log: record, progress: record, everyMs: 10, run: fakeCompose().run, fetchImpl: okFetch });

  const secret = /clientSecret = "(.+)"/.exec(fs.readFileSync(path.join(dir, 'run', 'config', 'arffornia-server.toml'), 'utf8'))[1];
  assert.equal(out.join('\n').includes(secret), false);
});

test('startApi stops the stack and shows the app log when the app container exits', async () => {
  const dir = tmpDir();
  const { calls, run } = fakeCompose({ ps: 'db running\napp exited (1)\n' });

  const err = await startApi(apiOpts(dir), { ...quiet, run, fetchImpl: async () => ({ status: 502 }) }).catch((e) => e);

  assert.match(err.message, /stopped \(app exited\)[\s\S]*Unique violation/);
  assert.equal(calls.at(-1), 'down');
});

test('startApi still starts on the local images when the pull fails offline', async () => {
  const dir = tmpDir();
  const { calls, run } = fakeCompose();
  const offline = (args) => { if (args.includes('pull')) throw Object.assign(new Error('pull'), { stderr: 'dial tcp: no such host' }); return run(args); };

  await startApi(apiOpts(dir), { ...quiet, run: offline, fetchImpl: okFetch });

  assert.ok(calls.includes('up'));
});

test('down --local stops the website API the light run started', () => {
  const lockFile = path.join(tmpDir(), 'env.lock.json');
  fs.writeFileSync(lockFile, JSON.stringify({ pr: PR.ref, kind: 'light', wt: '/tmp/wt', pids: [], api: true }));
  let stopped = 0;

  downLocal(() => {}, { lockFile, stop: () => { stopped++; } });

  assert.deepEqual([stopped, fs.existsSync(lockFile)], [1, false]);
});

test('--no-api on the command line reaches the plan and keeps the PR ref', async () => {
  const { pos, opts } = parseArgs(['up', '--local', '--no-api', PR.ref, '--dry-run']);

  const { steps } = await upLocal(PR, opts, () => {});

  assert.deepEqual([pos, steps.some(([cmd]) => cmd === 'api')], [['up', PR.ref], false]);
});

test('closing the client stops the server and the website API, frees the lock and says so', async () => {
  const dir = tmpDir();
  const server = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });
  const client = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });
  const lockFile = path.join(dir, 'env.lock.json');
  fs.writeFileSync(lockFile, JSON.stringify({ pids: [server.pid, client.pid], api: true }));
  const out = [];
  let stopped = 0;
  const watching = watchClient({ clientPid: client.pid, serverPid: server.pid, api: true, lockFile }, { log: (l) => out.push(l), everyMs: 20, stop: () => { stopped++; } });

  process.kill(client.pid);
  await new Promise((s) => client.on('exit', s));
  await watching;
  await new Promise((s) => setTimeout(s, 100));

  assert.deepEqual([alive(server.pid), stopped, fs.existsSync(lockFile), /client closed: stopped the server and the website API/.test(out.join())], [false, 1, false, true]);
});

test('the detached watcher stops the server once the client closes, and leaves another environment\'s lock alone', async () => {
  const dir = tmpDir();
  const server = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });
  const client = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });
  const lockFile = path.join(dir, 'env.lock.json');
  fs.writeFileSync(lockFile, JSON.stringify({ pids: [1, 2] }));
  const watcher = spawn(process.execPath, [new URL('../kit/lib/watch.mjs', import.meta.url).pathname, JSON.stringify({ clientPid: client.pid, serverPid: server.pid, api: false, lockFile })], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  watcher.stdout.on('data', (d) => { out += d; });
  await new Promise((s) => setTimeout(s, 300));

  process.kill(client.pid);
  await new Promise((s) => watcher.on('exit', s));
  await new Promise((s) => setTimeout(s, 100));

  assert.deepEqual([alive(server.pid), fs.existsSync(lockFile), /client closed: stopped the server\./.test(out)], [false, true, true]);
});

const bgCommands = (steps) => Object.fromEntries(steps.filter(([, , o]) => o?.background).map(([, args, o]) => [o.background, args[1]]));

test('light plan runs the client on the host GPU and leaves the server alone', () => {
  const { steps } = plan(PR, 'light');

  const { server, client } = bgCommands(steps);

  assert.deepEqual([client.includes(HOST_GL), server.includes(HOST_GL)], [true, false]);
});

test('light plan with --software-gl keeps the dev shell software rendering for the client', () => {
  const { steps } = plan(PR, 'light', { softwareGl: true });

  const { client } = bgCommands(steps);

  assert.equal(client.includes(HOST_GL), false);
});

test('the host GPU prelude drops the forced software GL and keeps the dev shell libraries after the host driver', () => {
  const env = { PATH: process.env.PATH, LIBGL_ALWAYS_SOFTWARE: '1', __GLX_VENDOR_LIBRARY_NAME: 'mesa', LIBGL_DRIVERS_PATH: '/nix/store/x-mesa/lib/dri', LD_LIBRARY_PATH: '/nix/store/x-libglvnd/lib:/nix/store/x-glfw/lib' };
  const host = ['/run/opengl-driver/lib', '/run/opengl-driver-32/lib'].filter((d) => fs.existsSync(d));

  const out = execFileSync('sh', ['-c', `${HOST_GL}echo "$LIBGL_ALWAYS_SOFTWARE|$__GLX_VENDOR_LIBRARY_NAME|$LIBGL_DRIVERS_PATH|$LD_LIBRARY_PATH"`], { env }).toString().trim();

  assert.equal(out, `|||${[...host, env.LD_LIBRARY_PATH].join(':')}`);
});

test('glRenderer reads the GPU from the early window line and flags software rendering', () => {
  const nvidia = '[16:15:50] [pool-2-thread-1/INFO] [EARLYDISPLAY/]: GL info: NVIDIA GeForce RTX 5080/PCIe/SSE2 GL version 4.6.0 NVIDIA 595.112.07, NVIDIA Corporation';
  const mesa = '[16:15:50] [pool-2-thread-1/INFO] [EARLYDISPLAY/]: GL info: llvmpipe (LLVM 21.1.8, 256 bits) GL version 4.6 (Core Profile) Mesa 26.1.8, Mesa';

  const seen = [glRenderer(nvidia), glRenderer(mesa), glRenderer('Setting user: Dev')];

  assert.deepEqual(seen, [{ renderer: 'NVIDIA GeForce RTX 5080', software: false }, { renderer: 'llvmpipe (LLVM 21.1.8, 256 bits)', software: true }, null]);
});

const written = (steps, name) => steps.find(([cmd, [file]]) => cmd === 'write' && file.endsWith(name))[2].content;

test('light plan gives the server only the ops init script, never the client-only WebGUI', () => {
  const { steps } = plan(PR, 'light');

  const { server, client } = bgCommands(steps);

  assert.deepEqual([/runServer --init-script \S+ops\.init\.gradle$/.test(server.split("'")[1]), /runClient --init-script \S+quickplay\.init\.gradle/.test(client), written(steps, 'ops.init.gradle').includes('webgui')], [true, true, false]);
});

test('--no-op on the command line removes the player from ops.json instead of adding it', async () => {
  const { opts } = parseArgs(['up', '--local', '--no-op', '--software-gl', PR.ref, '--dry-run']);

  const { steps } = await upLocal(PR, opts, () => {});

  const script = written(steps, 'ops.init.gradle');
  assert.deepEqual([script.includes('ops.json'), script.includes('level: 4'), bgCommands(steps).client.includes(HOST_GL)], [true, false, false]);
});

test('offlineUuid gives the UUID an offline-mode server gives the Mods dev player', () => {
  assert.equal(offlineUuid('The_Gost_sniper'), '2e37710b-badc-3da5-9394-c457da548c14');
});

const CLIENT_LOG = '[16:22:32] [pool-2-thread-1/INFO] [EARLYDISPLAY/]: GL info: NVIDIA GeForce RTX 5080/PCIe/SSE2 GL version 4.6.0 NVIDIA 595.112.07, NVIDIA Corporation\n[16:22:37] [Render thread/INFO] [minecraft/Minecraft]: Setting user: The_Gost_sniper\n';
const OPS = JSON.stringify([{ uuid: '2e37710b-badc-3da5-9394-c457da548c14', name: 'The_Gost_sniper', level: 4, bypassesPlayerLimit: false }]);

test('clientReport names the GPU and confirms the player is op', () => {
  assert.deepEqual(clientReport(CLIENT_LOG, OPS), ['GPU: NVIDIA GeForce RTX 5080', 'operator: The_Gost_sniper (level 4)']);
});

test('clientReport warns loudly when the client still renders in software', () => {
  const log = CLIENT_LOG.replace('NVIDIA GeForce RTX 5080/PCIe/SSE2 GL version 4.6.0', 'llvmpipe (LLVM 21.1.8, 256 bits) GL version 4.6');

  const [gpu] = clientReport(log, OPS);

  assert.match(gpu, /WARNING: the client renders in SOFTWARE \(llvmpipe .*The host GPU driver was not picked up/);
});

test('clientReport warns when ops.json does not op the player who really joins', () => {
  const report = clientReport(CLIENT_LOG, JSON.stringify([{ uuid: '2e37710b-badc-3da5-9394-c457da548c14', name: 'Dev', level: 4 }]));

  assert.match(report[1], /WARNING: The_Gost_sniper is not a server operator/);
});

test('clientReport says nothing about operators with --no-op', () => {
  assert.deepEqual(clientReport(CLIENT_LOG, '', { op: false }), ['GPU: NVIDIA GeForce RTX 5080']);
});

test('light plan gives both runs the pack mods the shipped tutorials need, at the PR build.gradle version', () => {
  const { steps } = plan(PR, 'light');

  const scripts = [written(steps, 'ops.init.gradle'), written(steps, 'quickplay.init.gradle')];

  assert.deepEqual(scripts.map((s) => s.includes("it.name in ['create-328085']") && s.includes("dependencies.add('runtimeOnly'")), [true, true]);
});

// `--local`: the environment on this machine, for when the cluster is off (spec 016, D14).
//
// - light: the mod PR alone (NeoForge dev server + a client that joins it), ~4 GB RAM, plus the website API on
//   staging seed data (~0.75 GB, Docker) so the graph, shop and progression work; --no-api skips it. The player is
//   a server operator (--no-op: not) and the client renders on the host GPU (--software-gl: the dev shell's llvmpipe);
// - full: the pack at a Provisioning PR, in the production server image (Docker), ~12 GB;
// - web: the website PR with its docker compose dev stack.
// One local environment at a time (Brian's resource rule): the lock file enforces it.
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const HOME = process.env.ARF_PLAYTEST_HOME || path.join(os.homedir(), '.arffornia-playtest');
const LOCK = path.join(HOME, 'env.lock.json');
export const DEMO_LOCK = path.join(HOME, 'demo', 'running.json');
// Where the repositories are cloned (one folder per repo) and where PR worktrees go.
const REPOS = process.env.ARF_REPOS || path.join(os.homedir(), 'arffornia');
const WT = process.env.ARF_WORKTREES || path.join(REPOS, 'wt');

// The website API of the light environment (kit/local-api/compose.yaml) answers where the mod looks by default.
export const API_COMPOSE = fileURLToPath(new URL('../local-api/compose.yaml', import.meta.url));
export const API_PROJECT = 'arf-playtest-api';
export const API_BASE = 'http://127.0.0.1:8000/api';
// The first run pulls the website, nginx and Postgres images.
const API_TIMEOUT_MIN = Number(process.env.ARF_PLAYTEST_API_TIMEOUT_MIN) || 10;

const SERVER_READY = /Done \(\d/;
const CLIENT_JOINING = /Connecting to localhost/;
const SERVER_TIMEOUT_MIN = Number(process.env.ARF_PLAYTEST_SERVER_TIMEOUT_MIN) || 25;
// The client's first run downloads the game assets the server never needs.
const CLIENT_TIMEOUT_MIN = Number(process.env.ARF_PLAYTEST_CLIENT_TIMEOUT_MIN) || 20;
// Pack mods the mod declares optional and compileOnly but whose content the shipped tutorials need: without Create the
// tour's sandbox milestone (create:andesite_alloy) and its unlock (create:hand_crank) do not load. Both runs get them at
// runtime, at the version the PR's build.gradle names; a PR that does not name them gets nothing.
export const TUTORIAL_PACK_MODS = ['create-328085'];
const packModsBlock = `  afterEvaluate {
    configurations.findByName('compileOnly')?.dependencies?.findAll { it.name in [${TUTORIAL_PACK_MODS.map((m) => `'${m}'`).join(', ')}] }?.each {
      dependencies.add('runtimeOnly', "\${it.group}:\${it.name}:\${it.version}")
    }
  }
`;

// The mod declares WebGUI compileOnly (the pack provides it) but refuses to load without it: the client run gets
// the same artifact at runtime, at the version the PR's build.gradle names. Never the server's: WebGUI is client-only
// and the production server does not have it. A client run with no --username gets "Dev", so ops.json can name it.
export const QUICK_PLAY_INIT = `// Written by playtest up --local: the dev client joins the local server (Quick Play, 1.20+).
rootProject {
  plugins.withId('net.neoforged.moddev') {
    neoForge.runs.matching { it.name == 'client' }.configureEach {
      programArguments.addAll('--quickPlayMultiplayer', 'localhost:25565')
    }
  }
${packModsBlock}  afterEvaluate {
    configurations.findByName('compileOnly')?.dependencies?.findAll { it.name == 'webgui' }?.each {
      dependencies.add('runtimeOnly', "\${it.group}:\${it.name}:\${it.version}")
    }
    def client = extensions.findByName('neoForge')?.runs?.findByName('client')
    if (client != null && !client.programArguments.get().any { it == '--username' || it.startsWith('--username=') }) {
      client.programArguments.add('--username=Dev')
    }
  }
}
`;

// Passed to the server run only: adds (op) or removes (--no-op) the client's player in the server's ops.json, so a
// reused worktree never keeps an earlier run's choice. With online-mode=false the server ignores the client's --uuid
// and derives the offline UUID from the name, as offlineUuid() does.
export const opsInit = ({ op = true } = {}) => `// Written by playtest up --local: ${op ? 'the player of the client run is a server operator' : 'the player of the client run is not an operator'}.
rootProject {
${packModsBlock}  afterEvaluate {
    def runs = extensions.findByName('neoForge')?.runs
    def client = runs?.findByName('client')
    def server = runs?.findByName('server')
    if (client == null || server == null) return
    def args = client.programArguments.get()
    def i = args.findIndexOf { it == '--username' || it.startsWith('--username=') }
    def name = i < 0 ? 'Dev' : (args[i] == '--username' ? args[i + 1] : args[i].substring('--username='.length()))
    def file = new File(server.gameDirectory.get().asFile, 'ops.json')
    def list = []
    if (file.exists()) {
      try {
        def parsed = new groovy.json.JsonSlurper().parse(file)
        if (parsed instanceof List) list = parsed.findAll { it instanceof Map && it.name != name }
      } catch (e) {
        println "playtest: \${file} was not valid JSON, rewriting it (\${e.message})"
      }
    }${op ? `
    def uuid = UUID.nameUUIDFromBytes("OfflinePlayer:\${name}".getBytes('UTF-8')).toString()
    list << [uuid: uuid, name: name, level: 4, bypassesPlayerLimit: false]` : ''}
    file.parentFile.mkdirs()
    file.text = groovy.json.JsonOutput.prettyPrint(groovy.json.JsonOutput.toJson(list))
    println "playtest: \${name} is ${op ? 'a server operator, level 4' : 'not a server operator'}"
  }
}
`;

// The UUID a server in offline mode gives a player: UUID.nameUUIDFromBytes("OfflinePlayer:" + name), a version 3 UUID.
export function offlineUuid(name) {
  const h = crypto.createHash('md5').update(`OfflinePlayer:${name}`, 'utf8').digest();
  h[6] = (h[6] & 0x0f) | 0x30;
  h[8] = (h[8] & 0x3f) | 0x80;
  const x = h.toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

// The mod's dev shell forces llvmpipe (agents render headless under xvfb), which is unplayable on a real screen.
// The interactive client drops those variables and puts the host driver first (NixOS keeps it in
// /run/opengl-driver), after the dev shell has set them; the shell's GLFW/LWJGL libraries stay on the path.
export const HOST_GL = 'unset LIBGL_ALWAYS_SOFTWARE __GLX_VENDOR_LIBRARY_NAME LIBGL_DRIVERS_PATH; '
  + 'for d in /run/opengl-driver-32/lib /run/opengl-driver/lib; do [ -d "$d" ] && LD_LIBRARY_PATH="$d${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"; done; export LD_LIBRARY_PATH; ';

// The renderer NeoForge's early window prints, e.g. "GL info: NVIDIA GeForce RTX 5080/PCIe/SSE2 GL version 4.6.0 ...".
export function glRenderer(logText) {
  const m = /GL info: (.+?) GL version/.exec(logText);
  if (!m) return null;
  const renderer = m[1].replace(/\/PCIe\/SSE2$/, '');
  return { renderer, software: /llvmpipe|softpipe|swrast|Software Rasterizer/i.test(renderer) };
}

// What the light client really got, from its log once it is joining: the renderer and whether its player is op.
export function clientReport(clientLog, opsText, { op = true, softwareGl = false } = {}) {
  const lines = [];
  const gl = glRenderer(clientLog);
  if (!gl) lines.push('GPU: unknown (no "GL info" line in the client log)');
  else if (gl.software) lines.push(`\n!!! WARNING: the client renders in SOFTWARE (${gl.renderer}): expect a very low FPS.${softwareGl ? '' : ' The host GPU driver was not picked up.'} !!!\n`);
  else lines.push(`GPU: ${gl.renderer}`);
  if (!op) return lines;
  const name = /Setting user: (\S+)/.exec(clientLog)?.[1];
  if (!name) return [...lines, 'operator: unknown (no "Setting user" line in the client log)'];
  let ops = [];
  try { ops = JSON.parse(opsText); } catch { /* missing or invalid */ }
  const uuid = offlineUuid(name);
  const opped = Array.isArray(ops) && ops.some((o) => o?.name === name && o.uuid === uuid && o.level === 4);
  lines.push(opped ? `operator: ${name} (level 4)` : `WARNING: ${name} is not a server operator (no level 4 entry for ${uuid} in run/ops.json)`);
  return lines;
}

// The mod's dev shell gives JDK 21 and the GLFW/GL libraries the client needs on NixOS; without it (no flake or no
// nix) Gradle still runs the game on the build's Java 21 toolchain. --no-daemon: stopping the run stops Gradle too.
// `pre` runs inside the dev shell, so it sees (and can undo) what the shell exports.
const gradle = (wt, task, pre = '') => `if [ -f flake.nix ] && command -v nix >/dev/null; then exec nix develop ${wt} -c sh -c '${pre}exec ./gradlew --no-daemon ${task}'; else ${pre}exec ./gradlew --no-daemon ${task}; fi`;

export const tail = (file, n = 30) => {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { /* not written yet */ }
  return text.split('\n').filter((l, i, a) => i < a.length - 1 || l).slice(-n).join('\n');
};

// Waits until `pattern` shows in `file`. Fails as soon as the process exits (exited() returns its code) or after
// timeoutMs, with the last 30 lines of the log, instead of waiting forever.
export async function waitForLog(file, pattern, { exited, timeoutMs, everyMs = 2000, tick = () => {}, name = 'process' }) {
  const start = Date.now();
  for (;;) {
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch { /* not written yet */ }
    if (pattern.test(text)) return;
    const gone = exited();
    if (gone) throw new Error(`the ${name} stopped (${gone}) before it was ready. Last lines of ${file}:\n${tail(file)}`);
    if (Date.now() - start >= timeoutMs) throw new Error(`the ${name} was not ready after ${timeoutMs >= 60e3 ? `${Math.round(timeoutMs / 60e3)} min` : `${Math.round(timeoutMs / 1e3)} s`} (no ${pattern} in its log). Last lines of ${file}:\n${tail(file)}`);
    await new Promise((s) => setTimeout(s, everyMs));
    tick();
  }
}

export function writeFile(file, { content, set, sep = '=' }) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!fs.existsSync(file)) return fs.writeFileSync(file, content);
  if (!set) return fs.writeFileSync(file, content);
  let text = fs.readFileSync(file, 'utf8');
  for (const [k, v] of Object.entries(set)) {
    const line = new RegExp(`^${k}${sep}.*$`, 'm');
    text = line.test(text) ? text.replace(line, `${k}${sep}${v}`) : `${text.replace(/\n?$/, '\n')}${k}${sep}${v}\n`;
  }
  fs.writeFileSync(file, text);
}

const killGroup = (pid) => { try { process.kill(-pid, 'SIGTERM'); } catch { try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ } } };

export const readLock = (file = LOCK) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

export function localKind(r, opts) {
  if (opts.full) return 'full';
  if (opts.light) return 'light';
  if (/Arffornia_Mods/i.test(r.repo)) return 'light';
  if (/Provisioning/i.test(r.repo)) return 'full';
  if (/Website/i.test(r.repo)) return 'web';
  return 'none';
}

export function plan(r, kind, { api = true, op = true, softwareGl = false } = {}) {
  const repo = path.join(REPOS, r.repo);
  const wt = path.join(WT, `playtest-${r.repo}-${r.n}`);
  const steps = [];
  if (!fs.existsSync(repo)) steps.push(['gh', ['repo', 'clone', r.slug, repo]]);
  if (fs.existsSync(wt)) {
    // A second run on the same PR: fetching into its checked-out branch would fail, and the PR may have been
    // force-pushed. --keep moves the branch but refuses to drop local edits.
    steps.push(['git', ['-C', wt, 'fetch', 'origin', `pull/${r.n}/head`]]);
    steps.push(['git', ['-C', wt, 'reset', '--keep', 'FETCH_HEAD']]);
  } else {
    steps.push(['git', ['-C', repo, 'fetch', 'origin', `+pull/${r.n}/head:playtest/${r.n}`]]);
    steps.push(['git', ['-C', repo, 'worktree', 'add', wt, `playtest/${r.n}`]]);
  }
  if (kind === 'light') {
    // ModDevGradle run tasks take no --args (it becomes the main class): the `server` run already passes --nogui,
    // and Quick Play reaches the client through an init script that extends the `client` run.
    const logs = path.join(wt, 'run', 'playtest');
    const initFile = path.join(logs, 'quickplay.init.gradle');
    const opsFile = path.join(logs, 'ops.init.gradle');
    steps.push(['write', [path.join(wt, 'run', 'eula.txt')], { content: 'eula=true\n', set: { eula: 'true' } }]);
    steps.push(['write', [path.join(wt, 'run', 'server.properties')], { content: 'online-mode=false\n', set: { 'online-mode': 'false' } }]);
    // On a fresh run dir the client opens the accessibility onboarding screen, which skips Quick Play.
    steps.push(['write', [path.join(wt, 'run', 'options.txt')], { content: 'onboardAccessibility:false\n', set: { onboardAccessibility: 'false' }, sep: ':' }]);
    steps.push(['write', [initFile], { content: QUICK_PLAY_INIT }]);
    steps.push(['write', [opsFile], { content: opsInit({ op }) }]);
    if (api) steps.push(['api', [API_COMPOSE], { runDir: path.join(wt, 'run'), envFile: path.join(HOME, 'local-api', 'api.env'), timeoutMin: API_TIMEOUT_MIN }]);
    steps.push(['sh', ['-c', `cd ${wt} && ${gradle(wt, `runServer --init-script ${opsFile}`)}`], { background: 'server', logDir: logs, wait: SERVER_READY, timeoutMin: SERVER_TIMEOUT_MIN }]);
    steps.push(['sh', ['-c', `cd ${wt} && ${gradle(wt, `runClient --init-script ${initFile}`, softwareGl ? '' : HOST_GL)}`], { background: 'client', logDir: logs, wait: CLIENT_JOINING, timeoutMin: CLIENT_TIMEOUT_MIN }]);
  } else if (kind === 'full') {
    // The pack from this Provisioning PR (served from its worktree), in the production server image.
    steps.push(['sh', ['-c', `docker run -d --name arf-playtest -p 25565:25565 -e EULA=TRUE -e TYPE=NEOFORGE -e VERSION=1.21.1 -e NEOFORGE_VERSION=21.1.172 -e MEMORY=12G -e ONLINE_MODE=FALSE -v ${wt}/config/server/storage:/data itzg/minecraft-server:2025.12.1-java21`]]);
    steps.push(['echo', ['Then start the beta launcher on Production and add localhost:25565, or join it from any NeoForge 21.1.172 instance with the pack.']]);
  } else if (kind === 'web') {
    steps.push(['sh', ['-c', `cd ${wt} && docker compose -f docker-compose-dev.yaml up -d`]]);
    steps.push(['echo', ['The website runs on http://localhost (see docker-compose-dev.yaml). Seed it with: docker compose -f docker-compose-dev.yaml exec php php artisan migrate --force && docker compose -f docker-compose-dev.yaml exec php php artisan db:seed --class=E2ESeeder --force']]);
  } else steps.push(['echo', [`No local environment for ${r.slug}; open https://github.com/${r.slug}/pull/${r.n}`]]);
  return { wt, steps };
}

// A new service account per run: the secret only goes to the compose env file and the mod's server config (both 0600).
export function newApiCredentials() {
  return {
    appKey: `base64:${crypto.randomBytes(32).toString('base64')}`,
    clientId: crypto.randomUUID(),
    clientSecret: crypto.randomBytes(32).toString('base64url'),
  };
}

// Mirrors the staging config map (infra k8s/config/arffornia/staging/config.yaml) and its service account.
export const apiEnv = (c) => `${[
  'APP_NAME=Arffornia Playtest', 'APP_ENV=staging', 'APP_DEBUG=false', 'APP_URL=http://127.0.0.1:8000', `APP_KEY=${c.appKey}`,
  'LOG_CHANNEL=stderr', 'DB_CONNECTION=pgsql', 'DB_HOST=db', 'DB_PORT=5432', 'DB_DATABASE=arffornia', 'DB_USERNAME=laravel',
  'DB_PASSWORD=laravel', 'SESSION_DRIVER=database', 'CACHE_STORE=database', 'QUEUE_CONNECTION=database', 'BROADCAST_CONNECTION=log',
  'PROGRESSION_ICON_BASE=https://arffornia.com/images/item_textures/', 'PROGRESSION_ALLOW_RESET=true',
  'SVC_ACCOUNT_MINECRAFT_NAME=Playtest local server', 'SVC_ACCOUNT_MINECRAFT_ROLES=progression_editor,user_editor,team_editor,reward_service',
  `SVC_ACCOUNT_MINECRAFT_CLIENT_ID=${c.clientId}`, `SVC_ACCOUNT_MINECRAFT_CLIENT_SECRET=${c.clientSecret}`,
].join('\n')}\n`;

// Sets string keys of one table in a NeoForge TOML config, keeping its comments and other keys. Before the first run
// the file does not exist yet: NeoForge fills in the rest of it.
export function setToml(file, table, values) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { /* first run */ }
  const header = new RegExp(`^\\[${table}\\][ \\t]*$`, 'm');
  const missing = [];
  for (const [k, v] of Object.entries(values)) {
    const line = `${k} = ${JSON.stringify(v)}`;
    const existing = new RegExp(`^([ \\t]*)${k}\\s*=.*$`, 'm');
    if (existing.test(text)) text = text.replace(existing, (_, indent) => `${indent}${line}`);
    else missing.push(`\t${line}`);
  }
  if (missing.length && header.test(text)) text = text.replace(header, (h) => [h, ...missing].join('\n'));
  else if (missing.length) text = `${text.replace(/\n?$/, text ? '\n' : '')}[${table}]\n${missing.join('\n')}\n`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

const compose = (args, { env = {}, timeoutMs } = {}) => execFileSync('docker', ['compose', '-p', API_PROJECT, ...args], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], timeout: timeoutMs }).toString();
const lastLines = (e) => String(e.stderr?.length ? e.stderr : e.message).trim().split('\n').slice(-5).join('\n');

// Keeps the database volume: the next run's world still points at the progressions it holds.
export function stopApi(run = compose) {
  try { run(['down', '--remove-orphans']); } catch { /* not running */ }
}

// Ready when the mod's first two calls succeed: the service token and the published progression model.
export async function apiReady(base, { clientId, clientSecret }, fetchImpl = fetch) {
  try {
    const token = await fetchImpl(`${base}/auth/token/svc`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ client_id: clientId, client_secret: clientSecret }),
    });
    if (token.status !== 200) return false;
    const model = await fetchImpl(`${base}/progression/model`, { headers: { Accept: 'application/json' } });
    return model.status === 200;
  } catch { return false; }
}

export async function startApi({ runDir, envFile, timeoutMin }, { log = console.log, progress = (t) => process.stdout.write(t), everyMs = 3000, run = compose, fetchImpl = fetch } = {}) {
  const timeoutMs = timeoutMin * 60e3;
  // A stack left by a killed run would keep its old env file (and service account).
  stopApi(run);
  const creds = newApiCredentials();
  fs.mkdirSync(path.dirname(envFile), { recursive: true });
  fs.writeFileSync(envFile, apiEnv(creds), { mode: 0o600 });
  fs.chmodSync(envFile, 0o600);
  progress(`starting the website API on ${API_BASE} (up to ${timeoutMin} min)`);
  // :main moves with every Website merge; offline, the images already here still do.
  try { run(['-f', API_COMPOSE, 'pull', '--quiet', 'app', 'web'], { timeoutMs: Math.min(3 * 60e3, timeoutMs) }); } catch (e) { log(`\ncould not refresh the website images, using the local ones: ${lastLines(e)}`); }
  try {
    run(['-f', API_COMPOSE, 'up', '-d', '--quiet-pull'], { env: { ARF_API_ENV_FILE: envFile }, timeoutMs });
  } catch (e) {
    stopApi(run);
    throw new Error(`the website API did not start (docker compose up): ${lastLines(e)}`);
  }
  const start = Date.now();
  while (!(await apiReady(API_BASE, creds, fetchImpl))) {
    let state = '';
    try { state = run(['ps', '-a', '--format', '{{.Service}} {{.State}}']); } catch { /* compose gone */ }
    const dead = /^(app|db|web|edge) exited/m.exec(state);
    if (dead || Date.now() - start >= timeoutMs) {
      let logs = '';
      try { logs = run(['logs', '--no-color', '--tail', '30', dead ? dead[1] : 'app']); } catch { /* compose gone */ }
      stopApi(run);
      throw new Error(`the website API ${dead ? `stopped (${dead[1]} exited)` : `did not answer after ${timeoutMin} min`}. Last lines of its log:\n${logs.trim()}`);
    }
    await new Promise((s) => setTimeout(s, everyMs));
    progress('.');
  }
  log(' ready');
  const configDir = path.join(runDir, 'config');
  setToml(path.join(configDir, 'arffornia-common.toml'), 'api', { baseUrl: API_BASE });
  setToml(path.join(configDir, 'arffornia-server.toml'), 'api', { clientId: creds.clientId, clientSecret: creds.clientSecret });
  // NeoForge rewrites an incomplete config through a temp file with the default mode: the folder keeps the secret private.
  fs.chmodSync(configDir, 0o700);
  log(`website API: ${API_BASE}, with a new service account in ${path.join(configDir, 'arffornia-server.toml')}`);
}

const show = ([cmd, args, o]) => (cmd === 'write'
  ? `  write ${args[0]}`
  : cmd === 'api'
    ? `  $ docker compose -f ${args[0]} up -d   (website API on ${API_BASE}, staging seed; writes its URL and a new service account into ${o.runDir}/config)`
    : `  $ ${cmd} ${args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}${o?.background ? '   &' : ''}`);

// Runs the plan; a background step with `wait` must print it before the next step starts. On any failure (or a
// signal) every process started so far is stopped, since nothing else could find them without the lock.
export async function runSteps(steps, { log = console.log, progress = (t) => process.stdout.write(t), everyMs = 5000, api = { start: startApi, stop: stopApi } } = {}) {
  const pids = [];
  let apiStarted = false;
  const stopAll = () => { pids.forEach(killGroup); if (apiStarted) api.stop(); };
  const onSignal = (sig) => { stopAll(); process.exit(128 + os.constants.signals[sig]); };
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  signals.forEach((sig) => process.once(sig, onSignal));
  try {
    for (const [cmd, args, o] of steps) {
      if (cmd === 'write') { writeFile(args[0], o); continue; }
      if (cmd === 'api') { apiStarted = true; await api.start(o, { log, progress }); continue; }
      if (!o?.background) { execFileSync(cmd, args, { stdio: 'inherit' }); continue; }
      const logDir = o.logDir || HOME;
      fs.mkdirSync(logDir, { recursive: true });
      const logFile = path.join(logDir, `${o.background}.log`);
      const out = fs.openSync(logFile, 'w');
      const c = spawn(cmd, args, { detached: true, stdio: ['ignore', out, out] });
      fs.closeSync(out);
      let gone = null;
      c.on('exit', (code, signal) => { gone = signal ? `signal ${signal}` : `exit code ${code}`; });
      c.unref(); pids.push(c.pid);
      log(`${o.background} log: ${logFile}`);
      if (o.wait) {
        progress(`waiting for the ${o.background} (up to ${o.timeoutMin} min)`);
        await waitForLog(logFile, o.wait, { exited: () => gone, timeoutMs: o.timeoutMin * 60e3, everyMs, tick: () => progress('.'), name: o.background });
        log(' ready');
      }
    }
  } catch (e) {
    log('');
    stopAll();
    throw e;
  } finally {
    signals.forEach((sig) => process.removeListener(sig, onSignal));
  }
  return { pids, api: apiStarted };
}

const isAlive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

// Closing the game window must not leave the dev server (and the API) running for hours: once the client process is
// gone, stop the server and the API and free the lock. Runs detached (kit/lib/watch.mjs) after `up` returns.
export async function watchClient({ clientPid, serverPid, api, lockFile = LOCK }, { log = console.log, everyMs = 5000, stop = stopApi } = {}) {
  while (isAlive(clientPid)) await new Promise((s) => setTimeout(s, everyMs));
  killGroup(serverPid);
  if (api) stop();
  const lock = readLock(lockFile);
  if (lock?.pids?.includes(clientPid)) fs.rmSync(lockFile, { force: true });
  log(`${new Date().toISOString()} the client closed: stopped the server${api ? ' and the website API' : ''}.`);
}

export async function upLocal(r, opts, log = console.log) {
  const kind = localKind(r, opts);
  const lock = readLock();
  if (lock && !opts['dry-run']) throw new Error(`a local environment is already running (${lock.pr}, ${lock.kind}). Run "playtest down --local" first: one at a time.`);
  const demo = readLock(DEMO_LOCK);
  if ((isAlive(demo?.pid) || isAlive(demo?.server)) && !opts['dry-run']) throw new Error('"playtest demo" is running. Close its game, or run "playtest demo reset": one at a time.');
  const p = plan(r, kind, { api: !opts['no-api'], op: !opts['no-op'], softwareGl: !!opts['software-gl'] });
  log(`local environment: ${kind}`);
  p.steps.forEach((s) => log(show(s)));
  if (opts['dry-run']) return { kind, steps: p.steps };
  fs.mkdirSync(HOME, { recursive: true });
  if (kind === 'light') log('The first run downloads Minecraft and compiles the mod: the server can take several minutes.');
  const { pids, api } = await runSteps(p.steps, { log });
  let watchLog = null;
  if (kind === 'light' && pids.length === 2) {
    const [serverPid, clientPid] = pids;
    watchLog = path.join(p.wt, 'run', 'playtest', 'watch.log');
    const out = fs.openSync(watchLog, 'a');
    const w = spawn(process.execPath, [fileURLToPath(new URL('./watch.mjs', import.meta.url)), JSON.stringify({ clientPid, serverPid, api, lockFile: LOCK })], { detached: true, stdio: ['ignore', out, out] });
    fs.closeSync(out);
    w.unref();
    pids.push(w.pid);
  }
  fs.writeFileSync(LOCK, JSON.stringify({ pr: r.ref, kind, wt: p.wt, pids, api, at: new Date().toISOString() }, null, 1));
  if (kind === 'light') {
    const run = path.join(p.wt, 'run');
    let ops = '';
    try { ops = fs.readFileSync(path.join(run, 'ops.json'), 'utf8'); } catch { /* not written */ }
    clientReport(tail(path.join(run, 'playtest', 'client.log'), 1e6), ops, { op: !opts['no-op'], softwareGl: !!opts['software-gl'] }).forEach((l) => log(l));
    log(`The client is joining localhost:25565. Closing it stops the server${api ? ' and the website API' : ''} too (${watchLog}).`);
    log('Or stop everything with: playtest down --local');
  }
  return { kind, steps: p.steps };
}

export function downLocal(log = console.log, { lockFile = LOCK, stop = stopApi } = {}) {
  const lock = readLock(lockFile);
  if (!lock) return log('no local environment is running');
  (lock.pids || []).forEach(killGroup);
  if (lock.api) stop();
  if (lock.kind === 'full') { try { execFileSync('docker', ['rm', '-f', 'arf-playtest'], { stdio: 'ignore' }); } catch { /* not running */ } }
  if (lock.kind === 'web') { try { execFileSync('sh', ['-c', `cd ${lock.wt} && docker compose -f docker-compose-dev.yaml down`], { stdio: 'ignore' }); } catch { /* not running */ } }
  fs.rmSync(lockFile);
  log(`stopped ${lock.pr}. The worktree stays at ${lock.wt} (git worktree remove it when done).`);
}

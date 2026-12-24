// `playtest demo`: the private demo pack on this machine, for one player: website API with the demo stages, a
// dedicated server and the real client, all at the versions of kit/demo/pins.json.
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLAYER as VISITOR, visitFunctions, visitOps, visitWorldFiles } from './visit.mjs';
import { HOME, offlineUuid, startApi, stopApi, setToml, tail, waitForLog, API_BASE, API_COMPOSE, DEMO_LOCK, readLock } from './local.mjs';

const KIT = fileURLToPath(new URL('../demo/', import.meta.url));
export const PINS = JSON.parse(fs.readFileSync(path.join(KIT, 'pins.json'), 'utf8'));
const ROOT = path.join(HOME, 'demo');
const SERVER = path.join(ROOT, 'server');
const CLIENT = path.join(ROOT, 'client');
const PROJECT = 'arf-demo-api';
const RCON_PORT = 25585;
// Velocity's player forwarding (the player joins this server directly) and the Prometheus exporter, which listens on
// every interface.
const SKIPPED = ['modrinth:tdpr4TRc', 'curseforge:351938:5657655'];

const digest = (type, data) => crypto.createHash(type).update(data).digest('hex');
const matches = (file, type, hash) => fs.existsSync(file) && digest(type, fs.readFileSync(file)) === hash;

async function get(url) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (e) {
      if (attempt === 4) throw new Error(`cannot download ${url}: ${e.message}`, { cause: e });
      await new Promise((s) => setTimeout(s, attempt * 1000));
    }
  }
}

// A file already here with the right hash is kept, so a second start works without the network.
async function download(url, file, type, hash) {
  if (matches(file, type, hash)) return;
  const data = await get(url);
  if (digest(type, data) !== hash) throw new Error(`${url} does not match its pinned ${type}`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
}

export function packFiles(index, lock) {
  const mods = Object.entries(lock.files).filter(([id]) => !SKIPPED.includes(id)).map(([, f]) => f);
  return { mods, config: index.files.filter((f) => f.path !== 'ops.json' && f.path !== 'config/neoforwarding-server.toml') };
}

async function installPack(kind, dir, log) {
  const base = `https://raw.githubusercontent.com/Arffornia/Arffornia_Provisioning/${PINS.provisioning}/config/${kind}`;
  const cache = path.join(ROOT, 'cache', `${kind}-${PINS.provisioning}.json`);
  if (!fs.existsSync(cache)) {
    const [index, lock] = await Promise.all(['index.json', 'modList.lock.json'].map(async (f) => JSON.parse(await get(`${base}/${f}`))));
    fs.mkdirSync(path.dirname(cache), { recursive: true });
    fs.writeFileSync(cache, JSON.stringify({ index, lock }));
  }
  const { index, lock } = JSON.parse(fs.readFileSync(cache, 'utf8'));
  const { mods, config } = packFiles(index, lock);
  const jars = Object.entries(PINS.mods.sha256).filter(([name]) => kind === 'demo-launcher' || name === 'arffornia.jar');
  const wanted = new Set([...mods.map((m) => path.basename(m.path)), ...jars.map(([name]) => name)]);
  const modDir = path.join(dir, 'mods');
  fs.mkdirSync(modDir, { recursive: true });
  for (const f of fs.readdirSync(modDir)) if (f.endsWith('.jar') && !wanted.has(f)) fs.rmSync(path.join(modDir, f));
  log(`${kind}: ${wanted.size} mods`);
  await Promise.all(mods.map((m) => download(m.url, path.join(dir, m.path), m.hashType, m.hash)));
  await Promise.all(jars.map(([name, sha]) => download(`https://github.com/Arffornia/Arffornia_Mods/releases/download/${PINS.mods.tag}/${name}`, path.join(modDir, name), 'sha256', sha)));
  // Kept pristine beside the game folder, which the game rewrites.
  for (const f of config) {
    const pristine = path.join(ROOT, 'cache', PINS.provisioning, kind, f.path);
    await download(`${base}/storage/${f.path.split('/').map(encodeURIComponent).join('/')}`, pristine, 'sha1', f.hash);
    const target = path.join(dir, f.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(pristine, target);
  }
}

async function installServer(log) {
  const args = path.join(SERVER, 'libraries/net/neoforged/neoforge', PINS.neoforge, 'unix_args.txt');
  // The installer writes unix_args.txt first, so only our own mark says it finished.
  const installed = path.join(SERVER, `.neoforge-${PINS.neoforge}`);
  if (!fs.existsSync(installed)) {
    log(`installing NeoForge ${PINS.neoforge} (server)`);
    const url = `https://maven.neoforged.net/releases/net/neoforged/neoforge/${PINS.neoforge}/neoforge-${PINS.neoforge}-installer.jar`;
    const jar = path.join(ROOT, 'cache', 'neoforge-installer.jar');
    await download(url, jar, 'sha256', PINS.neoforgeInstaller);
    execFileSync('java', ['-jar', jar, '--installServer', SERVER], { cwd: path.dirname(jar), stdio: ['ignore', 'ignore', 'inherit'] });
    fs.writeFileSync(installed, '');
  }
  return args;
}

export const serverProperties = (rconPassword, world = 'world') => `${[
  'online-mode=false', 'server-ip=127.0.0.1', 'server-port=25565', `level-name=${world}`, 'level-type=minecraft\\:flat', 'generate-structures=false', 'difficulty=easy',
  'spawn-protection=0', 'view-distance=10', 'max-players=2', 'motd=Arffornia demo', 'function-permission-level=4',
  'enable-rcon=true', `rcon.port=${RCON_PORT}`, `rcon.password=${rconPassword}`, 'max-tick-time=-1',
].join('\n')}\n`;

// Minecraft's remote console: one authenticated connection per call. A long answer comes in several packets, so each
// command is followed by an empty request whose own answer marks the end.
export function rcon(commands, password, port = RCON_PORT) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    const replies = []; let buffer = Buffer.alloc(0);
    const COMMAND = 7; const END = 8;
    const send = (id, type, body) => {
      const text = Buffer.from(body);
      const packet = Buffer.alloc(14 + text.length);
      packet.writeInt32LE(10 + text.length, 0); packet.writeInt32LE(id, 4); packet.writeInt32LE(type, 8);
      text.copy(packet, 12);
      socket.write(packet);
    };
    const next = () => { if (replies.length === commands.length) { socket.end(); resolve(replies); } else send(COMMAND, 2, commands[replies.length]); };
    let isLoggedIn = false; let answer = null;
    socket.setTimeout(60e3, () => socket.destroy(new Error('the server did not answer')));
    socket.on('error', reject);
    socket.on('close', () => {
      // `stop` closes the console right after its answer.
      if (answer !== null && replies.length === commands.length - 1) resolve([...replies, answer]);
      else reject(new Error('the server closed the console'));
    });
    socket.on('connect', () => send(COMMAND, 3, password));
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 4 && buffer.length >= 4 + buffer.readInt32LE(0)) {
        const size = buffer.readInt32LE(0);
        const id = buffer.readInt32LE(4);
        const body = buffer.toString('utf8', 12, 2 + size);
        buffer = buffer.subarray(4 + size);
        if (id === -1) { socket.destroy(new Error('wrong console password')); return; }
        if (!isLoggedIn) { isLoggedIn = true; next(); } else if (id === END) { replies.push(answer); answer = null; next(); } else if (answer === null) { answer = body; send(END, 0, ''); } else answer += body;
      }
    });
  });
}

const rconPassword = () => /^rcon\.password=(.+)$/m.exec(fs.readFileSync(path.join(SERVER, 'server.properties'), 'utf8'))[1];

// In its own session, so Ctrl+C in the terminal cannot interrupt the final `down`.
function compose(args, { env = {}, timeoutMs } = {}) {
  return execFileSync('setsid', ['--wait', 'docker', 'compose', '-p', PROJECT, ...args], { env: { ...process.env, ...PINS.images, ...env }, stdio: ['ignore', 'pipe', 'pipe'], timeout: timeoutMs }).toString();
}

// One goal every two seconds: each is a separate call to the website, which refuses a goal whose requirement is not done yet.
export function goalFunctions(ids) {
  const last = ids.length - 1;
  return Object.fromEntries(ids.map((id, i) => [`goal_${i}`, [
    `execute as @a[tag=demo_goals] run function demo:goal {id:${id}}`,
    i < last ? `schedule function demo:goal_${i + 1} 2s` : 'tag @a remove demo_goals',
  ].join('\n') + '\n']));
}

// Kit 3 completes every stage 1 goal but the last, which the threshold (6 of 7) does not need. The first one is
// normally delivered for real by then; completing it again changes nothing.
export const stageOneGoals = (model) => model.milestones.filter((m) => m.stage === 1).map((m) => m.key).slice(0, -1);

// The visitor's progression on the website, back to a first join; the visit's Elevator and machines are linked to it.
export const visitorScript = (name, uuid) => `$u = App\\Models\\User::where('uuid', '${uuid}')->first() ?? app(App\\Services\\UserService::class)->createUser('${name}', '${uuid}'); echo 'progression='.app(App\\Services\\ProgressionService::class)->resetProgression($u->fresh(), 'playtest')['progression_id'];`;

const elevatorLayout = () => {
  const dir = path.join(ROOT, 'cache');
  execFileSync('jar', ['xf', path.join(SERVER, 'mods', 'arffornia.jar'), 'arffornia/elevator/layout.txt'], { cwd: dir });
  return fs.readFileSync(path.join(dir, 'arffornia/elevator/layout.txt'), 'utf8');
};

async function startWebsite(log, { world, isVisit }) {
  const envFile = path.join(ROOT, 'api', 'api.env');
  await startApi({ runDir: SERVER, envFile, timeoutMin: 10 }, { log, run: compose });
  setToml(path.join(SERVER, 'config', 'arffornia-server.toml'), 'admin', { allowAccountReset: 'true' });
  const file = ['-f', API_COMPOSE];
  const options = { env: { ARF_API_ENV_FILE: envFile } };
  const psql = (sql) => compose([...file, 'exec', '-T', 'db', 'psql', '-U', 'laravel', '-d', 'arffornia', '-tAc', sql], options).trim();
  const model = digest('sha256', fs.readFileSync(path.join(KIT, 'model.json')));
  psql('create table if not exists demo_model (hash text)');
  if (psql('select hash from demo_model') !== model) {
    log('loading the demo stages');
    compose([...file, 'cp', path.join(KIT, 'model.json'), 'app:/tmp/demo-model.json'], options);
    const artisan = (...args) => compose([...file, 'exec', '-T', 'app', 'php', 'artisan', ...args], options);
    artisan('progression:import-draft', '/tmp/demo-model.json');
    log(artisan('progression:publish-draft', '--note=demo stages', '--force-warnings').trim().split('\n').slice(-1)[0]);
    psql(`truncate demo_model; insert into demo_model values ('${model}')`);
  }
  const keys = stageOneGoals(JSON.parse(fs.readFileSync(path.join(KIT, 'model.json'), 'utf8')));
  const ids = keys.map((key) => psql(`select id from milestones where key = '${key}'`));
  const functions = path.join(SERVER, world, 'datapacks/demo/data/demo/function');
  const generated = goalFunctions(ids);
  if (isVisit) {
    const visit = JSON.parse(fs.readFileSync(path.join(KIT, 'visit.json'), 'utf8'));
    const uuid = offlineUuid(VISITOR);
    const answer = compose([...file, 'exec', '-T', 'app', 'php', 'artisan', 'tinker', '--execute', visitorScript(VISITOR, uuid.replaceAll('-', ''))], options);
    const progression = Number(/progression=(\d+)/.exec(answer)?.[1]);
    if (!progression) throw new Error(`the website gave no progression to ${VISITOR}: ${answer.trim()}`);
    Object.assign(generated, visitFunctions(visit, { progression, goalIds: ids, layout: elevatorLayout() }));
    for (const [name, data] of Object.entries(visitWorldFiles(visit, { uuid, progression }))) {
      fs.mkdirSync(path.dirname(path.join(SERVER, world, name)), { recursive: true });
      fs.writeFileSync(path.join(SERVER, world, name), data);
    }
    const tags = path.join(SERVER, world, 'datapacks/demo/data/minecraft/tags/function');
    for (const event of ['load', 'tick']) fs.writeFileSync(path.join(tags, `${event}.json`), JSON.stringify({ values: [`demo:${event}`, `demo:visit_${event}`] }));
  }
  for (const [name, text] of Object.entries(generated)) fs.writeFileSync(path.join(functions, `${name}.mcfunction`), text);
}

// Both run detached, so Ctrl+C reaches this process only and the world is saved before anything dies.
const killGroup = (child, signal) => { try { process.kill(-child.pid, signal); } catch { /* gone */ } };
const isGone = (child) => child.exitCode !== null || child.signalCode !== null;
const wait = (ms) => new Promise((s) => { setTimeout(s, ms); });

const readRun = () => { try { return JSON.parse(fs.readFileSync(DEMO_LOCK, 'utf8')); } catch { return null; } };
// The number of a dead process can be given to another one.
const isRunning = () => { try { return fs.readFileSync(`/proc/${readRun().pid}/cmdline`, 'utf8').split('\0').includes('demo'); } catch { return false; } };

// FTB Chunks asks LuckPerms about each player who leaves; stopping closes LuckPerms first, so a player still online
// makes the stop fail before the world is saved.
const askServerToStop = () => rcon(['kick @a', 'save-all flush', 'stop'], rconPassword());

// A demo killed from outside leaves its game and its server behind, holding the memory, the world and the ports.
async function stopOrphans(log) {
  const run = readRun();
  const isIn = (pid, dir) => { try { return fs.readlinkSync(`/proc/${pid}/cwd`) === dir; } catch { return false; } };
  if (run?.client && isIn(run.client, CLIENT)) killGroup({ pid: run.client }, 'SIGTERM');
  if (run?.server && isIn(run.server, SERVER)) {
    log('stopping the server a previous demo left behind');
    await askServerToStop().catch(() => killGroup({ pid: run.server }, 'SIGTERM'));
    for (let i = 0; i < 60 && isIn(run.server, SERVER); i++) await wait(1000);
    if (isIn(run.server, SERVER)) killGroup({ pid: run.server }, 'SIGKILL');
  }
  fs.rmSync(DEMO_LOCK, { force: true });
}

// A top-level key, which setToml does not handle.
function stopLanAnnouncement() {
  const file = path.join(SERVER, 'config', 'neoforge-server.toml');
  const line = 'advertiseDedicatedServerToLan = false';
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : `${line}\n`;
  fs.writeFileSync(file, text.replace(/^advertiseDedicatedServerToLan = .*$/m, line));
}

export async function demo(pos, opts, log = console.log) {
  const [action = 'start', ...rest] = pos;
  if (action === 'console' && !isRunning()) throw new Error('the demo is not running');
  if (action === 'console') return (await rcon([rest.join(' ')], rconPassword())).forEach((r) => log(r));
  if (action === 'reset') {
    if (isRunning()) throw new Error('close the game first, then run this again');
    await stopOrphans(log);
    compose(['down', '--volumes', '--remove-orphans']);
    for (const d of ['world', 'visit', 'logs']) fs.rmSync(path.join(SERVER, d), { recursive: true, force: true });
    return log('The world, the player and the progression are gone. The next start is a first join.');
  }
  if (!['start', 'visit'].includes(action)) throw new Error('playtest demo [start|visit|reset|console <command>]');
  const isVisit = action === 'visit';
  const world = isVisit ? 'visit' : 'world';
  if (process.platform !== 'linux') throw new Error('playtest demo runs on Linux only');
  if (isRunning()) throw new Error('the demo is already running');
  if (readLock()) throw new Error('a local environment is running. Run "playtest down --local" first.');
  fs.mkdirSync(ROOT, { recursive: true });
  await stopOrphans(log);
  const run = { pid: process.pid };
  fs.writeFileSync(DEMO_LOCK, JSON.stringify(run));

  const children = [];
  let stopped = null;
  const stopAll = async () => {
    log('stopping the server and saving the world');
    const [server, client] = children;
    if (client && !isGone(client)) killGroup(client, 'SIGTERM');
    if (server && !isGone(server)) {
      await askServerToStop().catch(() => killGroup(server, 'SIGTERM'));
      for (let i = 0; i < 60 && !isGone(server); i++) await wait(1000);
      if (!isGone(server)) killGroup(server, 'SIGKILL');
    }
    stopApi(compose);
    fs.rmSync(DEMO_LOCK, { force: true });
  };
  const stop = () => { stopped ??= stopAll(); return stopped; };
  // Not `once`: a second Ctrl+C must not kill this process while the world is being saved.
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => stop().finally(() => process.exit(130)));

  try {
    log('1/4 installing the demo pack');
    await installPack('demo-server', SERVER, log);
    await installPack('demo-launcher', CLIENT, log);
    const args = await installServer(log);
    setToml(path.join(CLIENT, 'config', 'arffornia-common.toml'), 'api', { baseUrl: API_BASE });
    // The metrics page has no password and listens on every interface.
    setToml(path.join(SERVER, 'config', 'arffornia-common.toml'), 'metrics', { enabled: false });
    stopLanAnnouncement();
    fs.writeFileSync(path.join(SERVER, 'eula.txt'), 'eula=true\n');
    fs.writeFileSync(path.join(SERVER, 'server.properties'), serverProperties(crypto.randomBytes(18).toString('base64url'), world), { mode: 0o600 });
    // Every visit starts clean at its first stop; the world of `demo` is another folder and another player.
    if (isVisit) {
      fs.rmSync(path.join(SERVER, world), { recursive: true, force: true });
      fs.writeFileSync(path.join(SERVER, 'ops.json'), visitOps(offlineUuid(VISITOR)));
    }
    const datapack = path.join(SERVER, world, 'datapacks', 'demo');
    fs.rmSync(datapack, { recursive: true, force: true });
    fs.cpSync(path.join(KIT, 'datapack'), datapack, { recursive: true });
    // Files of the Nix store are read-only, and so would their copies be.
    execFileSync('chmod', ['-R', 'u+w', datapack]);

    log('2/4 starting the website');
    await startWebsite(log, { world, isVisit });

    log('3/4 starting the server');
    const serverLog = path.join(ROOT, 'server.log');
    const out = fs.openSync(serverLog, 'w');
    const server = spawn('java', ['-Xms1G', '-Xmx4G', `@${path.relative(SERVER, args)}`, 'nogui'], { cwd: SERVER, detached: true, stdio: ['ignore', out, out] });
    children.push(server);
    run.server = server.pid;
    fs.writeFileSync(DEMO_LOCK, JSON.stringify(run));
    await waitForLog(serverLog, /Done \(\d/, { exited: () => (isGone(server) ? `exit code ${server.exitCode ?? server.signalCode}` : null), timeoutMs: 10 * 60e3, name: 'server' });

    if (stopped) return await stopped;
    log('4/4 starting the game');
    const options = path.join(CLIENT, 'options.txt');
    if (!fs.existsSync(options)) fs.writeFileSync(options, `onboardAccessibility:false\ntutorialStep:none\nlang:${opts.lang || 'fr_fr'}\n`);
    const clientLog = path.join(ROOT, 'client.log');
    const clientOut = fs.openSync(clientLog, 'w');
    const client = spawn('portablemc', ['--main-dir', path.join(ROOT, 'minecraft'), 'start', `neoforge::${PINS.neoforge}`,
      '--mc-dir', CLIENT, '--jvm', process.env.ARF_DEMO_JAVA || 'java', '--username', isVisit ? VISITOR : opts.name || 'Pionnier',
      '--jvm-arg=-Xmx5G', '--resolution', opts.resolution || '1600x900', '--join-server', '127.0.0.1', '--join-server-port', '25565'],
    { cwd: CLIENT, detached: true, stdio: ['ignore', clientOut, clientOut], env: { ...process.env, LD_LIBRARY_PATH: [process.env.ARF_DEMO_LIBS, '/run/opengl-driver/lib', process.env.LD_LIBRARY_PATH].filter(Boolean).join(':') } });
    children.push(client);
    run.client = client.pid;
    fs.writeFileSync(DEMO_LOCK, JSON.stringify(run));
    const code = await new Promise((resolve, reject) => { client.once('exit', resolve); client.once('error', reject); });
    if (code) log(`the game stopped with code ${code}. Last lines of ${clientLog}:\n${tail(clientLog, 15)}`);
  } finally {
    await stop();
  }
}

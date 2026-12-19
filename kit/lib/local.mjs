// `--local`: the environment on this machine, for when the cluster is off (spec 016, D14).
//
// - light: the mod PR alone (NeoForge dev server + a client that joins it), ~4 GB RAM;
// - full: the pack at a Provisioning PR, in the production server image (Docker), ~12 GB;
// - web: the website PR with its docker compose dev stack.
// One local environment at a time (Brian's resource rule): the lock file enforces it.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const HOME = process.env.ARF_PLAYTEST_HOME || path.join(os.homedir(), '.arffornia-playtest');
const LOCK = path.join(HOME, 'env.lock.json');
// Where the repositories are cloned (one folder per repo) and where PR worktrees go.
const REPOS = process.env.ARF_REPOS || path.join(os.homedir(), 'arffornia');
const WT = process.env.ARF_WORKTREES || path.join(REPOS, 'wt');

const SERVER_READY = /Done \(\d/;
const CLIENT_JOINING = /Connecting to localhost/;
const SERVER_TIMEOUT_MIN = Number(process.env.ARF_PLAYTEST_SERVER_TIMEOUT_MIN) || 25;
// The client's first run downloads the game assets the server never needs.
const CLIENT_TIMEOUT_MIN = Number(process.env.ARF_PLAYTEST_CLIENT_TIMEOUT_MIN) || 20;
// The mod declares WebGUI compileOnly (the pack provides it) but refuses to load without it: the client run gets
// the same artifact at runtime, at the version the PR's build.gradle names.
const QUICK_PLAY_INIT = `// Written by playtest up --local: the dev client joins the local server (Quick Play, 1.20+).
rootProject {
  plugins.withId('net.neoforged.moddev') {
    neoForge.runs.matching { it.name == 'client' }.configureEach {
      programArguments.addAll('--quickPlayMultiplayer', 'localhost:25565')
    }
  }
  afterEvaluate {
    configurations.findByName('compileOnly')?.dependencies?.findAll { it.name == 'webgui' }?.each {
      dependencies.add('runtimeOnly', "\${it.group}:\${it.name}:\${it.version}")
    }
  }
}
`;

// The mod's dev shell gives JDK 21 and the GLFW/GL libraries the client needs on NixOS; without it (no flake or no
// nix) Gradle still runs the game on the build's Java 21 toolchain. --no-daemon: stopping the run stops Gradle too.
const gradle = (wt, task) => `if [ -f flake.nix ] && command -v nix >/dev/null; then exec nix develop ${wt} -c ./gradlew --no-daemon ${task}; else exec ./gradlew --no-daemon ${task}; fi`;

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

export const readLock = () => { try { return JSON.parse(fs.readFileSync(LOCK, 'utf8')); } catch { return null; } };

export function localKind(r, opts) {
  if (opts.full) return 'full';
  if (opts.light) return 'light';
  if (/Arffornia_Mods/i.test(r.repo)) return 'light';
  if (/Provisioning/i.test(r.repo)) return 'full';
  if (/Website/i.test(r.repo)) return 'web';
  return 'none';
}

export function plan(r, kind) {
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
    const initScript = path.join(logs, 'quickplay.init.gradle');
    steps.push(['write', [path.join(wt, 'run', 'eula.txt')], { content: 'eula=true\n', set: { eula: 'true' } }]);
    steps.push(['write', [path.join(wt, 'run', 'server.properties')], { content: 'online-mode=false\n', set: { 'online-mode': 'false' } }]);
    // On a fresh run dir the client opens the accessibility onboarding screen, which skips Quick Play.
    steps.push(['write', [path.join(wt, 'run', 'options.txt')], { content: 'onboardAccessibility:false\n', set: { onboardAccessibility: 'false' }, sep: ':' }]);
    steps.push(['write', [initScript], { content: QUICK_PLAY_INIT }]);
    steps.push(['sh', ['-c', `cd ${wt} && ${gradle(wt, 'runServer')}`], { background: 'server', logDir: logs, wait: SERVER_READY, timeoutMin: SERVER_TIMEOUT_MIN }]);
    steps.push(['sh', ['-c', `cd ${wt} && ${gradle(wt, `runClient --init-script ${initScript}`)}`], { background: 'client', logDir: logs, wait: CLIENT_JOINING, timeoutMin: CLIENT_TIMEOUT_MIN }]);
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

const show = ([cmd, args, o]) => (cmd === 'write'
  ? `  write ${args[0]}`
  : `  $ ${cmd} ${args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}${o?.background ? '   &' : ''}`);

// Runs the plan; a background step with `wait` must print it before the next step starts. On any failure (or a
// signal) every process started so far is stopped, since nothing else could find them without the lock.
export async function runSteps(steps, { log = console.log, progress = (t) => process.stdout.write(t), everyMs = 5000 } = {}) {
  const pids = [];
  const stopAll = () => pids.forEach(killGroup);
  const onSignal = (sig) => { stopAll(); process.exit(128 + os.constants.signals[sig]); };
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  signals.forEach((sig) => process.once(sig, onSignal));
  try {
    for (const [cmd, args, o] of steps) {
      if (cmd === 'write') { writeFile(args[0], o); continue; }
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
  return pids;
}

export async function upLocal(r, opts, log = console.log) {
  const kind = localKind(r, opts);
  const lock = readLock();
  if (lock && !opts['dry-run']) throw new Error(`a local environment is already running (${lock.pr}, ${lock.kind}). Run "playtest down --local" first: one at a time.`);
  const p = plan(r, kind);
  log(`local environment: ${kind}`);
  p.steps.forEach((s) => log(show(s)));
  if (opts['dry-run']) return { kind, steps: p.steps };
  fs.mkdirSync(HOME, { recursive: true });
  if (kind === 'light') log('The first run downloads Minecraft and compiles the mod: the server can take several minutes.');
  const pids = await runSteps(p.steps, { log });
  fs.writeFileSync(LOCK, JSON.stringify({ pr: r.ref, kind, wt: p.wt, pids, at: new Date().toISOString() }, null, 1));
  if (kind === 'light') log('The client is joining localhost:25565. Stop both with: playtest down --local');
  return { kind, steps: p.steps };
}

export function downLocal(log = console.log) {
  const lock = readLock();
  if (!lock) return log('no local environment is running');
  (lock.pids || []).forEach(killGroup);
  if (lock.kind === 'full') { try { execFileSync('docker', ['rm', '-f', 'arf-playtest'], { stdio: 'ignore' }); } catch { /* not running */ } }
  if (lock.kind === 'web') { try { execFileSync('sh', ['-c', `cd ${lock.wt} && docker compose -f docker-compose-dev.yaml down`], { stdio: 'ignore' }); } catch { /* not running */ } }
  fs.rmSync(LOCK);
  log(`stopped ${lock.pr}. The worktree stays at ${lock.wt} (git worktree remove it when done).`);
}

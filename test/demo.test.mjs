// `playtest demo`: what the frozen demo installs and how its checkpoints work. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import { goalFunctions, packFiles, PINS, rcon, serverProperties, stageOneGoals } from '../kit/lib/demo.mjs';

const read = (file) => fs.readFileSync(new URL(`../kit/demo/${file}`, import.meta.url), 'utf8');
const model = JSON.parse(read('model.json'));

test('the demo server only listens on this machine, because it does not check accounts', () => {
  const properties = serverProperties('secret').split('\n');

  assert.ok(properties.includes('online-mode=false'));
  assert.ok(properties.includes('server-ip=127.0.0.1'));
});

test('the demo never installs the proxy forwarding, the open metrics page or the operators of the shared pack', () => {
  const lock = { files: { 'modrinth:tdpr4TRc': { path: 'mods/forwarding.jar' }, 'curseforge:351938:5657655': { path: 'mods/exporter.jar' }, 'modrinth:create': { path: 'mods/create.jar' } } };
  const index = { files: [{ path: 'ops.json' }, { path: 'config/neoforwarding-server.toml' }, { path: 'config/create.toml' }] };

  const { mods, config } = packFiles(index, lock);

  assert.deepEqual(mods.map((m) => m.path), ['mods/create.jar']);
  assert.deepEqual(config.map((f) => f.path), ['config/create.toml']);
});

test('goals are completed one after the other and the chain ends by untagging the player', () => {
  const functions = goalFunctions(['4', '7']);

  assert.match(functions.goal_0, /\{id:4\}\nschedule function demo:goal_1 2s/);
  assert.match(functions.goal_1, /\{id:7\}\ntag @a remove demo_goals/);
});

test('every download is pinned by a digest', () => {
  assert.match(PINS.neoforgeInstaller, /^[0-9a-f]{64}$/);
  for (const [, image] of fs.readFileSync(new URL('../kit/local-api/compose.yaml', import.meta.url), 'utf8').matchAll(/image: ([^$\s]+)$/gm)) assert.match(image, /@sha256:/);
  assert.match(PINS.provisioning, /^[0-9a-f]{40}$/);
  for (const sha of Object.values(PINS.mods.sha256)) assert.match(sha, /^[0-9a-f]{64}$/);
  for (const image of Object.values(PINS.images)) assert.match(image, /@sha256:[0-9a-f]{64}$/);
});

test('kit 3 and its goals are enough to open stage 2', () => {
  const stageOne = model.milestones.filter((m) => m.stage === 1);
  const stage = model.stages.find((s) => s.number === 1);
  const kit = read('datapack/data/demo/function/kit3.mcfunction');
  const [given, lenses] = [/seed_core (\d+)/, /charged_lens (\d+)/].map((r) => Number(r.exec(kit)[1]));

  const goals = stageOneGoals(model);

  assert.ok(goals.length >= Math.ceil(stageOne.length * stage.threshold));
  assert.equal(given + lenses, stage.module[0].count);
});

test('kit 3 completes each goal after the goals it requires', () => {
  const goals = stageOneGoals(model);

  for (const [i, key] of goals.entries()) {
    const { requires } = model.milestones.find((m) => m.key === key);
    assert.deepEqual(requires.filter((r) => !goals.slice(0, i).includes(r)), [], key);
  }
});

const packet = (id, body) => {
  const data = Buffer.alloc(14 + body.length);
  data.writeInt32LE(10 + body.length, 0); data.writeInt32LE(id, 4); data.write(body, 12);
  return data;
};
// `answer(body, id, socket)` writes what the server answers to one request.
async function withConsole(answer, run) {
  const server = net.createServer((socket) => { socket.on('error', () => {}); socket.on('data', (d) => answer(d.toString('utf8', 12, d.length - 2), d.readInt32LE(4), socket)); });
  await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
  try { return await run(server.address().port); } finally { server.close(); }
}

test('the console sends the commands in order and joins an answer split over several packets', async () => {
  const seen = [];
  const answer = (body, id, socket) => {
    if (body) seen.push(body);
    if (body === 'help') { socket.write(packet(id, 'part one, ')); socket.write(packet(id, 'part two')); } else socket.write(packet(id, `ok ${body}`));
  };

  const replies = await withConsole(answer, (port) => rcon(['help', 'list'], 'pw', port));

  assert.deepEqual(seen, ['pw', 'help', 'list']);
  assert.deepEqual(replies, ['part one, part two', 'ok list']);
});

test('stopping the server succeeds although it closes the console', async () => {
  const answer = (body, id, socket) => { if (body === 'stop') socket.end(packet(id, 'Stopping')); else socket.write(packet(id, 'ok')); };

  assert.deepEqual(await withConsole(answer, (port) => rcon(['stop'], 'pw', port)), ['Stopping']);
});

test('the console fails instead of waiting for ever when the server goes away or refuses the password', async () => {
  await assert.rejects(withConsole((body, id, socket) => socket.end(), (port) => rcon(['stop'], 'pw', port)), /closed the console/);
  await assert.rejects(withConsole((body, id, socket) => socket.write(packet(-1, '')), (port) => rcon(['stop'], 'bad', port)), /wrong console password/);
});

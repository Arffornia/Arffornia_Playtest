// `playtest demo`: what the frozen demo installs and how its checkpoints work. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import { goalFunctions, packFiles, PINS, rcon, serverProperties } from '../kit/lib/demo.mjs';

const read = (file) => fs.readFileSync(new URL(`../kit/demo/${file}`, import.meta.url), 'utf8');
const model = JSON.parse(read('model.json'));

test('the demo server only listens on this machine, because it does not check accounts', () => {
  const properties = serverProperties('secret').split('\n');

  assert.ok(properties.includes('online-mode=false'));
  assert.ok(properties.includes('server-ip=127.0.0.1'));
});

test('the demo never installs the proxy forwarding or the operators of the shared pack', () => {
  const lock = { files: { 'modrinth:tdpr4TRc': { path: 'mods/forwarding.jar' }, 'modrinth:create': { path: 'mods/create.jar' } } };
  const index = { files: [{ path: 'ops.json' }, { path: 'config/neoforwarding-server.toml' }, { path: 'config/create.toml' }] };

  const { mods, config } = packFiles(index, lock);

  assert.deepEqual(mods.map((m) => m.path), ['mods/create.jar']);
  assert.deepEqual(config.map((f) => f.path), ['config/create.toml']);
});

test('goals are completed one after the other and the chain ends by untagging the player', () => {
  const functions = goalFunctions(['4', '7']);

  assert.match(functions.objectif_0, /\{id:4\}\nschedule function demo:objectif_1 2s/);
  assert.match(functions.objectif_1, /\{id:7\}\ntag @a remove objectifs/);
});

test('every download is pinned by a digest', () => {
  assert.match(PINS.provisioning, /^[0-9a-f]{40}$/);
  for (const sha of Object.values(PINS.mods.sha256)) assert.match(sha, /^[0-9a-f]{64}$/);
  for (const image of Object.values(PINS.images)) assert.match(image, /@sha256:[0-9a-f]{64}$/);
});

test('kit 3 and the goal chain are enough to open stage 2', () => {
  const stageOne = model.milestones.filter((m) => m.stage === 1).length;
  const stage = model.stages.find((s) => s.number === 1);
  const given = Number(/seed_core (\d+)/.exec(read('datapack/data/demo/function/kit3.mcfunction'))[1]);
  const lenses = Number(/charged_lens (\d+)/.exec(read('datapack/data/demo/function/kit3.mcfunction'))[1]);

  assert.ok(stageOne - 1 >= Math.ceil(stageOne * stage.threshold));
  assert.equal(given + lenses, stage.module[0].count);
});

test('the console client logs in, then sends the commands in order', async () => {
  const seen = [];
  const reply = (socket, id, body) => {
    const packet = Buffer.alloc(14 + body.length);
    packet.writeInt32LE(10 + body.length, 0); packet.writeInt32LE(id, 4); packet.write(body, 12);
    socket.write(packet);
  };
  const server = net.createServer((socket) => socket.on('data', (d) => {
    const body = d.toString('utf8', 12, d.length - 2);
    seen.push(body);
    reply(socket, 7, `ok ${body}`);
  }));
  await new Promise((done) => server.listen(0, '127.0.0.1', done));

  const replies = await rcon(['list', 'stop'], 'pw', server.address().port);
  server.close();

  assert.deepEqual(seen, ['pw', 'list', 'stop']);
  assert.deepEqual(replies, ['ok list', 'ok stop']);
});

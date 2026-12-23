// `playtest demo visit`: the functions and world files written from kit/demo/visit.json. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { formedSmelter, visitFunctions, visitWorldFiles } from '../kit/lib/visit.mjs';
import { stageOneGoals } from '../kit/lib/demo.mjs';

const read = (file) => JSON.parse(fs.readFileSync(new URL(`../kit/demo/${file}`, import.meta.url), 'utf8'));
const visit = read('visit.json');
const model = read('model.json');
const LAYOUT = `phase 1 y 0\nII${'.'.repeat(17)}\nphase 2 y 3\n${'.'.repeat(18)}P\n`;
const goalIds = [11, 12, 13, 14, 15, 16];
const functions = visitFunctions(visit, { progression: 7, goalIds, layout: LAYOUT });

test('every stop has a command, a place, one instruction and one question', () => {
  assert.deepEqual(visit.stops.map((s) => s.n), visit.stops.map((_, i) => i + 1));
  for (const stop of visit.stops) {
    assert.ok(functions[`stop_${stop.n}`], stop.title);
    assert.equal(stop.stand.length, 5, stop.title);
    assert.ok(stop.do && stop.judge.includes('?') && stop.minutes, stop.title);
  }
});

test('every function a function calls exists', () => {
  const known = new Set([...Object.keys(functions), 'goal']);

  for (const [name, text] of Object.entries(functions)) {
    for (const [, called] of text.matchAll(/function demo:(\w+)/g)) assert.ok(known.has(called), `${name} calls ${called}`);
  }
});

test('a stop that needs a progression resets it first and gives its items last', () => {
  assert.match(functions.stop_5, /schedule function demo:reset_progression/);
  assert.doesNotMatch(functions.stop_5, /^give /m);
  assert.deepEqual(goalIds.map((_, i) => /\{id:(\d+)\}/.exec(functions[`stop_5_goal_${i}`])[1]), goalIds.map(String));
  assert.match(functions.stop_5_goal_5, /schedule function demo:stop_5_done/);
  assert.match(functions.stop_5_ready, /^give @s arffornia:seed_core 32$/m);
});

test('leaving for another stop cancels what the last one still had to do', () => {
  const scheduled = Object.entries(functions).filter(([name]) => /^stop_/.test(name))
    .flatMap(([, text]) => [...text.matchAll(/schedule function demo:(\w+)/g)].map((m) => m[1])).filter((name) => name !== 'sweep');

  for (const name of scheduled) assert.ok(functions.visit_leave.includes(`schedule clear demo:${name}\n`), name);
});

test('the Noyau stop gives the module and the goals that open stage 2', () => {
  const stop = visit.stops.find((s) => s.goals > 0);
  const stage = model.stages.find((s) => s.number === 1);

  assert.equal(stop.goals, stageOneGoals(model).length);
  assert.deepEqual(stop.items, stage.module.map((m) => [m.item, m.count]));
});

test('the delivery stop gives exactly what its goal asks', () => {
  const stop = visit.stops.find((s) => s.goals === 0);
  const first = model.milestones.find((m) => m.stage === 1 && !m.requires.length);

  assert.deepEqual(stop.items, first.validation.items.map((i) => [i.item, i.count]));
});

test('a formed Smelter lists its 26 other blocks and every one of them points back to it', () => {
  const commands = formedSmelter({ at: [10, -60, 20], items: [[0, 'minecraft:iron_ingot', 2]] }, 7);

  const master = commands.at(-1);
  assert.match(master, /^setblock 11 -59 20 arffornia:smelter\[facing=north\].*linkedProgressionId:7L.*Slot:0,id:"minecraft:iron_ingot",count:2/);
  assert.equal(master.match(/\[I;/g).length, 26);
  assert.equal(commands.filter((c) => c.includes('master:[I;11,-59,20]')).length, 26);
});

test('the Elevator stands around its controller as the layout of the mod says', () => {
  const [x, y, z] = visit.elevator;

  assert.ok(functions.visit_elevator.includes(`setblock ${x - 9} ${y} ${z} arffornia:space_elevator_part_block[look=iron]`));
  assert.ok(functions.visit_elevator.includes(`setblock ${x + 9} ${y + 3} ${z} arffornia:space_elevator_part_block[look=port]`));
  assert.throws(() => visitFunctions(visit, { progression: 7, goalIds, layout: '' }), /layout is empty/);
});

test('the player arrives with the welcome card answered and the server knows the Elevator', () => {
  const files = visitWorldFiles(visit, { uuid: 'some-uuid', progression: 7 });
  const elevators = zlib.gunzipSync(files['data/arffornia_placed_elevators.dat']);

  const progression = elevators.indexOf('progression') + 'progression'.length;
  assert.equal(elevators.readBigInt64BE(progression), 7n);
  assert.ok(zlib.gunzipSync(files['playerdata/some-uuid.dat']).includes('welcome_choice'));
});

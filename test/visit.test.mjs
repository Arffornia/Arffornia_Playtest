// `playtest demo visit`: the functions and world files written from kit/demo/visit.json. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { formedSmelter, visitFunctions, visitOps, visitWorldFiles } from '../kit/lib/visit.mjs';

const shipped = JSON.parse(fs.readFileSync(new URL('../kit/demo/visit.json', import.meta.url), 'utf8'));
const LAYOUT = `phase 1 y 0\nII${'.'.repeat(17)}\nphase 2 y 3\n${'.'.repeat(18)}P\n`;
const context = { progression: 7, goalIds: [11, 12, 13, 14, 15, 16], layout: LAYOUT };
const stop = (n, more = {}) => ({ n, title: `stop ${n}`, minutes: 1, do: 'Look.', judge: 'Good?', stand: [n * 100, -60, 0, 0, 0], sign: [n * 100, -57, 4], ...more });
const fixture = (...stops) => ({ title: 'A visit', hub: { stand: [0, -60, 0, 0, 0], sign: [0, -57, 4], area: [-9, -9, 9, 9] }, elevator: [900, -60, 0], stops });
const example = fixture(stop(1, { area: [90, -9, 110, 9], blocks: ['setblock 100 -60 5 minecraft:stone'] }), stop(2, { goals: 0, items: [['minecraft:dirt', 4]] }), stop(3, { goals: 3, elevator: true, items: [['minecraft:stone', 2]] }));
const functions = visitFunctions(example, context);

test('the shipped visit can be generated and asks a question at every stop', () => {
  const generated = visitFunctions(shipped, context);

  for (const s of shipped.stops) {
    assert.ok(generated[`stop_${s.n}`], s.title);
    assert.match(s.judge, /\?/, s.title);
  }
});

test('every function a function calls exists', () => {
  for (const visit of [shipped, example]) {
    const generated = visitFunctions(visit, context);
    const known = new Set([...Object.keys(generated), 'goal']);
    for (const [name, text] of Object.entries(generated)) {
      for (const [, called] of text.matchAll(/function demo:(\w+)/g)) assert.ok(known.has(called), `${name} calls ${called}`);
    }
  }
});

test('a stop that needs a progression resets it first and gives its items last', () => {
  assert.match(functions.stop_3, /schedule function demo:reset_progression/);
  assert.doesNotMatch(functions.stop_3, /^give /m);
  assert.deepEqual([0, 1, 2].map((i) => /\{id:(\d+)\}/.exec(functions[`stop_3_goal_${i}`])[1]), ['11', '12', '13']);
  assert.match(functions.stop_3_goal_2, /schedule function demo:stop_3_done/);
  assert.match(functions.stop_3_ready, /^give @s minecraft:stone 2$/m);
});

test('leaving for another stop cancels what the last one still had to do', () => {
  const scheduled = Object.entries(functions).filter(([name]) => /^stop_/.test(name))
    .flatMap(([, text]) => [...text.matchAll(/schedule function demo:(\w+)/g)].map((m) => m[1])).filter((name) => name !== 'sweep');

  for (const name of scheduled) assert.ok(functions.visit_leave.includes(`schedule clear demo:${name}\n`), name);
});

test('the player starts in creative, and no stop changes the mode they chose since', () => {
  for (const visit of [shipped, example]) {
    const generated = visitFunctions(visit, context);
    const changing = Object.entries(generated).filter(([, text]) => /^(?!tellraw).*gamemode /m.test(text)).map(([name]) => name);

    assert.deepEqual(changing, ['visit_enter']);
    assert.match(generated.visit_enter, /^gamemode creative @s$/m);
  }
});

test('the player is an operator who may use every command', () => {
  assert.deepEqual(JSON.parse(visitOps('some-uuid')), [{ uuid: 'some-uuid', name: 'Visiteur', level: 4, bypassesPlayerLimit: false }]);
});

test('a visit that could not work is refused, naming the stop', () => {
  const refused = [
    [stop(2), /stop 2: its n must be 1/],
    [stop(1, { judge: '' }), /stop 1: judge missing/],
    [stop(1, { blocks: ['setblock 1 1 1 minecraft:stone'] }), /stop 1: blocks and smelters need an area/],
    [stop(1, { area: [890, -5, 910, 5] }), /stop 1: its area would empty the Elevator/],
    [stop(1, { area: [0, 0, 60, 60] }), /stop 1: its area is too large/],
    [stop(1, { goals: 7 }), /stop 1: only 6 goals/],
  ];

  for (const [wrong, message] of refused) assert.throws(() => visitFunctions(fixture(wrong), context), message);
  assert.throws(() => visitFunctions({ ...example, elevator: undefined }, context), /needs a title, a hub, an elevator/);
});

test('a formed Smelter lists its 26 other blocks and every one of them points back to it', () => {
  const commands = formedSmelter({ at: [10, -60, 20], items: [[0, 'minecraft:iron_ingot', 2]] }, 7);

  const master = commands.at(-1);
  assert.match(master, /^setblock 11 -59 20 arffornia:smelter\[facing=north\].*linkedProgressionId:7L.*Slot:0,id:"minecraft:iron_ingot",count:2/);
  assert.equal(master.match(/\[I;/g).length, 26);
  assert.equal(commands.filter((c) => c.includes('master:[I;11,-59,20]')).length, 26);
});

test('a Smelter shown at work is filled again before it runs out, at the block that holds its load', () => {
  const machine = { at: [10, -60, 20], items: [[0, 'minecraft:iron_ingot', 64]], fuel: [[0, 'minecraft:coal', 32]] };
  const refills = (more) => visitFunctions(fixture(stop(1, { area: [5, 15, 15, 25], smelters: [{ ...machine, ...more }] })), context).visit_refill;

  assert.match(refills({ keepsWorking: true }), /^execute if block 11 -59 20 arffornia:smelter run data modify block 11 -59 20 inventory\.Items set value \[\{Slot:0,id:"minecraft:iron_ingot",count:64\}\]$/m);
  assert.match(refills({ keepsWorking: true }), /data modify block 11 -59 20 fuel\.Items set value \[\{Slot:0,id:"minecraft:coal",count:32\}\]\nschedule function demo:visit_refill 240s\n$/);
  assert.doesNotMatch(refills({}), /data modify/);
  assert.throws(() => refills({ keepsWorking: true, fuel: [] }), /keeps working needs items and fuel/);
});

test('a reload fills the Smelters again at once, so that an old load does not run out', () => {
  assert.match(visitFunctions(fixture(stop(1)), context).visit_load, /^schedule function demo:visit_refill 5s$/m);
});

test('the shipped visit keeps the Smelters it calls running at work', () => {
  const running = shipped.stops.flatMap((s) => (s.smelters ?? []).filter((m) => m.keepsWorking).map((m) => [s.n, m.at[0]]));

  assert.deepEqual(running, [[1, 135], [3, 299]]);
});

test('the Elevator stands around its controller as the layout of the mod says', () => {
  const [x, y, z] = example.elevator;

  assert.ok(functions.visit_elevator.includes(`setblock ${x - 9} ${y} ${z} arffornia:space_elevator_part_block[look=iron]`));
  assert.ok(functions.visit_elevator.includes(`setblock ${x + 9} ${y + 3} ${z} arffornia:space_elevator_part_block[look=port]`));
  assert.throws(() => visitFunctions(example, { ...context, layout: '' }), /layout is empty/);
});

test('the player arrives with the welcome card answered and the server knows the Elevator', () => {
  const files = visitWorldFiles(example, { uuid: 'some-uuid', progression: 7 });
  const elevators = zlib.gunzipSync(files['data/arffornia_placed_elevators.dat']);

  const progression = elevators.indexOf('progression') + 'progression'.length;
  assert.equal(elevators.readBigInt64BE(progression), 7n);
  assert.ok(zlib.gunzipSync(files['playerdata/some-uuid.dat']).includes('welcome_choice'));
});

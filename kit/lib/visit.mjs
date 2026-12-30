// The inspection visit of `playtest demo visit`: turns kit/demo/visit.json into the functions of the demo datapack.
// Each stop is one `/trigger stop set <n>`: it rebuilds its spot, gives its items and says what to do and to judge.
import { doubles, ints, long, nbtFile } from './nbt.mjs';

const DATA_VERSION = 3955;
const GROUND = -60;
export const PLAYER = 'Visiteur';

// Three north-to-south rows per layer, from the ground up: the layout of the mod's multiblock/smelter structure.
const SMELTER = {
  trigger: [1, 1, 0],
  layers: [['cfc', 'occ', 'ccc'], ['b#b', 'bmb', 'bbb'], ['bbb', 'bib', 'bbb']],
  blocks: {
    '#': ['arffornia:smelter_controller', { facing: 'north' }],
    c: ['arffornia:machine_casing'],
    f: ['arffornia:firebox', { facing: 'north', working: 'false' }],
    o: ['arffornia:item_output_port', { facing: 'west', working: 'false' }],
    i: ['arffornia:item_input_port', { facing: 'up', working: 'false' }],
    b: ['minecraft:bricks'],
    m: ['minecraft:magma_block'],
  },
};
const LOOKS = { S: 'stone_bricks', I: 'iron', C: 'copper', M: 'smooth_stone', G: 'glass', R: 'redstone', T: 'rod', P: 'port' };

const blockState = ([name, properties]) => `{Name:"${name}"${properties ? `,Properties:{${Object.entries(properties).map(([k, v]) => `${k}:"${v}"`).join(',')}}` : ''}}`;
const stacks = (list) => list.map(([slot, id, count]) => `{Slot:${slot},id:"${id}",count:${count}}`).join(',');

// A Smelter as the Wrench leaves it, its lowest north-west corner at `at` and its front to the north.
export function formedSmelter({ at: [x, y, z], items = [], fuel = [] }, progression) {
  const cells = SMELTER.layers.flatMap((rows, dy) => rows.flatMap((row, dz) => [...row].map((key, dx) => ({ key, at: [x + dx, y + dy, z + dz] }))));
  const master = cells.find((c) => c.key === '#');
  const parts = cells.filter((c) => c !== master);
  const position = (c) => `[I;${c.at.join(',')}]`;
  return [
    ...parts.map((c) => `setblock ${c.at.join(' ')} arffornia:multiblock_part{original:${blockState(SMELTER.blocks[c.key])},master:${position(master)}}`),
    `setblock ${master.at.join(' ')} arffornia:smelter[facing=north]{original:${blockState(SMELTER.blocks['#'])},parts:[${parts.map(position).join(',')}],units:1,fireboxes:1,layout:2,`
      + `linkedProgressionId:${progression}L,inputs:3,inventory:{Size:5,Items:[${stacks(items)}]},fuel:{Size:1,Items:[${stacks(fuel)}]}}`,
  ];
}

// Fills a Smelter that must be seen at work again and empties its output: a full load lasts 5 min 20, less than some visits.
// Each refill stops the machine for one tick, so it comes as late as the load allows.
function refill({ at: [x, y, z], items = [], fuel = [] }) {
  const [dx, dy, dz] = SMELTER.trigger;
  const master = `${x + dx} ${y + dy} ${z + dz}`;
  return Object.entries({ 'inventory.Items': items, 'fuel.Items': fuel })
    .map(([path, list]) => `execute if block ${master} arffornia:smelter run data modify block ${master} ${path} set value [${stacks(list)}]`);
}

// The finished Space Elevator from the cells of the mod's own layout.txt, its controller at `at`, facing north.
export function builtElevator(layout, [x, y, z], progression) {
  const cells = [];
  let height = 0; let row = 0;
  for (const line of layout.split('\n')) {
    const header = /^phase \d+ y (\d+)$/.exec(line);
    if (header) { height = Number(header[1]); row = 0; } else if (/^[.A-Z]{19}$/.test(line)) {
      for (const [i, key] of [...line].entries()) {
        if (key === '.') continue;
        if (!LOOKS[key]) throw new Error(`the Elevator layout has an unknown look ${key}`);
        cells.push(`setblock ${x + i - 9} ${y + height} ${z + row} arffornia:space_elevator_part_block[look=${LOOKS[key]}]`);
      }
      row++;
    }
  }
  if (!cells.length) throw new Error('the Elevator layout is empty');
  return [...cells, `setblock ${x} ${y + 1} ${z} arffornia:space_elevator_part_block[look=console]`,
    `setblock ${x} ${y} ${z} arffornia:space_elevator[facing=north]{linkedProgressionId:${progression}L,phase:3,paidPhases:0}`];
}

const quoted = (component) => `'${JSON.stringify(component).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
const label = ([x, y, z], component, width = 200) => `summon minecraft:text_display ${x} ${y} ${z} {Tags:["visit"],billboard:"center",line_width:${width},brightness:{sky:15,block:15},text:${quoted(component)}}`;
const say = (component) => `tellraw @s ${JSON.stringify(component)}`;
const link = (stop, text) => ({ text: `[${text}]`, color: 'aqua', underlined: true, clickEvent: { action: 'run_command', value: `/trigger stop set ${stop}` } });

const sign = (stop) => [
  { text: `Arrêt ${stop.n} : ${stop.title}\n`, color: 'gold', bold: true },
  { text: `${stop.do}\n`, color: 'white', bold: false },
  { text: stop.judge, color: 'yellow', bold: false },
];

function scene(stop, progression) {
  const { area } = stop;
  if (!area) return [];
  const [x1, z1, x2, z2] = area;
  const box = `${x1} ${GROUND} ${z1} ${x2} ${GROUND + 8} ${z2}`;
  return [
    // A formed machine that is removed puts its blocks back, so the first pass leaves some behind.
    `fill ${box} minecraft:air`, `fill ${box} minecraft:air`,
    `fill ${x1} ${GROUND - 1} ${z1} ${x2} ${GROUND - 1} ${z2} minecraft:light_gray_concrete`,
    ...(stop.blocks ?? []),
    ...(stop.smelters ?? []).flatMap((s) => formedSmelter(s, progression)),
  ];
}

function checkVisit({ title, hub, elevator, stops }, goalCount) {
  if (!title || !hub || !elevator || !stops?.length) throw new Error('visit.json needs a title, a hub, an elevator and stops');
  stops.forEach((stop, i) => {
    const wrong = (problem) => { throw new Error(`visit.json, stop ${stop.n ?? i + 1}: ${problem}`); };
    const missing = ['title', 'minutes', 'do', 'judge', 'stand', 'sign'].filter((key) => !stop[key]);
    if (stop.n !== i + 1) wrong(`its n must be ${i + 1}`);
    if (missing.length) wrong(`${missing.join(', ')} missing`);
    if (stop.smelters?.some((s) => s.keepsWorking && !(s.items?.length && s.fuel?.length))) wrong('a Smelter that keeps working needs items and fuel');
    if (stop.goals > goalCount) wrong(`only ${goalCount} goals can be completed`);
    if (!stop.area) return (stop.blocks || stop.smelters) && wrong('blocks and smelters need an area');
    const [x1, z1, x2, z2] = stop.area;
    const [ex, , ez] = elevator;
    if ((x2 - x1 + 1) * (z2 - z1 + 1) * 9 > 32768) wrong('its area is too large for one fill command');
    if (x1 <= ex + 14 && x2 >= ex - 14 && z1 <= ez + 22 && z2 >= ez - 12) wrong('its area would empty the Elevator');
  });
}

// `goalIds`: the website ids of the stage 1 goals, in the order they can be completed.
export function visitFunctions(visit, { progression, goalIds, layout }) {
  checkVisit(visit, goalIds.length);
  const { stops, elevator, hub } = visit;
  const functions = {};
  const put = (name, lines) => { functions[name] = `${lines.join('\n')}\n`; };
  const last = Math.max(...stops.map((s) => s.n));

  for (const stop of stops) {
    const id = `stop_${stop.n}`;
    const [x, y, z, yaw, pitch] = stop.stand;
    const ready = [
      ...(stop.items ?? []).map(([item, count]) => `give @s ${item} ${count}`),
      ...(stop.run ?? []),
      // Resetting the progression tells the player to log in again: push that line out of sight.
      ...(stop.goals === undefined ? [] : [say({ text: '\n'.repeat(18) })]),
      say(['', { text: `\nArrêt ${stop.n} : ${stop.title}. `, color: 'gold', bold: true }, { text: stop.do }, { text: ` ${stop.judge} `, color: 'yellow' },
        stop.n < last ? link(stop.n + 1, 'suivant') : '', ' ', link(stop.n, 'recommencer'), ' ', link(0, 'accueil')]),
    ];
    put(id, [
      'clear @s', 'effect give @s minecraft:instant_health', 'effect give @s minecraft:saturation 1 10', 'kill @e[type=minecraft:text_display,tag=visit]',
      ...scene(stop, progression), ...(stop.labels ?? []).map(([at, text]) => label(at, { text }, 85)),
      ...(stop.elevator ? [`execute unless block ${elevator.join(' ')} arffornia:space_elevator run function demo:visit_elevator`, `data merge block ${elevator.join(' ')} {inventory:{Size:70,Items:[]},noyau:[]}`] : []),
      label(stop.sign, sign(stop)),
      `execute in minecraft:overworld run tp @s ${x} ${y} ${z} ${yaw} ${pitch}`,
      // What was in the machines falls out when they are removed, one tick later for some.
      'schedule function demo:sweep 2t',
      ...(stop.goals === undefined ? ready : [
        'title @s actionbar {"text":"Préparation, quelques secondes","color":"gold"}',
        'schedule function demo:reset_progression 5t', `schedule function demo:${id}_goal_0 3s`]),
    ]);
    if (stop.goals !== undefined) {
      const ids = goalIds.slice(0, stop.goals);
      const next = (i) => (i < ids.length ? `schedule function demo:${id}_goal_${i} 1s` : `schedule function demo:${id}_done 1s`);
      put(`${id}_goal_0`, ids.length ? [`execute as @a run function demo:goal {id:${ids[0]}}`, next(1)] : [next(0)]);
      ids.slice(1).forEach((goal, i) => put(`${id}_goal_${i + 1}`, [`execute as @a run function demo:goal {id:${goal}}`, next(i + 2)]));
      put(`${id}_done`, [`execute as @a at @s run function demo:${id}_ready`]);
      put(`${id}_ready`, ready);
    }
  }

  const [hx, hy, hz, yaw, pitch] = hub.stand;
  const list = stops.map((s) => `${s.n}. ${s.title} (${s.minutes} min)`).join('\n');
  put('stop_0', [
    'clear @s', 'kill @e[type=minecraft:text_display,tag=visit]',
    ...scene({ area: hub.area }),
    label(hub.sign, [{ text: `${visit.title}\n`, color: 'gold', bold: true }, { text: `${list}\n`, color: 'white', bold: false }, { text: 'T, puis /trigger stop set 1', color: 'yellow', bold: false }], 260),
    `execute in minecraft:overworld run tp @s ${hx} ${hy} ${hz} ${yaw} ${pitch}`,
    say(['', { text: `\n${visit.title}`, color: 'gold', bold: true }, { text: '\nLa visite commence en opérateur et en créatif. /gamemode survival passe en survie, et ton mode est gardé à chaque arrêt.', color: 'gray' }, { text: '\nOuvre le chat (T) et clique un arrêt :' },
      ...stops.flatMap((s) => ['\n', link(s.n, `${s.n}`), ` ${s.title}, ${s.minutes} min`])]),
  ]);

  // Leaving the tour gives the player back a moment later, and starts the first steps, left in turn.
  const leave = (tutorial, who = '') => `execute ${who}if data entity @s "neoforge:attachments"."arffornia:tutorials".tutorials."arffornia:${tutorial}"{status:"in_progress"} run tutorial leave`;
  put('visit_go', [leave('first_steps', 'as @a[scores={visit_to=0..}] ')].concat(stops.concat({ n: 0 }).map((s) => `execute as @a[scores={visit_to=${s.n}}] at @s run function demo:stop_${s.n}`), 'scoreboard players reset @a visit_to'));
  put('visit_leave', [
    ...stops.filter((s) => s.goals !== undefined).flatMap((s) => [...Array(Math.max(1, s.goals)).keys()].map((i) => `schedule clear demo:stop_${s.n}_goal_${i}`).concat(`schedule clear demo:stop_${s.n}_done`)),
    'schedule clear demo:reset_progression',
    'scoreboard players operation @s visit_to = @s stop',
    leave('new_player'), leave('first_steps'),
    'schedule function demo:visit_go 1s',
  ]);
  put('visit_tick', [
    'scoreboard players enable @a stop',
    'execute as @a[tag=!visit_in] run function demo:visit_enter',
    `execute as @a[scores={stop=0..${last}}] run function demo:visit_leave`,
    'scoreboard players set @a stop -1',
  ]);
  put('visit_enter', ['tag @s add visit_in', 'gamemode creative @s', 'recipe give @s *', 'scoreboard players set @s stop 0']);
  put('visit_load', [
    'scoreboard objectives add stop trigger', 'scoreboard objectives add visit_to dummy',
    'gamerule doImmediateRespawn true', 'gamerule keepInventory true', 'gamerule announceAdvancements false',
    ...[hub, ...stops].filter((s) => s.area).map(({ area: [x1, z1, x2, z2] }) => `forceload add ${x1} ${z1} ${x2} ${z2}`),
    `forceload add ${elevator[0] - 16} ${elevator[2] - 16} ${elevator[0] + 16} ${elevator[2] + 32}`,
    'schedule function demo:visit_elevator 2s', 'schedule function demo:visit_refill 240s',
  ]);
  put('visit_refill', [
    ...stops.flatMap((stop) => stop.smelters ?? []).filter((s) => s.keepsWorking).flatMap(refill),
    'schedule function demo:visit_refill 240s']);
  put('visit_elevator', [
    `fill ${elevator[0] - 14} ${GROUND - 1} ${elevator[2] - 12} ${elevator[0] + 14} ${GROUND - 1} ${elevator[2] + 22} minecraft:light_gray_concrete`,
    ...builtElevator(layout, elevator, progression)]);
  put('reset_progression', ['arffornia admin reset @a[limit=1] all', 'arffornia admin reset @a[limit=1] all confirm']);
  put('sweep', ['kill @e[type=minecraft:item]', 'kill @e[type=minecraft:experience_orb]']);
  return functions;
}

// Owner decision 2026-12-24: a demo starts as an operator and in creative. `visit_enter` sets the mode, once.
export const visitOps = (uuid) => `${JSON.stringify([{ uuid, name: PLAYER, level: 4, bypassesPlayerLimit: false }], null, 2)}\n`;

// The player arrives as someone who already answered the welcome card, and the server knows the Elevator that no
// player placed: both are read from the world's files only.
export function visitWorldFiles(visit, { uuid, progression }) {
  const [x, y, z] = visit.hub.stand;
  return {
    [`playerdata/${uuid}.dat`]: nbtFile({ DataVersion: DATA_VERSION, Pos: doubles([x, y, z]), Dimension: 'minecraft:overworld',
      'neoforge:attachments': { 'arffornia:tutorials': { welcome_choice: 'closed' } } }),
    'data/arffornia_placed_elevators.dat': nbtFile({ DataVersion: DATA_VERSION, data: { elevators: [
      { progression: long(progression), pos: { dimension: 'minecraft:overworld', pos: ints(visit.elevator) }, phase: 3 }] } }),
  };
}

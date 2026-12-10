// The pack's server in the game's multiplayer list (game/servers.dat, uncompressed NBT). The player's other entries are
// kept as they are; ours is found by its name and gets the current address.
const fsp = require('fs/promises');
const path = require('path');

const NAME = 'The Last New Year';
const [END, BYTE, STRING, LIST, COMPOUND] = [0, 1, 8, 9, 10];
// payload sizes of the numbers (byte, short, int, long, float, double) and element sizes of the number arrays
const FIXED = { 1: 1, 2: 2, 3: 4, 4: 8, 5: 4, 6: 8 };
const ARRAY = { 7: 1, 11: 4, 12: 8 };

// numbers, arrays and strings stay raw bytes: nothing is ever re-encoded that we did not change
function read(buf, at, type) {
  if (FIXED[type]) return [buf.subarray(at, at + FIXED[type]), at + FIXED[type]];
  if (ARRAY[type]) {
    const end = at + 4 + buf.readInt32BE(at) * ARRAY[type];
    return [buf.subarray(at, end), end];
  }
  if (type === STRING) {
    const end = at + 2 + buf.readUInt16BE(at);
    return [buf.subarray(at, end), end];
  }
  if (type === LIST) {
    const of = buf[at], items = [];
    let count = buf.readInt32BE(at + 1), value;
    at += 5;
    while (count-- > 0) { [value, at] = read(buf, at, of); items.push(value); }
    return [{ of, items }, at];
  }
  if (type !== COMPOUND) throw new Error('unknown NBT tag ' + type);
  const tags = [];
  while (buf[at] !== END) {
    const t = buf[at];
    let name, value;
    [name, at] = read(buf, at + 1, STRING);
    [value, at] = read(buf, at, t);
    tags.push({ type: t, name: text(name), value });
  }
  return [tags, at + 1];
}

function write(type, value) {
  if (type === LIST) {
    const head = Buffer.alloc(5);
    head[0] = value.of;
    head.writeInt32BE(value.items.length, 1);
    return Buffer.concat([head, ...value.items.map((v) => write(value.of, v))]);
  }
  if (type === COMPOUND) {
    return Buffer.concat([...value.map((t) => Buffer.concat([Buffer.of(t.type), str(t.name), write(t.type, t.value)])), Buffer.of(END)]);
  }
  return value;
}

const str = (s) => {
  const bytes = Buffer.from(s, 'utf8'), head = Buffer.alloc(2);
  head.writeUInt16BE(bytes.length);
  return Buffer.concat([head, bytes]);
};
const text = (raw) => raw.toString('utf8', 2);

async function ensureServer(gameDir, address) {
  const file = path.join(gameDir, 'servers.dat');
  let root = [];
  try {
    const buf = await fsp.readFile(file);
    root = read(buf, 3, COMPOUND)[0];     // 3: the root tag's type and its empty name
  } catch (e) {
    if (e.code !== 'ENOENT') return;      // an unreadable list is the player's: leave it alone
  }
  let list = root.find((t) => t.name === 'servers' && t.type === LIST);
  if (!list) root.push(list = { type: LIST, name: 'servers', value: { of: COMPOUND, items: [] } });
  const field = (entry, name) => entry.find((t) => t.name === name && t.type === STRING);
  let ours = list.value.items.find((e) => field(e, 'name') && text(field(e, 'name').value) === NAME);
  if (ours && field(ours, 'ip') && text(field(ours, 'ip').value) === address) return;
  if (!ours) {
    ours = [{ type: STRING, name: 'name', value: str(NAME) }, { type: BYTE, name: 'hidden', value: Buffer.of(0) }];
    list.value.of = COMPOUND;
    list.value.items.unshift(ours);
  }
  const ip = field(ours, 'ip');
  if (ip) ip.value = str(address);
  else ours.push({ type: STRING, name: 'ip', value: str(address) });
  await fsp.writeFile(file + '.tmp', Buffer.concat([Buffer.of(COMPOUND, 0, 0), write(COMPOUND, root)]));
  await fsp.rename(file + '.tmp', file);
}

module.exports = { ensureServer };

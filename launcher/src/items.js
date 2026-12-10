// Icons and armour textures of what the server says a player wears, taken from the installed pack itself:
// the mods' jars and the Minecraft client jar. Looked up once and kept for the launcher's lifetime.
const fsp = require('fs/promises');
const path = require('path');
const AdmZip = require('adm-zip');

const cache = new Map();     // "item ns:path" / "armor ns:name" -> { icon } / { layer1, layer2 }, only what was found
const missed = new Set();    // looked up everywhere without luck, for this set of jars
let jarsKey = '';

const split = (id) => (id.includes(':') ? id.split(':') : ['minecraft', id]);
const png = (zip, file) => {
  const entry = zip.getEntry(file);
  return entry ? 'data:image/png;base64,' + entry.getData().toString('base64') : null;
};
const json = (zip, file) => {
  const entry = zip.getEntry(file);
  if (!entry) return null;
  try { return JSON.parse(entry.getData().toString('utf8')); } catch { return null; }
};

function lookItem(zip, id, found) {
  const [ns, name] = split(id);
  const textures = json(zip, `assets/${ns}/models/item/${name}.json`)?.textures || {};
  const ref = textures.layer0 || textures.layer1 || textures.particle || textures.all || textures.texture;
  if (ref && !ref.startsWith('#')) {
    const [tns, tpath] = split(ref);
    found.icon = png(zip, `assets/${tns}/textures/${tpath}.png`);
  }
  found.icon ||= png(zip, `assets/${ns}/textures/item/${name}.png`);
}

function lookArmor(zip, id, found) {
  const [ns, name] = split(id);
  found.layer1 ||= png(zip, `assets/${ns}/textures/models/armor/${name}_layer_1.png`);
  found.layer2 ||= png(zip, `assets/${ns}/textures/models/armor/${name}_layer_2.png`);
}

async function jarList(gameDir, runtimeDir) {
  const list = async (dir) => (await fsp.readdir(dir).catch(() => [])).filter((f) => f.endsWith('.jar')).map((f) => path.join(dir, f));
  const versions = path.join(runtimeDir, 'versions');
  const client = [];
  for (const v of await fsp.readdir(versions).catch(() => [])) client.push(...await list(path.join(versions, v)));
  return [...client, ...await list(path.join(gameDir, 'mods'))];
}

// ids: item ids; armor: armour texture names. Returns { items: {id: {icon}}, armor: {tex: {layer1, layer2}} }
async function resolve(gameDir, runtimeDir, ids = [], armor = []) {
  const jars = await jarList(gameDir, runtimeDir);
  if (jars.join() !== jarsKey) { jarsKey = jars.join(); missed.clear(); }
  const wanted = [...ids.map((id) => ({ kind: 'item', id })), ...armor.map((id) => ({ kind: 'armor', id }))]
    .filter((w) => !cache.has(`${w.kind} ${w.id}`) && !missed.has(`${w.kind} ${w.id}`))
    .map((w) => ({ ...w, found: {} }));
  const done = (w) => (w.kind === 'item' ? w.found.icon : w.found.layer1 && w.found.layer2);
  for (const jar of jars) {
    const pending = wanted.filter((w) => !done(w));
    if (!pending.length) break;
    let zip;
    try { zip = new AdmZip(jar); } catch { continue; }
    for (const w of pending) {
      if (w.kind === 'item') lookItem(zip, w.id, w.found);
      else lookArmor(zip, w.id, w.found);
    }
    await new Promise((r) => setImmediate(r));    // the window must keep painting while 300 jars are read
  }
  for (const w of wanted) {
    const key = `${w.kind} ${w.id}`;
    if (Object.values(w.found).some(Boolean)) cache.set(key, w.found);
    else missed.add(key);
  }
  const pick = (kind, list) => Object.fromEntries(list.map((id) => [id, cache.get(`${kind} ${id}`) || {}]));
  return { items: pick('item', ids), armor: pick('armor', armor) };
}

module.exports = { resolve };

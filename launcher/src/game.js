// Java, Minecraft, NeoForge: install and launch.
//
// Folder layout (inside the folder the player picked):
//   game/      the game directory: mods, config, saves, resourcepacks, shaderpacks...
//   runtime/   versions, libraries, assets and Java — shared machinery the player never touches
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const AdmZip = require('adm-zip');
const { download, sha1File, exists } = require('./pack');
const { fetchJson } = require('./http');

const VERSION_MANIFEST = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
const JAVA_RUNTIMES = 'https://launchermeta.mojang.com/v1/products/java-runtime/2ec0cc96c44e5a76b9c8b7c39df7210883d12871/all.json';
// Macs get Temurin instead of Mojang's Java: Mojang's 21.0.13.1 crashed in its own JIT compiler (Chunk::chop) on macOS 27
const MAC_JAVA = {
  component: 'java-runtime-delta',     // Mojang's name for Java 21
  dir: 'temurin-21.0.12.1+1-jre',
  url: 'https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.12.1%2B1/OpenJDK21U-jre_aarch64_mac_hotspot_21.0.12.1_1.tar.gz',
  sha256: 'dec50fc6f9fcd4fe3ae8cabf5a5fa68f6afc48841f7698e468e9aa5d54beed84',
  size: 48144965,
};
const ASSETS = 'https://resources.download.minecraft.net';
const NEOFORGE_MAVEN = 'https://maven.neoforged.net/releases/net/neoforged/neoforge';
// our copy of NeoForge's files (pack/mirror_neoforge.py), for networks that reach maven.neoforged.net badly:
// libraries by sha1, the installer by its file name
const NEOFORGE_MIRROR = 'https://github.com/Quris23/GENERATION/releases/download/neoforge';

const isMac = process.platform === 'darwin';
const isWin = process.platform === 'win32';
const osName = isMac ? 'osx' : isWin ? 'windows' : 'linux';
const javaPlatform = isMac ? (process.arch === 'arm64' ? 'mac-os-arm64' : 'mac-os')
  : isWin ? (process.arch === 'arm64' ? 'windows-arm64' : 'windows-x64') : 'linux';

// download a list of {url, dest, sha1, size} with a few parallel workers; skip files already correct
async function fetchAll(items, onBytes, workers = 8) {
  const todo = [];
  for (const it of items) {
    if (it.sha1 ? !((await exists(it.dest)) && (await sha1File(it.dest)) === it.sha1) : !(await exists(it.dest))) todo.push(it);
    else onBytes?.(it.size || 0);
  }
  const queue = [...todo];
  await Promise.all(Array.from({ length: workers }, async () => {
    for (let it; (it = queue.shift()); ) await download(it.url, it.dest, it.sha1, onBytes, it.mirror);
  }));
}

function rulesAllow(rules) {
  if (!rules) return true;
  let allow = false;
  for (const r of rules) {
    if (r.features) continue;
    const osOk = !r.os || ((!r.os.name || r.os.name === osName) && (!r.os.arch || r.os.arch === (process.arch === 'ia32' ? 'x86' : process.arch)));
    if (osOk) allow = r.action === 'allow';
  }
  return allow;
}

// ---- Java ----------------------------------------------------------------------------------------------------------------
async function installJava(runtimeDir, component, progress) {
  if (javaPlatform === 'mac-os-arm64' && component === MAC_JAVA.component) return installMacJava(runtimeDir, progress);
  const all = await fetchJson(JAVA_RUNTIMES);
  const entry = all[javaPlatform]?.[component]?.[0];
  if (!entry) throw new Error(`Mojang не предоставляет Java «${component}» для ${javaPlatform}`);
  const home = path.join(runtimeDir, 'java', component);
  const marker = path.join(home, '.version');
  const javaBin = isMac ? path.join(home, 'jre.bundle/Contents/Home/bin/java')
    : path.join(home, 'bin', isWin ? 'javaw.exe' : 'java');
  if ((await exists(marker)) && (await fsp.readFile(marker, 'utf8')) === entry.version.name && (await exists(javaBin)))
    return javaBin;

  const { files } = await fetchJson(entry.manifest.url);
  const items = [];
  const links = [];
  for (const [rel, f] of Object.entries(files)) {
    const dest = path.join(home, rel);
    if (f.type === 'directory') await fsp.mkdir(dest, { recursive: true });
    else if (f.type === 'file') items.push({ url: f.downloads.raw.url, dest, sha1: f.downloads.raw.sha1, size: f.downloads.raw.size, exec: f.executable });
    else if (f.type === 'link') links.push({ dest, target: f.target });
  }
  const total = items.reduce((s, i) => s + i.size, 0);
  let done = 0;
  await fetchAll(items, n => progress('Java', (done += n), total));
  for (const it of items) if (it.exec && !isWin) await fsp.chmod(it.dest, 0o755);
  for (const l of links) {
    await fsp.rm(l.dest, { force: true });
    await fsp.symlink(l.target, l.dest).catch(() => {});
  }
  await fsp.writeFile(marker, entry.version.name);
  return javaBin;
}

async function installMacJava(runtimeDir, progress) {
  const home = path.join(runtimeDir, 'java', MAC_JAVA.dir);
  const marker = path.join(home, '.version');       // written last: a half-unpacked Java is unpacked again
  const javaBin = path.join(home, 'Contents/Home/bin/java');
  if ((await exists(marker)) && (await exists(javaBin))) return javaBin;

  const archive = `${home}.tar.gz`;
  let done = 0;
  await download(MAC_JAVA.url, archive, null, n => progress('Java', (done += n), MAC_JAVA.size));
  if (crypto.createHash('sha256').update(await fsp.readFile(archive)).digest('hex') !== MAC_JAVA.sha256) {
    await fsp.rm(archive, { force: true });
    throw new Error('Скачанная Java повреждена (не совпала контрольная сумма), попробуйте ещё раз');
  }
  await fsp.rm(home, { recursive: true, force: true });
  await fsp.mkdir(home, { recursive: true });
  // the system tar keeps the archive's symlinks and executable bits
  await new Promise((resolve, reject) => execFile('/usr/bin/tar', ['-xzf', archive, '-C', home, '--strip-components=1'],
    err => (err ? reject(new Error(`Не удалось распаковать Java: ${err.message}`)) : resolve())));
  await fsp.rm(archive, { force: true });
  await fsp.writeFile(marker, MAC_JAVA.dir);
  return javaBin;
}

// ---- Minecraft -----------------------------------------------------------------------------------------------------------
async function installMinecraft(runtimeDir, mcVersion, progress) {
  const vdir = path.join(runtimeDir, 'versions', mcVersion);
  const vjsonPath = path.join(vdir, `${mcVersion}.json`);
  let v;
  if (await exists(vjsonPath)) v = JSON.parse(await fsp.readFile(vjsonPath, 'utf8'));
  else {
    const list = await fetchJson(VERSION_MANIFEST);
    const meta = list.versions.find(x => x.id === mcVersion);
    if (!meta) throw new Error(`Нет версии Minecraft ${mcVersion}`);
    v = await fetchJson(meta.url);
    await fsp.mkdir(vdir, { recursive: true });
    await fsp.writeFile(vjsonPath, JSON.stringify(v));
  }
  const items = [{ url: v.downloads.client.url, dest: path.join(vdir, `${mcVersion}.jar`), sha1: v.downloads.client.sha1, size: v.downloads.client.size }];
  for (const lib of v.libraries) {
    if (!rulesAllow(lib.rules)) continue;
    const a = lib.downloads?.artifact;
    if (a) items.push({ url: a.url, dest: path.join(runtimeDir, 'libraries', a.path), sha1: a.sha1, size: a.size });
    const nativeKey = lib.natives?.[osName]?.replace('${arch}', process.arch === 'ia32' ? '32' : '64');
    const n = nativeKey && lib.downloads?.classifiers?.[nativeKey];
    if (n) items.push({ url: n.url, dest: path.join(runtimeDir, 'libraries', n.path), sha1: n.sha1, size: n.size });
  }
  // assets
  const idxPath = path.join(runtimeDir, 'assets/indexes', `${v.assetIndex.id}.json`);
  await fetchAll([{ url: v.assetIndex.url, dest: idxPath, sha1: v.assetIndex.sha1 }]);
  const { objects } = JSON.parse(await fsp.readFile(idxPath, 'utf8'));
  for (const o of Object.values(objects)) {
    const h = o.hash;
    items.push({ url: `${ASSETS}/${h.slice(0, 2)}/${h}`, dest: path.join(runtimeDir, 'assets/objects', h.slice(0, 2), h), sha1: h, size: o.size });
  }
  const total = items.reduce((s, i) => s + (i.size || 0), 0);
  let done = 0;
  await fetchAll(items, n => progress('Minecraft', (done += n), total), 16);
  return v;
}

// The installer downloads its ~50 libraries itself, with Java's HTTP client, and on some networks (a proxy, an antivirus,
// Cloudflare turning away Java's user agent) that fails for every file from maven.neoforged.net ("Missing 31 libraries")
// although the same site opens in a browser. So we fetch every library the installer needs with our own downloader
// (resumable, sha1-checked) first; the installer then finds them in place and downloads nothing.
async function prefetchNeoForgeLibraries(installer, runtimeDir, progress) {
  const zip = new AdmZip(installer);
  const libs = [];
  for (const name of ['install_profile.json', 'version.json']) {
    const entry = zip.getEntry(name);
    if (entry) libs.push(...(JSON.parse(entry.getData().toString('utf8')).libraries || []));
  }
  const items = [];
  const seen = new Set();
  for (const lib of libs) {
    const a = lib.downloads?.artifact;
    if (!a?.url || !a.path || !a.sha1 || seen.has(a.path)) continue; // no url: the installer takes it from its own jar
    seen.add(a.path);
    items.push({ url: a.url, dest: path.join(runtimeDir, 'libraries', ...a.path.split('/')), sha1: a.sha1, size: a.size || 0,
      mirror: a.url.startsWith('https://maven.neoforged.net/') ? `${NEOFORGE_MIRROR}/${a.sha1}` : undefined });
  }
  const total = items.reduce((n, i) => n + i.size, 0) || 1;
  let done = 0;
  await fetchAll(items, n => progress('NeoForge', (done += n), total), 8);
}

// NeoForge's version json can be there while the installer died half way: the game then starts without the patched
// Minecraft jar ("minecraft [MISSING]" for every mod). That jar is what the installer produces last, so it tells whether
// the install really finished.
async function patchedClientExists(runtimeDir, vjson) {
  try {
    const v = JSON.parse(await fsp.readFile(vjson, 'utf8'));
    const args = (v.arguments?.game || []).filter(a => typeof a === 'string');
    const arg = name => args[args.indexOf(name) + 1];
    const mc = arg('--fml.mcVersion'), neoForm = arg('--fml.neoFormVersion');
    if (!mc || !neoForm) return true; // an unknown layout: do not reinstall on a guess
    const ver = `${mc}-${neoForm}`;
    return await exists(path.join(runtimeDir, 'libraries', 'net', 'minecraft', 'client', ver, `client-${ver}-srg.jar`));
  } catch {
    return true;
  }
}

// ---- NeoForge: the official installer, headless --------------------------------------------------------------------------
async function installNeoForge(runtimeDir, javaBin, neoVersion, progress) {
  const id = `neoforge-${neoVersion}`;
  const vjson = path.join(runtimeDir, 'versions', id, `${id}.json`);
  if ((await exists(vjson)) && (await patchedClientExists(runtimeDir, vjson))) return id;
  progress('NeoForge', 0, 1);
  const installer = path.join(runtimeDir, '.cache', `neoforge-${neoVersion}-installer.jar`);
  if (!(await exists(installer)))
    await download(`${NEOFORGE_MAVEN}/${neoVersion}/neoforge-${neoVersion}-installer.jar`, installer, undefined, undefined,
      `${NEOFORGE_MIRROR}/neoforge-${neoVersion}-installer.jar`);
  await prefetchNeoForgeLibraries(installer, runtimeDir, progress);
  const profiles = path.join(runtimeDir, 'launcher_profiles.json'); // the installer insists on this file
  if (!(await exists(profiles))) await fsp.writeFile(profiles, JSON.stringify({ profiles: {} }));
  const log = [];
  const run = flag => new Promise(resolve => {
    const p = spawn(javaBin, ['-Djava.net.useSystemProxies=true', '-jar', installer, flag, runtimeDir], { cwd: path.dirname(installer) });
    p.stdout.on('data', d => { log.push(String(d)); progress('NeoForge', 0, 1); });
    p.stderr.on('data', d => log.push(String(d)));
    p.on('close', code => resolve(code));
  });
  let code = await run('--install-client');
  if (code !== 0 && !(await exists(vjson))) code = await run('--installClient');
  // the whole installer output next to the installer, so a failed install can be diagnosed afterwards
  await fsp.writeFile(path.join(runtimeDir, '.cache', 'neoforge-installer.log'), log.join('')).catch(() => {});
  if (!(await exists(vjson)) || !(await patchedClientExists(runtimeDir, vjson)))
    throw new Error('Установщик NeoForge завершился с ошибкой (полный вывод: runtime/.cache/neoforge-installer.log):\n' + log.join('').slice(-1500));
  return id;
}

// ---- launch --------------------------------------------------------------------------------------------------------------
function offlineUuid(name) {
  // the same UUID vanilla gives an offline player: v3 of "OfflinePlayer:<name>"
  const crypto = require('crypto');
  const h = crypto.createHash('md5').update('OfflinePlayer:' + name).digest();
  h[6] = (h[6] & 0x0f) | 0x30;
  h[8] = (h[8] & 0x3f) | 0x80;
  return h.toString('hex');
}

// some tools write "natives": null and the like into version JSONs, which the launch library trips over
async function cleanVersionJson(runtimeDir, id) {
  const p = path.join(runtimeDir, 'versions', id, `${id}.json`);
  const v = JSON.parse(await fsp.readFile(p, 'utf8'));
  let changed = false;
  for (const lib of v.libraries || []) {
    for (const k of Object.keys(lib)) if (lib[k] === null) { delete lib[k]; changed = true; }
  }
  if (changed) await fsp.writeFile(p, JSON.stringify(v));
  if (v.inheritsFrom) await cleanVersionJson(runtimeDir, v.inheritsFrom);
}

// fullscreen: macOS — the pack's GENERATION Skins mod moves the window into the system's own full screen (a separate
// desktop); elsewhere Minecraft's --fullscreen
async function launchGame({ root, javaBin, versionId, nickname, memoryMB, fullscreen }) {
  const { launch } = require('@xmcl/core');
  const gameDir = path.join(root, 'game');
  const runtimeDir = path.join(root, 'runtime');
  await cleanVersionJson(runtimeDir, versionId);
  const proc = await launch({
    gamePath: gameDir,
    resourcePath: runtimeDir,
    javaPath: javaBin,
    version: versionId,
    gameProfile: { name: nickname, id: offlineUuid(nickname) },
    accessToken: '0',
    userType: 'legacy',
    launcherName: 'The Last New Year',
    launcherBrand: 'TheLastNewYear',
    minMemory: 1024,
    maxMemory: memoryMB,
    extraJVMArgs: ['-XX:+UseG1GC', '-XX:+UnlockExperimentalVMOptions', '-XX:G1NewSizePercent=20',
      '-XX:G1ReservePercent=20', '-XX:MaxGCPauseMillis=50', '-XX:G1HeapRegionSize=32M',
      ...(fullscreen && isMac ? ['-Dgeneration.fullscreen=true'] : [])],
    extraMCArgs: fullscreen && !isMac ? ['--fullscreen'] : [],
    extraExecOption: { detached: true, cwd: gameDir },
  });
  return proc;
}

async function prepare(root, manifest, progress) {
  const runtimeDir = path.join(root, 'runtime');
  await fsp.mkdir(path.join(root, 'game'), { recursive: true });
  const v = await installMinecraft(runtimeDir, manifest.minecraft, progress);
  const javaBin = await installJava(runtimeDir, v.javaVersion?.component || 'java-runtime-delta', progress);
  const versionId = await installNeoForge(runtimeDir, javaBin, manifest.loader.version, progress);
  return { javaBin, versionId };
}

function totalMemoryMB() {
  return Math.floor(os.totalmem() / 1024 / 1024);
}

module.exports = { prepare, launchGame, totalMemoryMB, offlineUuid };

/**
 * The one packaging of every agent plugin: build it (from its own directory), and write reproducible zips of its
 * folders (sorted entries, every date 1980-01-01 00:00, fixed modes), so the same sources give the same SHA-256
 * wherever the script runs. Each plugin's scripts/package.mjs only says what goes where (its layout).
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';

/** Runs the plugin's build.mjs from its own directory. */
export function buildFrom(root) {
  execFileSync(process.execPath, [join(root, 'build.mjs'), '--quiet'], { stdio: 'inherit', cwd: root });
}

/** Every file under `dir`, sorted, as zip entries named relative to `dir` (with `prefix` in front, e.g. a top folder). */
export function entriesOf(dir, prefix = '') {
  const files = [];
  const walk = (d) => {
    for (const f of readdirSync(d).sort()) {
      // Files a desktop adds behind one's back are never shipped.
      if (f === '.DS_Store' || f === 'Thumbs.db') continue;
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else files.push(p);
    }
  };
  walk(dir);
  return files.map((p) => ({ name: `${prefix}${relative(dir, p).split(sep).join('/')}`, data: readFileSync(p) }));
}

/** Writes `<dir>/<name>` and `<dir>/<name>.sha256` (`<hex>  <name>`, the format `shasum -a 256 -c` reads). Returns the digest. */
export function writeZip(dir, name, entries, { sha256File = true } = {}) {
  const zip = zipOf(entries);
  const sha256 = createHash('sha256').update(zip).digest('hex');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), zip);
  if (sha256File) writeFileSync(join(dir, `${name}.sha256`), `${sha256}  ${name}\n`);
  return { sha256, bytes: zip.length };
}

/** `--out <dir>` and `--site <dir>` from the command line. */
export function cliOptions(root, argv = process.argv) {
  const arg = (n) => {
    const i = argv.indexOf(n);
    return i > 0 ? argv[i + 1] : undefined;
  };
  return { out: arg('--out') ?? join(root, 'out'), site: arg('--site') ?? null };
}

/** Copies the site files to `--site` when given. */
export function copySite(from, to) {
  if (!to) return;
  mkdirSync(to, { recursive: true });
  cpSync(from, to, { recursive: true });
}

/** A zip of the given entries: deflated, in the order given, every date 1980-01-01 00:00, mode -rw-r--r--. */
export function zipOf(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name: n, data } of entries) {
    const nameBuf = Buffer.from(n, 'utf8');
    const packed = deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(0x0800, 6);
    head.writeUInt16LE(8, 8);
    head.writeUInt16LE(0, 10);
    head.writeUInt16LE(0x21, 12);
    head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(packed.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(nameBuf.length, 26);
    head.writeUInt16LE(0, 28);
    locals.push(head, nameBuf, packed);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(0x031e, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt16LE(8, 10);
    cen.writeUInt16LE(0, 12);
    cen.writeUInt16LE(0x21, 14);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(packed.length, 20);
    cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    cen.writeUInt32LE(offset, 42);
    centrals.push(cen, nameBuf);
    offset += head.length + nameBuf.length + packed.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

// Freeze and identify the exact bot tree once per batch. Each match mounts this snapshot read-only.
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { limits } from './limits.mjs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';

export function sparringFolder() {
  return resolve(process.env.EBBFALL_SPARRING || '/home/mazzucci/projects/ebbfall-sparring');
}

function archiveDirectory(out) {
  mkdirSync(out, { recursive: true });
  let privateRoot;
  try { privateRoot = realpathSync(sparringFolder()); }
  catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EACCES'].includes(error.code)) return null;
    throw error;
  }
  function inside(path) {
    const rel = relative(privateRoot, path);
    return rel !== '..' && !rel.startsWith('..' + sep);
  }
  const output = realpathSync(out);
  if (!inside(output)) return null;
  const sources = join(output, 'sources');
  mkdirSync(sources, { recursive: true });
  const archives = realpathSync(sources);
  return inside(archives) ? archives : null;
}

export function prepare(command, snapshot, out) {
  // A command is an argv list, never a shell program. JSON argv supports spaces in paths and arguments.
  const argv = command.trim().startsWith('[') ? JSON.parse(command) : command.trim().split(/\s+/);
  if (!Array.isArray(argv) || !argv.length || !argv.every(x => typeof x === 'string' && x.length)) throw Error('Expected bot argv');
  const interpreter = ['node', 'python3'].includes(argv[0]) ? argv.shift() : null;
  if (!argv[0] || argv[0].startsWith('-')) throw Error('Expected bot entry file');
  const entry = resolve(argv.shift());
  if (!lstatSync(entry).isFile()) throw Error('Bot entry must be a regular file');
  const folder = realpathSync(dirname(entry));
  const files = [];
  let bytes = 0;
  function copy(rel) {
    for (const name of readdirSync(join(folder, rel)).sort()) {
      if (name === '.git') continue;
      const path = join(rel, name);
      const src = join(folder, path);
      const dst = join(snapshot, path);
      const info = lstatSync(src);
      if (info.isDirectory()) {
        files.push({ path, directory: true });
        mkdirSync(dst);
        copy(path);
      } else {
        if (!info.isFile() || info.size + bytes > limits.sourceBytes) throw Error('Bot tree needs regular files totaling at most 32 MiB');
        const data = readFileSync(src);
        bytes += data.length;
        const mode = info.mode & 0o111 ? 0o755 : 0o644;
        writeFileSync(dst, data);
        chmodSync(dst, mode);
        files.push({ path, mode, base64: data.toString('base64') });
      }
    }
  }
  copy('');
  const archive = JSON.stringify(files);
  const sourceHash = createHash('sha256').update(archive).digest('hex');
  const archives = archiveDirectory(out);
  if (archives) {
    const tmp = join(archives, randomUUID());
    writeFileSync(tmp, archive, { flag: 'wx' });
    try { linkSync(tmp, join(archives, sourceHash + '.json')); }
    catch (e) { if (e.code !== 'EEXIST') throw e; }
    finally { unlinkSync(tmp); }
  }
  let commit = null;
  try { commit = execFileSync('git', ['-C', folder, 'rev-parse', '--verify', 'HEAD'], { encoding: 'utf8', stdio: ['ignore','pipe','ignore'] }).trim(); } catch {}
  const guestEntry = '/bot/' + basename(entry);
  const executable = interpreter ? '/usr/bin/' + interpreter : guestEntry;
  const args = interpreter ? [...(interpreter === 'node' ? ['--max-old-space-size=' + limits.nodeOldSpaceMiB,'--jitless'] : ['-B']), guestEntry, ...argv] : argv;
  const runtimeVersion = interpreter ? execFileSync(executable,['--version'], {
    encoding:'utf8', stdio:['ignore','pipe','ignore'], env:{PATH:'/usr/bin:/bin'}
  }).trim() : null;
  return { snapshot, executable, args, version: { path:entry, command, commit, sourceHash, sourceArchived:!!archives, executable, runtimeVersion, started_tick:0 } };
}

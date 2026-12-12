import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function isFile(file: string): boolean {
  return fs.statSync(file, { throwIfNoEntry: false })?.isFile() ?? false;
}

export function pathKey(file: string): string {
  return process.platform === 'win32' ? file.toLowerCase() : file;
}

export function sha256File(file: string): string {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

export function dedupeFilesByContent(files: string[]): string[] {
  const seen = new Set<string>();
  return [...new Set(files)].filter((file) => {
    const key = isFile(file) ? `sha256:${sha256File(file)}` : `path:${pathKey(path.resolve(file))}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function projectedRealPath(file: string): string {
  try {
    return fs.realpathSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return path.join(projectedRealPath(path.dirname(file)), path.basename(file));
  }
}

export function readJsonIfAvailable(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return undefined;
  }
}

export function writeJsonAtomically(file: string, value: unknown): void {
  writeTextAtomically(file, `${JSON.stringify(value, null, 2)}\n`);
}

export function writeTextAtomically(file: string, text: string): void {
  const pending = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(pending, text, 'utf8');
    fs.renameSync(pending, file);
  } finally {
    fs.rmSync(pending, { force: true });
  }
}

export function pendingWavPath(output: string): string {
  fs.mkdirSync(path.dirname(output), { recursive: true });
  return path.join(path.dirname(output), `.dub-${randomUUID()}.wav`);
}

export function withPublishLock<T>(file: string, publish: () => T): T {
  const lockPath = `${file}.publish-lock`;
  const lock = fs.openSync(lockPath, 'wx');
  try {
    return publish();
  } finally {
    fs.closeSync(lock);
    fs.unlinkSync(lockPath);
  }
}

export function publishAudioWithMetadata(
  pendingWav: string, output: string, sidecar: string, metadata: unknown,
): void {
  if (!isFile(pendingWav)) throw new Error(`Audio processing did not produce a WAV for ${output}`);
  withPublishLock(output, () => {
    // Remove stale metadata before replacing audio so interrupted publication is a cache miss.
    fs.rmSync(sidecar, { force: true });
    fs.renameSync(pendingWav, output);
    writeJsonAtomically(sidecar, metadata);
  });
}

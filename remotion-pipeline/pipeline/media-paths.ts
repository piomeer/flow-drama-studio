import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isFile } from './file-io';

export const PROJECT_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
export const PUBLIC_DIR = path.join(PROJECT_ROOT, 'public');

export function isRemoteUrl(src: string): boolean {
  return /^(?:https?:\/\/|data:)/i.test(src);
}

export function resolveLocalMedia(src: string, sourceDir: string): string | undefined {
  if (isRemoteUrl(src)) return undefined;
  if (path.isAbsolute(src)) {
    const file = path.normalize(src);
    if (isFile(file)) return file;
    if (!/^\/(?!\/)/.test(src)) return undefined;
  }

  const publicSrc = src.replace(/^\/+/, '').replace(/\\/g, '/');
  const publicFile = path.resolve(PUBLIC_DIR, publicSrc);
  const publicRelativePath = path.relative(PUBLIC_DIR, publicFile);
  if (!publicRelativePath.startsWith(`..${path.sep}`) && !path.isAbsolute(publicRelativePath) && isFile(publicFile)) {
    return publicFile;
  }
  return [path.resolve(sourceDir, src), path.resolve(PROJECT_ROOT, src)].find(isFile);
}

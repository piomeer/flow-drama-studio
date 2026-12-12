import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { AudioAssetItemSchema, AudioAssetRegistrySchema, isAudioAssetId } from '../src/audio-assets';
import { defaultAudioAssetsPath, readAudioAssetRegistry } from './validate-episode';

interface ImportAudioAssetOptions {
  id: string;
  input: string;
  label: string;
  license: string;
  sourceName: string;
  sourceUrl?: string;
  attribution?: string;
  tags?: string[];
  registryPath?: string;
  ffmpegPath?: string;
  noTrim?: boolean;
}

const defaultFfmpegPath = 'E:\\data\\AI_M\\Shotloom\\ffmpeg.exe';
const trimSilence = 'silenceremove=start_periods=1:start_threshold=-45dB:detection=peak,areverse,silenceremove=start_periods=1:start_threshold=-45dB:detection=peak,areverse';

function readWavDuration(file: string): number {
  const fd = fs.openSync(file, 'r');
  try {
    const header = Buffer.alloc(12);
    if (fs.readSync(fd, header, 0, 12, 0) !== 12
      || header.toString('ascii', 0, 4) !== 'RIFF' || header.toString('ascii', 8, 12) !== 'WAVE') {
      throw new Error(`Invalid WAV header: ${file}`);
    }

    const size = fs.fstatSync(fd).size;
    const chunk = Buffer.alloc(8);
    const format = Buffer.alloc(16);
    let dataSize: number | undefined;
    let byteRate = 0;
    for (let offset = 12; offset + 8 <= size;) {
      if (fs.readSync(fd, chunk, 0, 8, offset) !== 8) break;
      const name = chunk.toString('ascii', 0, 4);
      const length = chunk.readUInt32LE(4);
      const start = offset + 8;
      if (start + length > size) break;
      if (name === 'fmt ' && length >= 16 && fs.readSync(fd, format, 0, 16, start) === 16) {
        byteRate = format.readUInt32LE(8);
      }
      if (name === 'data') dataSize = length;
      if (byteRate > 0 && dataSize !== undefined) return dataSize / byteRate;
      offset = start + length + length % 2;
    }
    throw new Error(`Failed to read WAV duration: ${file}`);
  } finally {
    fs.closeSync(fd);
  }
}

export function importAudioAsset(options: ImportAudioAssetOptions) {
  const { id, input, label, license, sourceName, sourceUrl, attribution, tags, noTrim } = options;
  if (!isAudioAssetId(id)) throw new Error(`Invalid audio asset ID: ${id}`);

  const kind = id.startsWith('sfx.') ? 'sfx' : 'bgm';
  const file = `${kind}/${id.slice(4)}.wav`;
  const metadata = AudioAssetItemSchema.parse({
    kind, file, label, license, sourceName, tags,
    ...(sourceUrl === undefined ? {} : { sourceUrl }),
    ...(attribution === undefined ? {} : { attribution }),
  });
  const registryPath = path.resolve(options.registryPath ?? defaultAudioAssetsPath);
  const registryDir = path.dirname(registryPath);
  const outputFile = path.resolve(registryDir, file);
  const ffmpeg = options.ffmpegPath ?? (process.env.FFMPEG_PATH || defaultFfmpegPath);

  fs.mkdirSync(path.join(registryDir, 'sfx'), { recursive: true });
  fs.mkdirSync(path.join(registryDir, 'bgm'), { recursive: true });

  // Serializing imports keeps registry updates and replacements of the same WAV in sync.
  const lockPath = `${registryPath}.lock`;
  const lock = fs.openSync(lockPath, 'wx');
  try {
    const registry = readAudioAssetRegistry(registryPath)
      ?? AudioAssetRegistrySchema.parse({ schemaVersion: '1.0', assets: {} });
    const { sfxTargetLufs, bgmTargetLufs, sampleRate } = registry.defaults;
    const targetLufs = kind === 'sfx' ? sfxTargetLufs : bgmTargetLufs;
    const layout = kind === 'sfx' ? 'mono' : 'stereo';
    const filters = [
      ...(kind === 'sfx' && !noTrim ? [trimSilence] : []),
      `aformat=channel_layouts=${layout}`,
      `loudnorm=I=${targetLufs}:TP=-1.5:LRA=11`,
    ];

    const stagingDir = fs.mkdtempSync(path.join(registryDir, '.audio-import-'));
    const stagedAudio = path.join(stagingDir, 'normalized.wav');
    const stagedRegistry = path.join(stagingDir, 'registry.json');
    const backup = path.join(stagingDir, 'previous.wav');
    let keepBackup = false;
    try {
      const processResult = spawnSync(ffmpeg, [
        '-hide_banner', '-loglevel', 'error', '-nostdin', '-i', path.resolve(input),
        '-map', '0:a:0', '-af', filters.join(','), '-ar', String(sampleRate),
        '-ac', kind === 'sfx' ? '1' : '2', '-c:a', 'pcm_s16le', stagedAudio,
      ], { encoding: 'utf8', windowsHide: true });
      if (processResult.error) throw processResult.error;
      if (processResult.status !== 0) throw new Error(`FFmpeg failed: ${processResult.stderr.trim() || processResult.signal}`);

      registry.assets[id] = { ...metadata, durationSec: readWavDuration(stagedAudio) };
      const updatedRegistry = AudioAssetRegistrySchema.parse(registry);
      fs.writeFileSync(stagedRegistry, `${JSON.stringify(updatedRegistry, null, 2)}\n`, 'utf8');

      const replacing = fs.existsSync(outputFile);
      if (replacing) fs.copyFileSync(outputFile, backup);
      fs.renameSync(stagedAudio, outputFile);
      try {
        fs.renameSync(stagedRegistry, registryPath);
      } catch (error) {
        try {
          if (replacing) fs.renameSync(backup, outputFile);
          else fs.unlinkSync(outputFile);
        } catch (rollbackError) {
          keepBackup = replacing;
          const recovery = replacing ? ` Previous WAV: ${backup}` : '';
          throw new AggregateError([error, rollbackError], `Could not publish the registry or restore ${outputFile}.${recovery}`);
        }
        throw error;
      }

      return { id, outputFile, registryPath, asset: updatedRegistry.assets[id] };
    } finally {
      fs.rmSync(stagedAudio, { force: true });
      fs.rmSync(stagedRegistry, { force: true });
      if (!keepBackup) {
        fs.rmSync(backup, { force: true });
        fs.rmdirSync(stagingDir);
      }
    }
  } finally {
    fs.closeSync(lock);
    fs.unlinkSync(lockPath);
  }
}

function main() {
  const usage = 'Usage: npm run audio:import -- --id <sfx.xxx|bgm.xxx> --input <file> --label <text> --license <text> --source-name <text> [--source-url <url>] [--attribution <text>] [--tags a,b] [--registry <path>] [--ffmpeg <path>] [--no-trim]';
  const { values } = parseArgs({ options: {
    id: { type: 'string' }, input: { type: 'string' }, label: { type: 'string' }, license: { type: 'string' },
    'source-name': { type: 'string' }, 'source-url': { type: 'string' }, attribution: { type: 'string' },
    tags: { type: 'string' }, registry: { type: 'string' }, ffmpeg: { type: 'string' },
    'no-trim': { type: 'boolean' }, help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log(usage);
    return;
  }
  const { id, input, label, license, 'source-name': sourceName } = values;
  if (!id || !input || !label || !license || !sourceName) throw new Error(usage);

  const result = importAudioAsset({
    id, input, label, license, sourceName, sourceUrl: values['source-url'], attribution: values.attribution,
    tags: values.tags?.split(',').map((tag) => tag.trim()).filter(Boolean),
    registryPath: values.registry, ffmpegPath: values.ffmpeg, noTrim: values['no-trim'],
  });
  console.log(`Imported ${result.id} to ${result.outputFile}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

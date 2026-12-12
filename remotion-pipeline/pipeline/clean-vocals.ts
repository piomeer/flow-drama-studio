import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { z } from 'zod';
import { EpisodeSpecSchema, relativeMediaPath, type EpisodeSpec } from '../src/episode-spec';
import { defaultCleanVocalsPath, getTimelineEdit } from './validate-episode';
import {
  isFile, pathKey, pendingWavPath, projectedRealPath, publishAudioWithMetadata, readJsonIfAvailable,
} from './file-io';

const cleanerLauncher = fileURLToPath(new URL('../scripts/clean_vocals.ps1', import.meta.url));
const model = 'HDEMUCS_HIGH_MUSDB_PLUS';

interface ActiveRange {
  startSec: number;
  endSec: number;
}

interface CleanVocalsTask {
  captureId: string;
  videoPath: string;
  outputPath: string;
  targetLufs: number;
  sampleRate: number;
  activeRanges: ActiveRange[];
}

interface TaskOptions {
  force?: boolean;
}

interface CleanOptions extends TaskOptions {
  runCleaner?: (manifestPath: string, outputPath: string) => void;
}

const summarySchema = z.object({
  device: z.enum(['cuda', 'cpu']),
  model: z.literal(model),
  items: z.array(z.object({
    captureId: z.string(),
    outputPath: z.string(),
    durationSec: z.number().positive(),
    measuredLufs: z.number().nullable(),
    appliedGainDb: z.number(),
    elapsedSec: z.number().nonnegative(),
  })),
});

function mergeRanges(ranges: ActiveRange[]): ActiveRange[] {
  const merged: ActiveRange[] = [];
  for (const range of ranges.sort((a, b) => a.startSec - b.startSec)) {
    const last = merged.at(-1);
    if (last && range.startSec <= last.endSec) {
      last.endSec = Math.max(last.endSec, range.endSec);
    } else {
      merged.push(range);
    }
  }
  return merged;
}

function cleanMetadataPath(outputPath: string): string {
  return `${outputPath}.clean-meta.json`;
}

function cleanMetadata(task: CleanVocalsTask, source: fs.Stats) {
  const { captureId, activeRanges, targetLufs, sampleRate } = task;
  return {
    schemaVersion: '1.0', captureId, sourceSize: source.size, sourceMtimeMs: source.mtimeMs,
    activeRanges, targetLufs, sampleRate, model,
  };
}

function isUnderRawVideos(file: string): boolean {
  return file.split(path.sep).some((part) => part.toLowerCase() === 'raw_videos');
}

function planCleanVocals(spec: EpisodeSpec, episodeDir: string, { force }: TaskOptions) {
  const captures = new Map(spec.captures.map((capture) => [capture.id, capture]));
  const tasks = new Map<string, CleanVocalsTask>();
  let protectedMedia: Set<string> | undefined;

  for (const shot of spec.timeline) {
    const edits = [getTimelineEdit(shot, 'landscape')];
    if (shot.portraitOverride) edits.push(getTimelineEdit(shot, 'portrait'));
    for (const edit of edits) {
      if (!edit.cleanVocals || edit.originalVolume <= 0 || edit.tts) continue;
      const capture = captures.get(shot.captureId);
      if (!capture) throw new Error(`Unknown capture: ${shot.captureId}`);
      if (edit.trimEndSec <= edit.trimStartSec) throw new Error(`Invalid clean vocals trim range: ${shot.id}`);

      const videoPath = path.resolve(episodeDir, capture.video.outputFile);
      const outputFile = relativeMediaPath.parse(edit.cleanVocalsSrc ?? defaultCleanVocalsPath(shot.captureId));
      const outputPath = path.resolve(episodeDir, outputFile);
      const realOutputPath = projectedRealPath(outputPath);
      const outputKey = pathKey(realOutputPath);
      protectedMedia ??= new Set(spec.captures.flatMap(({ video, keyframe, endKeyframe }) =>
        [video.outputFile, keyframe.outputFile, ...(endKeyframe ? [endKeyframe.outputFile] : [])]
          .map((file) => pathKey(projectedRealPath(path.resolve(episodeDir, file))))));
      const realMetadataPath = projectedRealPath(cleanMetadataPath(outputPath));
      if ([outputPath, realOutputPath, realMetadataPath].some(isUnderRawVideos)
        || [outputKey, pathKey(realMetadataPath)].some((key) => protectedMedia!.has(key))) {
        throw new Error(`Clean vocals output would overwrite capture media or write into raw_videos: ${outputPath}`);
      }

      const activeRange = { startSec: edit.trimStartSec, endSec: edit.trimEndSec };
      const task = tasks.get(outputKey);
      if (task) {
        if (task.captureId !== shot.captureId) {
          throw new Error(`Conflicting capture IDs ${task.captureId} and ${shot.captureId} for clean vocals output: ${outputPath}`);
        }
        task.activeRanges.push(activeRange);
      } else {
        tasks.set(outputKey, {
          captureId: shot.captureId, videoPath, outputPath, targetLufs: -16, sampleRate: 44100, activeRanges: [activeRange],
        });
      }
    }
  }

  const pending: Array<{ task: CleanVocalsTask; metadata: ReturnType<typeof cleanMetadata> | undefined }> = [];
  const skipped: Array<Pick<CleanVocalsTask, 'captureId' | 'outputPath'>> = [];
  const destinations = new Set(tasks.keys());
  for (const task of tasks.values()) {
    const { captureId, videoPath, outputPath } = task;
    const metadataPath = cleanMetadataPath(outputPath);
    const metadataKey = pathKey(projectedRealPath(metadataPath));
    if (destinations.has(metadataKey)) throw new Error(`Conflicting clean vocals metadata output: ${metadataPath}`);
    destinations.add(metadataKey);

    task.activeRanges = mergeRanges(task.activeRanges);
    const source = fs.statSync(videoPath, { throwIfNoEntry: false });
    const metadata = source?.isFile() ? cleanMetadata(task, source) : undefined;
    if (!force && metadata && isFile(outputPath) && isDeepStrictEqual(readJsonIfAvailable(metadataPath), metadata)) {
      skipped.push({ captureId, outputPath });
    } else {
      pending.push({ task, metadata });
    }
  }
  return { pending, skipped };
}

export function collectCleanVocalsTasks(spec: EpisodeSpec, episodeDir: string, options: TaskOptions = {}) {
  return planCleanVocals(spec, episodeDir, options).pending.map(({ task }) => task);
}

function runCleaner(manifestPath: string, outputPath: string): void {
  const result = spawnSync('powershell.exe', [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', cleanerLauncher,
    '--manifest', manifestPath, '--output', outputPath,
  ], { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Clean vocals batch failed (${result.signal ?? `exit code ${result.status}`}).`);
}

export function cleanEpisodeVocals(specPath: string, options: CleanOptions = {}) {
  const realSpecPath = fs.realpathSync(specPath);
  const spec = EpisodeSpecSchema.parse(JSON.parse(fs.readFileSync(specPath, 'utf8').replace(/^\uFEFF/, '')));
  const episodeDir = path.dirname(path.resolve(specPath));
  const { pending, skipped } = planCleanVocals(spec, episodeDir, options);
  if (pending.length === 0) return { device: null, model, items: [], skipped };

  if (isUnderRawVideos(episodeDir) || isUnderRawVideos(projectedRealPath(episodeDir))) {
    throw new Error(`Clean vocals cannot create a work directory inside raw_videos: ${episodeDir}`);
  }
  for (const { task, metadata } of pending) {
    if (!metadata) throw new Error(`Missing capture video: ${task.videoPath}`);
    for (const file of [task.outputPath, cleanMetadataPath(task.outputPath)]) {
      if (pathKey(projectedRealPath(file)) === pathKey(realSpecPath)) {
        throw new Error(`Clean vocals output would overwrite the episode spec: ${file}`);
      }
    }
  }

  const workDir = fs.mkdtempSync(path.join(episodeDir, '.clean-vocals-'));
  const manifestPath = path.join(workDir, 'manifest.json');
  const outputPath = path.join(workDir, 'output.json');
  const temporaryWavs: string[] = [];
  try {
    const items = pending.map(({ task }) => {
      const tempWav = pendingWavPath(task.outputPath);
      temporaryWavs.push(tempWav);
      return { ...task, outputPath: tempWav };
    });
    fs.writeFileSync(manifestPath, `${JSON.stringify({ items }, null, 2)}\n`, 'utf8');
    (options.runCleaner ?? runCleaner)(manifestPath, outputPath);
    const summary = summarySchema.parse(JSON.parse(fs.readFileSync(outputPath, 'utf8')));
    const results = new Map(summary.items.map((item) => [item.outputPath, item]));
    if (summary.items.length !== pending.length) throw new Error('Cleaner returned the wrong number of results.');
    const completed = pending.map(({ task, metadata }, index) => {
      const tempWav = temporaryWavs[index];
      const item = results.get(tempWav);
      if (item?.captureId !== task.captureId || !isFile(tempWav)) {
        throw new Error(`Cleaner did not produce a WAV for ${task.captureId}: ${task.outputPath}`);
      }
      const source = fs.statSync(task.videoPath);
      if (!source.isFile() || !isDeepStrictEqual(cleanMetadata(task, source), metadata)) {
        throw new Error(`Capture video changed during clean vocals processing: ${task.videoPath}`);
      }
      return { ...item, outputPath: task.outputPath };
    });
    for (const [index, { task, metadata }] of pending.entries()) {
      publishAudioWithMetadata(temporaryWavs[index], task.outputPath, cleanMetadataPath(task.outputPath), metadata);
    }
    return { ...summary, items: completed, skipped };
  } finally {
    for (const tempWav of temporaryWavs) fs.rmSync(tempWav, { force: true });
    fs.rmSync(manifestPath, { force: true });
    fs.rmSync(outputPath, { force: true });
    fs.rmdirSync(workDir);
  }
}

function main(): void {
  const usage = 'Usage: npm run audio:clean -- --spec <episode-spec.json> [--force]';
  const { values } = parseArgs({
    options: { spec: { type: 'string' }, force: { type: 'boolean' }, help: { type: 'boolean' } },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  if (!values.spec) throw new Error(usage);

  console.log(JSON.stringify(cleanEpisodeVocals(values.spec, { force: values.force }), null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

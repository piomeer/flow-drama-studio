import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { EnglishDramaPropsSchema, type DramaShot } from '../src/drama-schema';
import {
  pathKey, pendingWavPath, projectedRealPath, publishAudioWithMetadata, withPublishLock, writeJsonAtomically,
} from './file-io';
import { PROJECT_ROOT, PUBLIC_DIR } from './media-paths';
import {
  buildSyncedTts, computeTtsInputHash, rawTimingsSchema, readCachedTts, ttsMetadataPath,
  type TimingSegment, type TtsMetadata,
} from './tts-cache';
import { readPcmWavDuration } from './wav-duration';

const filename = fileURLToPath(import.meta.url);
const DEFAULT_COSYVOICE_SCRIPT = fileURLToPath(new URL('../../CosyVoice/local/cosyvoice2.ps1', import.meta.url));
const DEFAULT_FFMPEG = fileURLToPath(new URL('../../Shotloom/ffmpeg.exe', import.meta.url));

type TtsShot = DramaShot & { tts: NonNullable<DramaShot['tts']> };

interface BatchManifestItem {
  id: string;
  voice: string;
  mode: 'auto' | 'zero_shot' | 'instruct2';
  instruct?: string;
  seed: number;
  segments: string[];
  gap_ms: number;
  output: string;
  timing_output: string;
}

interface SyncTtsOptions {
  cosyvoicePs1?: string;
  ffmpegPath?: string;
  voicesPath?: string;
  syncMirrorJobs?: string[];
  force?: boolean;
  shotIds?: string[];
  runCosyVoice?: (manifestPath: string, cosyvoicePs1: string) => void;
  postProcessAudio?: (rawWav: string, pendingWav: string, tempo: number, ffmpegPath: string) => void;
}

function runCosyVoice(manifestPath: string, cosyvoicePs1: string): void {
  const result = spawnSync('powershell.exe', [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', cosyvoicePs1, '--batch', manifestPath,
  ], { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error('CosyVoice 2 batch synthesis failed with exit code ' + result.status);
  }
}

function applyTempoAndLoudnorm(rawWav: string, finalWav: string, tempo: number, ffmpegPath: string): void {
  const filters: string[] = [];
  if (Math.abs(tempo - 1) > 0.005) {
    let remaining = tempo;
    while (remaining > 2) {
      filters.push('atempo=2.0');
      remaining /= 2;
    }
    while (remaining < 0.5) {
      filters.push('atempo=0.5');
      remaining /= 0.5;
    }
    filters.push('atempo=' + remaining.toFixed(4));
  }
  filters.push('loudnorm=I=-16:TP=-1.5:LRA=11');

  const result = spawnSync(ffmpegPath, [
    '-y', '-i', rawWav, '-af', filters.join(','), '-ar', '24000', '-ac', '1', '-c:a', 'pcm_s16le', finalWav,
  ], { encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error('ffmpeg post-processing failed for ' + rawWav + ': ' + (result.stderr || result.stdout));
  }
}

function ttsOutputPath(outputFile: string): string {
  return path.resolve(PUBLIC_DIR, outputFile);
}

interface SyncTarget {
  shot: TtsShot;
  finalWav: string;
  inputHash: string;
}

interface SyncedShot extends SyncTarget {
  metadata: TtsMetadata;
}

function synthesizeTargets(targets: SyncTarget[], options: SyncTtsOptions): SyncedShot[] {
  if (targets.length === 0) return [];
  const outDir = path.join(PROJECT_ROOT, 'out');
  fs.mkdirSync(outDir, { recursive: true });
  const workDir = fs.mkdtempSync(path.join(outDir, '.tts-sync-'));
  try {
    const items = targets.map(({ shot }, index): BatchManifestItem => {
      const id = (index + 1) + '_' + shot.id.replace(/[^a-zA-Z0-9_-]/g, '_');
      const { voice, mode, instruct, seed, clauses, gapMs } = shot.tts;
      return {
        id, voice, mode, ...(instruct ? { instruct } : {}), seed,
        segments: clauses.map(({ speak }) => speak), gap_ms: gapMs,
        output: path.join(workDir, id + '_raw.wav'),
        timing_output: path.join(workDir, id + '_raw.timing.json'),
      };
    });
    const manifestPath = path.join(workDir, 'batch_manifest.json');
    fs.writeFileSync(manifestPath, JSON.stringify({ items }, null, 2), 'utf8');
    console.log('[tts:sync] Running single-load CosyVoice 2 batch for ' + items.length + ' shot(s)...');
    (options.runCosyVoice ?? runCosyVoice)(
      manifestPath, options.cosyvoicePs1 ?? process.env.COSYVOICE_PS1 ?? DEFAULT_COSYVOICE_SCRIPT,
    );

    return targets.map((target, index) => {
      const { shot, finalWav, inputHash } = target;
      const { voice, tempo, clauses } = shot.tts;
      const item = items[index];
      const rawTimings = rawTimingsSchema.parse(JSON.parse(fs.readFileSync(item.timing_output, 'utf8')));
      if (rawTimings.length !== clauses.length) {
        throw new Error('Timing count mismatch for shot ' + shot.id + ': expected ' + clauses.length + ', got ' + rawTimings.length);
      }

      const pending = pendingWavPath(finalWav);
      try {
        (options.postProcessAudio ?? applyTempoAndLoudnorm)(
          item.output, pending, tempo, options.ffmpegPath ?? process.env.FFMPEG_PATH ?? DEFAULT_FFMPEG,
        );
        const metadata: TtsMetadata = {
          schemaVersion: '1.0', inputHash, voice, tempo,
          finalDurationSec: readPcmWavDuration(pending) ?? rawTimings.at(-1)!.endSec / tempo,
          rawTimings,
        };
        publishAudioWithMetadata(pending, finalWav, ttsMetadataPath(finalWav), metadata);
        return { ...target, metadata };
      } finally {
        fs.rmSync(pending, { force: true });
      }
    });
  } finally {
    if (path.dirname(path.resolve(workDir)) === outDir) fs.rmSync(workDir, { recursive: true, force: true });
  }
}

function updateJob(
  jobPath: string, synced: Map<string, SyncedShot>, voicesPath: string | undefined, mirror: boolean,
) {
  return withPublishLock(jobPath, () => {
    const job = JSON.parse(fs.readFileSync(jobPath, 'utf8'));
    const { shots } = EnglishDramaPropsSchema.parse(job.props);
    const timings: Array<[string, TimingSegment[]]> = [];
    const updated = shots.map((shot, index) => {
      const rawShot = job.props.shots[index];
      const previous = synced.get(shot.id);
      if (!previous) return rawShot;
      const { tts } = shot;
      if (!tts
        || pathKey(ttsOutputPath(tts.outputFile)) !== pathKey(previous.finalWav)
        || computeTtsInputHash(tts, voicesPath) !== previous.inputHash
        || (mirror && !isDeepStrictEqual(tts.clauses, previous.shot.tts.clauses))) {
        return rawShot;
      }

      const { fields, scaledTimings, playbackRate, audioEndSec, effectiveShotSec } =
        buildSyncedTts(shot, tts, previous.metadata);
      timings.push([shot.id, scaledTimings]);
      const context = '[tts:sync] [' + (job.jobId || path.basename(jobPath)) + '/' + shot.id + '] ';
      if (tts.autoFitShotRate && playbackRate < 0.85) {
        console.warn(context + 'SLOW_PLAYBACK_RATE: auto-fit set playbackRate to ' + playbackRate + 'x (recommended 0.85x–1.25x).');
      }
      if (audioEndSec > effectiveShotSec + 0.08) {
        console.warn(context + 'VOICEOVER_OVERRUN: dialogue overruns the shot by ' + (audioEndSec - effectiveShotSec).toFixed(3) + 's.');
      }
      return { ...rawShot, ...fields };
    });
    if (!mirror && timings.length !== synced.size) {
      throw new Error('TTS shot configuration changed during sync: ' + jobPath);
    }
    if (timings.length > 0) {
      job.props.shots = updated;
      writeJsonAtomically(jobPath, job);
      console.log('[tts:sync] Updated ' + timings.length + ' shot(s) in ' + jobPath);
    }
    return Object.fromEntries(timings);
  });
}

export function syncTtsForJobFile(
  jobFilePath: string,
  options: SyncTtsOptions = {},
): { updatedShots: number; syncedTimings: Record<string, TimingSegment[]> } {
  const jobPath = fs.realpathSync(path.resolve(jobFilePath));
  const rawJob = JSON.parse(fs.readFileSync(jobPath, 'utf8'));
  const { shots } = EnglishDramaPropsSchema.parse(rawJob.props);
  const ttsShots = shots.filter((shot): shot is TtsShot => Boolean(shot.tts));
  const requested = new Set(options.shotIds);
  const targets = requested.size ? ttsShots.filter(({ id }) => requested.has(id)) : ttsShots;
  const targetIds = new Set(targets.map(({ id }) => id));
  for (const id of requested) {
    if (!targetIds.has(id)) throw new Error('No shot with TTS config matches --shot ' + id);
  }
  if (targets.length === 0) return { updatedShots: 0, syncedTimings: {} };
  if (targetIds.size !== targets.length) throw new Error('Duplicate TTS shot IDs in ' + jobPath);

  const outputOwners = new Map<string, TtsShot>();
  for (const shot of ttsShots) {
    const wav = ttsOutputPath(shot.tts.outputFile);
    for (const file of [wav, ttsMetadataPath(wav)]) {
      const key = pathKey(projectedRealPath(file));
      const owner = outputOwners.get(key);
      if (owner && (targetIds.has(owner.id) || targetIds.has(shot.id))) {
        throw new Error('Conflicting TTS output for shots ' + owner.id + ' and ' + shot.id + ': ' + file);
      }
      outputOwners.set(key, shot);
    }
  }

  const synced = new Map<string, SyncedShot>();
  const pending: SyncTarget[] = [];
  for (const shot of targets) {
    const finalWav = ttsOutputPath(shot.tts.outputFile);
    const inputHash = computeTtsInputHash(shot.tts, options.voicesPath);
    const metadata = options.force ? undefined : readCachedTts(finalWav, inputHash, shot.tts.clauses.length);
    const target = { shot, finalWav, inputHash };
    if (metadata) synced.set(shot.id, { ...target, metadata });
    else pending.push(target);
  }
  for (const item of synthesizeTargets(pending, options)) synced.set(item.shot.id, item);
  const syncedTimings = updateJob(jobPath, synced, options.voicesPath, false);
  for (const mirror of options.syncMirrorJobs ?? []) {
    if (!fs.existsSync(mirror)) continue;
    const mirrorPath = fs.realpathSync(mirror);
    if (pathKey(mirrorPath) !== pathKey(jobPath)) updateJob(mirrorPath, synced, options.voicesPath, true);
  }
  return { updatedShots: synced.size, syncedTimings };
}

if (process.argv[1] && path.resolve(process.argv[1]) === filename) {
  const { values } = parseArgs({
    options: {
      job: { type: 'string' },
      mirror: { type: 'string', multiple: true },
      shot: { type: 'string', multiple: true },
      force: { type: 'boolean' },
      voices: { type: 'string' },
    },
  });
  if (!values.job) {
    throw new Error('Usage: npm run tts:sync -- --job <job.json> [--mirror <portrait.json>] [--shot <shotId>] [--force] [--voices <voices.json>]');
  }
  syncTtsForJobFile(values.job, {
    syncMirrorJobs: values.mirror, shotIds: values.shot, force: values.force, voicesPath: values.voices,
  });
}

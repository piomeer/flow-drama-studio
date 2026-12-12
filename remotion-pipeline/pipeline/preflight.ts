import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { computeDramaTimeline, EnglishDramaPropsSchema } from '../src/drama-schema';
import { isFile, pathKey, projectedRealPath } from './file-io';
import { PROJECT_ROOT, resolveLocalMedia } from './media-paths';
import { readPcmWavDuration } from './wav-duration';

export function isDramaComposition(compositionId: string): boolean {
  return compositionId === 'EnglishDrama' || compositionId === 'EnglishDramaPortrait';
}

type ProbeDuration = (file: string, kind: 'audio' | 'video') => number | undefined;

interface PreflightOptions {
  sourceDir?: string;
  ffprobe?: ProbeDuration | false;
}

interface PreflightIssue {
  shotId: string;
  code: string;
  message: string;
  overrunSec?: number;
}

function createFfprobe(): ProbeDuration {
  const executable = process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe';
  const bundled = path.join(PROJECT_ROOT, '..', 'Shotloom', executable);
  const ffprobe = process.env.FFPROBE_PATH || (isFile(bundled) ? bundled : executable);
  let unavailable = false;
  return (file, kind) => {
    if (unavailable) return undefined;
    const result = spawnSync(ffprobe, [
      '-v', 'error', '-select_streams', kind === 'video' ? 'v:0' : 'a:0',
      '-show_entries', 'stream=duration:format=duration', '-of', 'json', file,
    ], { encoding: 'utf8', windowsHide: true, timeout: 15_000 });
    if ((result.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') unavailable = true;
    if (result.status !== 0) return undefined;
    try {
      const info = JSON.parse(result.stdout);
      const duration = [info.streams?.[0]?.duration, info.format?.duration]
        .filter((value) => value !== undefined && value !== null && value !== '')
        .map(Number).find((value) => Number.isFinite(value) && value >= 0);
      return duration;
    } catch {
      return undefined;
    }
  };
}

export function preflightDramaJob(
  job: { compositionId: string; props: unknown },
  { sourceDir = PROJECT_ROOT, ffprobe }: PreflightOptions = {},
) {
  const errors: PreflightIssue[] = [];
  const warnings: PreflightIssue[] = [];
  if (!isDramaComposition(job.compositionId)) return { errors, warnings };

  const props = EnglishDramaPropsSchema.parse(job.props);
  const probeDuration = ffprobe ?? createFfprobe();
  const { segments } = computeDramaTimeline(props);
  const videoDurations = new Map<string, number | undefined>();
  const audioDurations = new Map<string, number | undefined>();
  const resolve = (src: string) => resolveLocalMedia(src, sourceDir);
  const probe = (file: string, kind: 'audio' | 'video') => probeDuration ? probeDuration(file, kind) : undefined;

  for (const { shot, durationSec } of segments) {
    const shotId = shot.id;
    const voiceovers = shot.voiceovers.map((vo) => ({ ...vo, file: resolve(vo.src) }));
    if (shot.tts) {
      const expectedFile = resolve(shot.tts.outputFile);
      const expectedKey = expectedFile && pathKey(projectedRealPath(expectedFile));
      if (!expectedKey || !voiceovers.some(({ file }) => file && pathKey(projectedRealPath(file)) === expectedKey)) {
        errors.push({
          shotId, code: 'UNSYNCED_TTS',
          message: `Expected a synced voiceover at ${shot.tts.outputFile}. Run tts:sync for this job.`,
        });
      }
      if (shot.playbackRate < 0.85) {
        warnings.push({
          shotId, code: 'SLOW_PLAYBACK_RATE',
          message: `Shot playbackRate is ${shot.playbackRate}x (recommended 0.85x–1.25x).`,
        });
      }
    }

    for (const { file, atSec, playbackRate, src } of voiceovers) {
      if (!file) continue;
      if (!audioDurations.has(file)) {
        audioDurations.set(file, readPcmWavDuration(file) ?? probe(file, 'audio'));
      }
      const duration = audioDurations.get(file);
      if (duration === undefined) continue;
      const end = atSec + duration / playbackRate;
      if (end > durationSec + 0.15) {
        const overrunSec = end - durationSec;
        errors.push({
          shotId, code: 'VOICEOVER_OVERRUN', overrunSec,
          message: `Voiceover ${src} overruns the shot by ${overrunSec.toFixed(6)}s.`,
        });
      }
    }

    const video = probeDuration && resolve(shot.videoSrc);
    if (!video) continue;
    if (!videoDurations.has(video)) videoDurations.set(video, probe(video, 'video'));
    const duration = videoDurations.get(video);
    if (duration === undefined || shot.trimEndSec <= duration + 0.02) continue;

    const overrunSec = shot.trimEndSec - duration;
    const exceeds = shot.trimEndSec > duration + 0.10;
    (exceeds ? errors : warnings).push({
      shotId, overrunSec,
      code: exceeds ? 'TRIM_EXCEEDS_VIDEO_DURATION' : 'TRIM_SLIGHTLY_EXCEEDS_VIDEO',
      message: `End trim ${shot.trimEndSec}s exceeds video duration ${duration}s by ${overrunSec.toFixed(6)}s.`,
    });
  }

  return { errors, warnings };
}

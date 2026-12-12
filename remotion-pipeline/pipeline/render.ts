import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundle } from '@remotion/bundler';
import {
  ensureBrowser,
  renderMedia,
  renderStill,
  selectComposition,
} from '@remotion/renderer';
import { z } from 'zod';
import {
  DEFAULT_ENGLISH_DRAMA_PROPS,
  EnglishDramaPropsSchema,
  type EnglishDramaProps,
} from '../src/drama-schema';
import {
  StoryboardPropsSchema,
  type StoryboardProps,
} from '../src/schema';
import { syncTtsForJobFile } from './sync-tts';
import { isFile, pathKey, writeJsonAtomically } from './file-io';
import { isRemoteUrl, PROJECT_ROOT, PUBLIC_DIR, resolveLocalMedia } from './media-paths';
import { isDramaComposition, preflightDramaJob } from './preflight';

const __filename = fileURLToPath(import.meta.url);
export { PROJECT_ROOT } from './media-paths';
const STAGED_ROOT = path.join(PUBLIC_DIR, '_staged');

const BaseJobSchema = z.object({
  jobId: z.string().min(1),
  compositionId: z.string().default('AutoStoryboard'),
  outputFile: z.string().optional(),
  renderCover: z.boolean().optional(),
  coverFrame: z.number().int().nonnegative().optional(),
  codec: z.enum(['h264', 'h265', 'vp8', 'vp9']).optional(),
  credits: z.array(z.string()).optional(),
  props: z.record(z.string(), z.unknown()),
});

type AnyJob = z.infer<typeof BaseJobSchema>;

const AnyBatchManifestSchema = z.object({
  jobs: z.array(BaseJobSchema).min(1),
});

export interface PipelineOptions {
  jobPaths?: string[];
  batchPath?: string;
  outDir?: string;
  codec?: 'h264' | 'h265' | 'vp8' | 'vp9';
  concurrency?: number;
  renderStillCover?: boolean;
  browserExecutable?: string | null;
  keepStagedAssets?: boolean;
  syncTts?: boolean;
  skipPreflight?: boolean;
}

export interface JobRenderResult {
  jobId: string;
  compositionId: string;
  jobSha256: string;
  status: 'success' | 'failed';
  outputPath?: string;
  coverPath?: string;
  width?: number;
  height?: number;
  fps?: number;
  durationInFrames?: number;
  durationSec?: number;
  fileSizeBytes?: number;
  measuredLufs?: number;
  measuredTruePeakDb?: number;
  renderTimeMs: number;
  error?: string;
}

export interface PipelineReport {
  startedAt: string;
  finishedAt: string;
  totalDurationMs: number;
  bundleTimeMs: number;
  totalJobs: number;
  succeeded: number;
  failed: number;
  results: JobRenderResult[];
}

interface LoadedJob {
  sourceDir: string;
  job: AnyJob;
  jobSha256: string;
}

function sanitizeSegment(input: string): string {
  return input.replace(/[^a-zA-Z0-9._-]/g, '_');
}

function stageJob({ sourceDir, job, jobSha256 }: LoadedJob, runStagingDir: string, index: number) {
  const cloned = structuredClone(job);
  const safeJobDir = `${index + 1}_${sanitizeSegment(job.jobId)}`;
  const targetDir = path.join(runStagingDir, safeJobDir);
  const stagedCache = new Map<string, string>();
  function stage(src: string): string;
  function stage(src: string | undefined): string | undefined;
  function stage(src: string | undefined): string | undefined {
    if (!src || isRemoteUrl(src)) return src;
    const file = resolveLocalMedia(src, sourceDir);
    if (!file) throw new Error(`Referenced local media asset not found: ${src}`);

    const key = pathKey(fs.realpathSync(file));
    const cached = stagedCache.get(key);
    if (cached) return cached;

    const ext = path.extname(file);
    const base = sanitizeSegment(path.basename(file, ext));
    const name = `${String(stagedCache.size + 1).padStart(2, '0')}_${base}${ext}`;
    fs.mkdirSync(targetDir, { recursive: true });
    fs.copyFileSync(file, path.join(targetDir, name));
    const staged = `${safeJobDir}/${name}`;
    stagedCache.set(key, staged);
    return staged;
  }

  if (isDramaComposition(cloned.compositionId)) {
    const props = cloned.props as unknown as EnglishDramaProps;
    // The composition supplies this default when bgmSrc is absent from input props.
    props.bgmSrc = stage(props.bgmSrc ?? DEFAULT_ENGLISH_DRAMA_PROPS.bgmSrc);
    if (props.cover?.videoSrc) props.cover.videoSrc = stage(props.cover.videoSrc);
    props.shots = props.shots.map((shot) => ({
      ...shot,
      videoSrc: stage(shot.videoSrc),
      ...(shot.cleanVocalsSrc ? { cleanVocalsSrc: stage(shot.cleanVocalsSrc) } : {}),
      voiceovers: shot.voiceovers.map((vo) => ({ ...vo, src: stage(vo.src) })),
      sfx: shot.sfx.map((fx) => ({ ...fx, src: stage(fx.src) })),
    }));
  } else {
    const props = cloned.props as unknown as StoryboardProps;
    props.audioSrc = stage(props.audioSrc);
    props.scenes = props.scenes.map((scene) => ({ ...scene, imageSrc: stage(scene.imageSrc) }));
  }
  return { job: cloned, jobSha256 };
}

export function hashJobJson(job: unknown): string {
  const canonical = JSON.stringify(job, (_key, value: unknown) =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
      : value);
  return createHash('sha256').update(canonical).digest('hex');
}

function measureRenderedAudio(file: string): Pick<JobRenderResult, 'measuredLufs' | 'measuredTruePeakDb'> {
  const bundled = path.join(PROJECT_ROOT, '..', 'Shotloom', 'ffmpeg.exe');
  const ffmpeg = process.env.FFMPEG_PATH || (isFile(bundled) ? bundled : 'ffmpeg');
  const result = spawnSync(ffmpeg, [
    '-hide_banner', '-nostats', '-i', file, '-vn', '-af', 'loudnorm=print_format=json', '-f', 'null', '-',
  ], { encoding: 'utf8', windowsHide: true, timeout: 60_000 });
  if (result.status !== 0) return {};
  const stats = result.stderr.match(/\{\s*"input_i"\s*:[^}]+\}/)?.[0];
  if (!stats) return {};
  try {
    const { input_i, input_tp } = JSON.parse(stats);
    const lufs = Number(input_i);
    const truePeak = Number(input_tp);
    return {
      ...(Number.isFinite(lufs) ? { measuredLufs: lufs } : {}),
      ...(Number.isFinite(truePeak) ? { measuredTruePeakDb: truePeak } : {}),
    };
  } catch {
    return {};
  }
}

function validateAndNormalizeJob(rawJob: AnyJob): AnyJob {
  if (isDramaComposition(rawJob.compositionId)) {
    const parsedProps = EnglishDramaPropsSchema.parse(rawJob.props);
    return { ...rawJob, props: parsedProps as Record<string, unknown> };
  }
  const parsedProps = StoryboardPropsSchema.parse(rawJob.props);
  return { ...rawJob, props: parsedProps as Record<string, unknown> };
}

function loadJobsFromFile(filePath: string): LoadedJob[] {
  const absPath = path.resolve(filePath);
  const raw = JSON.parse(fs.readFileSync(absPath, 'utf-8'));
  const sourceDir = path.dirname(absPath);

  if (raw && typeof raw === 'object' && Array.isArray(raw.jobs)) {
    const manifest = AnyBatchManifestSchema.parse(raw);
    return manifest.jobs.map((job, index) => ({
      sourceDir,
      job: validateAndNormalizeJob(job),
      jobSha256: hashJobJson(raw.jobs[index]),
    }));
  }

  const job = validateAndNormalizeJob(BaseJobSchema.parse(raw));
  return [{ sourceDir, job, jobSha256: hashJobJson(raw) }];
}

function collectJobs(options: PipelineOptions): LoadedJob[] {
  const loaded: LoadedJob[] = [];

  if (options.jobPaths && options.jobPaths.length > 0) {
    for (const p of options.jobPaths) {
      loaded.push(...loadJobsFromFile(p));
    }
  }

  if (options.batchPath) {
    const absBatch = path.resolve(options.batchPath);
    const stat = fs.statSync(absBatch);
    if (stat.isDirectory()) {
      const entries = fs
        .readdirSync(absBatch)
        .filter((name) => name.toLowerCase().endsWith('.json'))
        .sort();
      for (const entry of entries) {
        loaded.push(...loadJobsFromFile(path.join(absBatch, entry)));
      }
    } else {
      loaded.push(...loadJobsFromFile(absBatch));
    }
  }

  if (loaded.length === 0) {
    throw new Error(
      'No jobs provided. Pass --job <file.json> or --batch <dir-or-manifest.json>.',
    );
  }

  return loaded;
}

export async function runPipeline(
  options: PipelineOptions,
): Promise<PipelineReport> {
  const startedAt = new Date();
  const pipelineStartMs = Date.now();
  const outDir = path.resolve(options.outDir || path.join(PROJECT_ROOT, 'out'));
  fs.mkdirSync(outDir, { recursive: true });
  fs.mkdirSync(PUBLIC_DIR, { recursive: true });

  if (options.syncTts && options.jobPaths && options.jobPaths.length > 0) {
    for (const jp of options.jobPaths) {
      syncTtsForJobFile(jp);
    }
  }

  const loadedJobs = collectJobs(options);

  if (!options.skipPreflight) {
    const failures: string[] = [];
    for (const { job, sourceDir } of loadedJobs) {
      if (!isDramaComposition(job.compositionId)) continue;
      const { errors, warnings } = preflightDramaJob(job, { sourceDir });
      for (const issue of warnings) {
        console.warn(`[pipeline] [${job.jobId}/${issue.shotId}] ${issue.code}: ${issue.message}`);
      }
      for (const issue of errors) {
        failures.push(`[${job.jobId}/${issue.shotId}] ${issue.code}: ${issue.message}`);
      }
    }
    if (failures.length > 0) throw new Error(`Drama render preflight failed:\n${failures.join('\n')}`);
  }

  const runId = randomUUID().slice(0, 8);
  const runStagingDir = path.join(STAGED_ROOT, runId);
  fs.mkdirSync(STAGED_ROOT, { recursive: true });
  fs.mkdirSync(runStagingDir);
  const results: JobRenderResult[] = [];
  const credits = new Set<string>();
  let bundleTimeMs: number;
  try {
    const preparedJobs = loadedJobs.map((loaded, index) => stageJob(loaded, runStagingDir, index));

    const browserExecutable =
      options.browserExecutable ??
      process.env.REMOTION_BROWSER_EXECUTABLE ??
      null;

    if (!browserExecutable) {
      console.log('[pipeline] Checking/ensuring Remotion headless browser...');
      await ensureBrowser({
        onBrowserDownload: () => ({
          version: null,
          onProgress: ({ percent }) => {
            if (Math.round(percent * 100) % 25 === 0) {
              console.log(
                `[pipeline] Downloading browser: ${Math.round(percent * 100)}%`,
              );
            }
          },
        }),
      });
    } else {
      console.log(`[pipeline] Using browser executable: ${browserExecutable}`);
    }

    console.log('[pipeline] Bundling Remotion project once for all jobs...');
    const bundleStartMs = Date.now();
    const entryPoint = path.join(PROJECT_ROOT, 'src', 'index.ts');
    const serveUrl = await bundle({
      entryPoint,
      // Bundling copies its public directory. Point it at this run's assets only.
      publicDir: runStagingDir,
    });
    bundleTimeMs = Date.now() - bundleStartMs;
    console.log(`[pipeline] Bundle ready in ${(bundleTimeMs / 1000).toFixed(2)}s`);

    for (const { job, jobSha256 } of preparedJobs) {
      const jobStartMs = Date.now();
      const codec = options.codec || job.codec || 'h264';
      const defaultExt = codec === 'vp8' || codec === 'vp9' ? '.webm' : '.mp4';
      const outputFileName =
        job.outputFile || `${sanitizeSegment(job.jobId)}${defaultExt}`;
      const outputLocation = path.resolve(outDir, outputFileName);
      fs.mkdirSync(path.dirname(outputLocation), { recursive: true });

      console.log(
        `\n[pipeline] >>> Rendering job "${job.jobId}" (${job.compositionId}) -> ${outputLocation}`,
      );

      try {
        const composition = await selectComposition({
          serveUrl,
          id: job.compositionId,
          inputProps: job.props,
          browserExecutable,
        });

        let lastLoggedPct = -1;
        await renderMedia({
          composition,
          serveUrl,
          codec,
          outputLocation,
          inputProps: job.props,
          concurrency:
            options.concurrency ??
            (isDramaComposition(job.compositionId) ? 2 : undefined),
          offthreadVideoCacheSizeInBytes: 512 * 1024 * 1024,
          offthreadVideoThreads: 1,
          browserExecutable,
          onProgress: ({ progress }) => {
            const pct = Math.floor(progress * 100);
            if (pct >= lastLoggedPct + 25 || pct === 100) {
              lastLoggedPct = pct;
              console.log(`[pipeline] [${job.jobId}] Progress: ${pct}%`);
            }
          },
        });

        let coverPath: string | undefined;
        if (options.renderStillCover || job.renderCover) {
          const parsedOut = path.parse(outputLocation);
          coverPath = path.join(parsedOut.dir, `${parsedOut.name}-cover.png`);
          const useDramaCover =
            isDramaComposition(job.compositionId) &&
            Boolean((job.props as unknown as EnglishDramaProps).cover);

          if (useDramaCover) {
            const coverComp = await selectComposition({
              serveUrl,
              id:
                job.compositionId === 'EnglishDramaPortrait'
                  ? 'EnglishDramaPortraitCover'
                  : 'EnglishDramaCover',
              inputProps: job.props,
              browserExecutable,
            });
            await renderStill({
              composition: coverComp,
              serveUrl,
              output: coverPath,
              frame: 0,
              inputProps: job.props,
              imageFormat: 'png',
              browserExecutable,
            });
          } else {
            const targetFrame = Math.min(
              composition.durationInFrames - 1,
              job.coverFrame ?? Math.floor(composition.fps * 0.8),
            );
            await renderStill({
              composition,
              serveUrl,
              output: coverPath,
              frame: targetFrame,
              inputProps: job.props,
              imageFormat: 'png',
              browserExecutable,
            });
          }
          console.log(`[pipeline] [${job.jobId}] Cover saved -> ${coverPath}`);
        }

        const stat = fs.statSync(outputLocation);
        const measurements = measureRenderedAudio(outputLocation);
        const renderTimeMs = Date.now() - jobStartMs;
        results.push({
          jobId: job.jobId,
          compositionId: job.compositionId,
          status: 'success',
          jobSha256,
          ...measurements,
          outputPath: outputLocation,
          coverPath,
          width: composition.width,
          height: composition.height,
          fps: composition.fps,
          durationInFrames: composition.durationInFrames,
          durationSec: Number(
            (composition.durationInFrames / composition.fps).toFixed(2),
          ),
          fileSizeBytes: stat.size,
          renderTimeMs,
        });

        for (const credit of job.credits ?? []) {
          if (credit.trim()) credits.add(credit.trim());
        }
        console.log(
          `[pipeline] [OK] "${job.jobId}" rendered in ${(renderTimeMs / 1000).toFixed(2)}s (${(stat.size / 1024).toFixed(1)} KB)`,
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error(`[pipeline] [FAILED] "${job.jobId}": ${message}`);
        results.push({
          jobId: job.jobId,
          compositionId: job.compositionId,
          status: 'failed',
          jobSha256,
          renderTimeMs: Date.now() - jobStartMs,
          error: message,
        });
      }
    }
  } finally {
    if (!options.keepStagedAssets && path.dirname(path.resolve(runStagingDir)) === STAGED_ROOT) {
      fs.rmSync(runStagingDir, { recursive: true, force: true });
    }
  }

  const finishedAt = new Date();
  const report: PipelineReport = {
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    totalDurationMs: Date.now() - pipelineStartMs,
    bundleTimeMs,
    totalJobs: results.length,
    succeeded: results.filter((r) => r.status === 'success').length,
    failed: results.filter((r) => r.status === 'failed').length,
    results,
  };

  const reportPath = path.join(outDir, 'render-report.json');
  writeJsonAtomically(reportPath, report);
  if (credits.size > 0) {
    fs.writeFileSync(path.join(outDir, 'credits.txt'), [...credits].join('\n') + '\n', 'utf8');
  }
  console.log(`\n[pipeline] Report written -> ${reportPath}`);
  console.log(
    `[pipeline] Summary: ${report.succeeded}/${report.totalJobs} succeeded in ${(report.totalDurationMs / 1000).toFixed(2)}s`,
  );

  return report;
}

function parseCliArgs(argv: string[]): PipelineOptions {
  const opts: PipelineOptions = { jobPaths: [] };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--job' && argv[i + 1]) {
      opts.jobPaths!.push(argv[++i]);
    } else if (arg === '--batch' && argv[i + 1]) {
      opts.batchPath = argv[++i];
    } else if (arg === '--out-dir' && argv[i + 1]) {
      opts.outDir = argv[++i];
    } else if (arg === '--codec' && argv[i + 1]) {
      const value = argv[++i] as PipelineOptions['codec'];
      opts.codec = value;
    } else if (arg === '--concurrency' && argv[i + 1]) {
      opts.concurrency = Number(argv[++i]);
    } else if (arg === '--still') {
      opts.renderStillCover = true;
    } else if (arg === '--browser-executable' && argv[i + 1]) {
      opts.browserExecutable = argv[++i];
    } else if (arg === '--keep-staged') {
      opts.keepStagedAssets = true;
    } else if (arg === '--sync-tts') {
      opts.syncTts = true;
    } else if (arg === '--skip-preflight') {
      opts.skipPreflight = true;
    }
  }

  return opts;
}

const isDirectExecution =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectExecution) {
  const cliOptions = parseCliArgs(process.argv.slice(2));
  runPipeline(cliOptions)
    .then((report) => {
      if (report.failed > 0) {
        process.exitCode = 1;
      }
    })
    .catch((err) => {
      console.error('[pipeline] Fatal error:', err);
      process.exitCode = 1;
    });
}

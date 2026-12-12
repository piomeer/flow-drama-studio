import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import type { z } from 'zod';
import { EnglishDramaPropsSchema } from '../src/drama-schema';
import { AssetRegistrySchema, EpisodeSpecSchema, type AssetRegistry, type EpisodeSpec, type EpisodeTarget } from '../src/episode-spec';
import { dedupeFilesByContent, isFile, sha256File } from './file-io';
import {
  createEpisodeAudioResolver, defaultCleanVocalsPath, getTimelineEdit, resolveEpisodeAudio, validateEpisodeSpec,
  type EpisodeAudioResolver, type EpisodeIssue, type EpisodeValidation,
} from './validate-episode';
import { buildSyncedTts, computeTtsInputHash, defaultVoicesPath, readCachedTts } from './tts-cache';

const defaultAssetsPath = fileURLToPath(new URL('../../eng/assets/assets.json', import.meta.url));

interface CompileOptions {
  assetsPath?: string;
  voicesPath?: string;
  audioAssetsPath?: string;
  validateOnly?: boolean;
  strictMedia?: boolean;
  requireSyncedTts?: boolean;
}

interface CompileResult extends EpisodeValidation {
  outputFiles: string[];
}

const STORYBOARD_ORDERS: Record<'2x1' | '3x1' | '2x2', string[]> = {
  '2x1': ['LEFT', 'RIGHT'],
  '3x1': ['LEFT', 'CENTRE', 'RIGHT'],
  '2x2': ['TOP LEFT', 'TOP RIGHT', 'BOTTOM LEFT', 'BOTTOM RIGHT'],
};

/**
 * Compiles a pure-positive 2D storyboard contact-sheet prompt for Nano Banana 3
 * combining globalStyle, asset promptAnchors, matching stateLedger entries, and panels.
 */
export function buildStoryboardPrompt(
  capture: EpisodeSpec['captures'][number],
  spec: EpisodeSpec,
  registry: AssetRegistry,
): string {
  const storyboard = capture.storyboard;
  if (!storyboard) {
    throw new Error(`Capture ${capture.id} does not define a storyboard.`);
  }
  const { imageStylePrefix, imageStyleSuffix } = registry.globalStyle;
  const anchors = [...new Set(capture.refAssets)].map((id) => registry.assets[id]?.promptAnchor).filter(Boolean);
  const positions = STORYBOARD_ORDERS[storyboard.layout];
  const orderText = positions.map((pos, index) => `Panel ${String.fromCharCode(65 + index)} is ${pos.toLowerCase()}`).join('; ');
  const ledgerEntries = (spec.stateLedger ?? []).filter((entry) => entry.captureId === capture.id);

  const lines = [
    `Create one clean ${storyboard.layout} storyboard contact sheet containing exactly ${storyboard.panels.length} widescreen panels (${orderText}).`,
    imageStylePrefix,
    ...anchors,
  ];
  if (ledgerEntries.length > 0) {
    lines.push('CONTINUITY STATE:');
    for (const entry of ledgerEntries) {
      const avoid = entry.mustAvoid?.length ? ` Avoid: ${entry.mustAvoid.join('; ')}.` : '';
      lines.push(`- ${entry.subject}: ${entry.state}${avoid}`);
    }
  }
  for (const [index, panel] of storyboard.panels.entries()) {
    const label = String.fromCharCode(65 + index);
    const pos = positions[index] ?? `SLOT ${index + 1}`;
    lines.push(`PANEL ${label} - ${pos}:`);
    lines.push(`MOMENT: ${panel.moment}`);
    lines.push(`FRAMING: ${panel.framing}`);
    lines.push(`ACTION: ${panel.action}`);
    if (panel.mustAvoid?.length) {
      lines.push(`AVOID: ${panel.mustAvoid.join('; ')}`);
    }
  }
  lines.push(imageStyleSuffix);
  return lines.join('\n\n');
}

export function buildKeyframeQueue(spec: EpisodeSpec, registry: AssetRegistry, assetsDir: string, episodeDir: string) {
  const { imageStylePrefix, imageStyleSuffix } = registry.globalStyle;
  return {
    episodeId: spec.episodeId,
    items: spec.captures.flatMap((capture) => {
      const assets = [...new Set(capture.refAssets)].map((id) => registry.assets[id]);
      const images = assets.flatMap((asset) => asset.referenceImages.map((file) => path.resolve(assetsDir, file)));
      const referenceImages = dedupeFilesByContent(images);
      const anchors = new Set(assets.map((asset) => asset.promptAnchor));
      const buildItem = (captureId: string, keyframe: typeof capture.keyframe) => {
        const thinking = keyframe.thinking ?? (keyframe.model === 'nano_banana_3' ? 'medium' as const : undefined);
        const resolution = keyframe.resolution ?? (keyframe.model === 'nano_banana_3' ? '1K' as const : undefined);
        return {
          captureId,
          model: keyframe.model,
          ...(thinking !== undefined ? { thinking } : {}),
          ...(resolution !== undefined ? { resolution } : {}),
          status: keyframe.status,
          referenceImages,
          assembledPrompt: [imageStylePrefix, keyframe.prompt, ...anchors, imageStyleSuffix].join('\n\n'),
          outputFile: path.resolve(episodeDir, keyframe.outputFile),
        };
      };
      const start = {
        ...buildItem(capture.id, capture.keyframe),
        ...(capture.storyboard ? {
          storyboardLayout: capture.storyboard.layout,
          storyboardPrompt: buildStoryboardPrompt(capture, spec, registry),
          ...(capture.storyboard.outputFile ? { storyboardOutputFile: path.resolve(episodeDir, capture.storyboard.outputFile) } : {}),
        } : {}),
      };
      if (capture.video.frameMode !== 'start_end' || !capture.endKeyframe) return [start];
      return [start, {
        ...buildItem(`${capture.id}_end`, capture.endKeyframe),
        frameRole: 'end' as const,
        parentCaptureId: capture.id,
      }];
    }),
  };
}

function checkApprovedKeyframe(
  frame: EpisodeSpec['captures'][number]['keyframe'],
  episodeDir: string,
  label: string,
): { image: string; sha256: string } | { reason: string } {
  if (frame.status !== 'approved') {
    return { reason: `${label} is ${frame.status}. An approved ${label.toLowerCase()} is required.` };
  }
  const image = path.resolve(episodeDir, frame.outputFile);
  if (!isFile(image)) return { reason: `Missing ${label.toLowerCase()}: ${image}` };
  const sha256 = sha256File(image);
  if (frame.approvedSha256 !== undefined && sha256 !== frame.approvedSha256.toLowerCase()) {
    return { reason: `${label} SHA-256 differs from the approved SHA-256: ${image}` };
  }
  return { image, sha256 };
}

export function buildVideoQueue(spec: EpisodeSpec, registry: AssetRegistry, episodeDir: string) {
  const ready = [];
  const completed = [];
  const blocked: Array<{ captureId: string; reason: string }> = [];

  for (const capture of spec.captures) {
    const { id: captureId, keyframe, endKeyframe, video } = capture;
    const startFrame = checkApprovedKeyframe(keyframe, episodeDir, 'Keyframe');
    if ('reason' in startFrame) {
      blocked.push({ captureId, reason: startFrame.reason });
      continue;
    }

    let endFrame: typeof startFrame | undefined;
    if (video.frameMode === 'start_end') {
      if (!endKeyframe) {
        blocked.push({ captureId, reason: 'Missing end keyframe configuration for start_end.' });
        continue;
      }
      const checkedEndFrame = checkApprovedKeyframe(endKeyframe, episodeDir, 'End keyframe');
      if ('reason' in checkedEndFrame) {
        blocked.push({ captureId, reason: checkedEndFrame.reason });
        continue;
      }
      endFrame = checkedEndFrame;
    }

    const outputFile = path.resolve(episodeDir, video.outputFile);
    const isCompleted = video.status === 'approved' && isFile(outputFile);
    if (!isCompleted && video.model !== 'veo_3.1_lite' && video.model !== 'omni_1.2_flash') {
      blocked.push({ captureId, reason: 'New Flow video submissions must use omni_1.2_flash or veo_3.1_lite.' });
      continue;
    }

    const resolution = video.resolution ?? (video.model === 'omni_1.2_flash' ? '360p' as const : undefined);
    const stateLedger = (spec.stateLedger ?? [])
      .filter((entry) => entry.captureId === captureId)
      .map(({ subject, state, mustAvoid }) => ({ subject, state, ...(mustAvoid?.length ? { mustAvoid } : {}) }));
    const styleGuard = registry.globalStyle.videoStyleGuard.trim();
    const assembledPrompt = video.prompt.includes(styleGuard) ? video.prompt : `${video.prompt}\n\n${styleGuard}`;
    const item = {
      captureId,
      model: video.model,
      ...(resolution === undefined ? {} : { resolution }),
      ...(video.durationSec === undefined ? {} : { durationSec: video.durationSec }),
      frameMode: video.frameMode,
      status: video.status,
      spokenLanguage: video.spokenLanguage,
      ...(video.expectedDialogue === undefined ? {} : { expectedDialogue: video.expectedDialogue }),
      startFrameImage: startFrame.image,
      startFrameSha256: startFrame.sha256,
      ...(endFrame && { endFrameImage: endFrame.image, endFrameSha256: endFrame.sha256 }),
      ...(stateLedger.length > 0 ? { stateLedger } : {}),
      assembledPrompt,
      outputFile,
    };
    if (isCompleted) completed.push(item);
    else ready.push(item);
  }

  return { episodeId: spec.episodeId, ready, completed, blocked };
}

export function buildRemotionJob(
  spec: EpisodeSpec,
  episodeDir: string,
  target: EpisodeTarget,
  resolveAudio: EpisodeAudioResolver = createEpisodeAudioResolver(episodeDir),
  voicesPath = defaultVoicesPath,
) {
  const captures = new Map(spec.captures.map((capture) => [capture.id, capture]));
  const { width, height, layout, renderCover, coverFrame, codec } = spec.render[target];
  const { captureId: coverCaptureId, ...cover } = spec.cover;
  const jobId = `${spec.episodeId}-${target}`;
  const extension = codec === 'vp8' || codec === 'vp9' ? 'webm' : 'mp4';
  const credits = new Set<string>();

  function resolveCreditedAudio(src: string, kind: 'bgm' | 'sfx'): string {
    const attribution = resolveAudio.getAttribution?.(src);
    if (attribution?.trim()) credits.add(attribution.trim());
    return resolveAudio(src, kind);
  }

  function videoSrc(captureId: string): string {
    const capture = captures.get(captureId);
    if (!capture) throw new Error(`Unknown capture: ${captureId}`);
    return path.resolve(episodeDir, capture.video.outputFile);
  }

  const bgmSrc = spec.bgmSrc && resolveCreditedAudio(spec.bgmSrc, 'bgm');
  const shots = spec.timeline.map((shot) => {
    const { cleanVocalsSrc, ...edit } = getTimelineEdit(shot, target);
    const tts = edit.tts && { ...edit.tts, outputFile: path.resolve(episodeDir, edit.tts.outputFile) };
    const cached = tts && readCachedTts(tts.outputFile, computeTtsInputHash(tts, voicesPath), tts.clauses.length);
    return {
      ...edit,
      videoSrc: videoSrc(shot.captureId),
      ...(edit.cleanVocals && edit.originalVolume > 0 ? {
        cleanVocalsSrc: path.resolve(episodeDir, cleanVocalsSrc ?? defaultCleanVocalsPath(shot.captureId)),
      } : {}),
      callouts: shot.callouts ?? [],
      tts,
      voiceovers: edit.voiceovers.map((event) => ({ ...event, src: resolveEpisodeAudio(event.src, episodeDir) })),
      sfx: edit.sfx.map((event) => ({ ...event, src: resolveCreditedAudio(event.src, 'sfx') })),
      ...(tts && cached ? buildSyncedTts(edit, tts, cached).fields : {}),
    };
  });

  return {
    jobId,
    compositionId: target === 'landscape' ? 'EnglishDrama' : 'EnglishDramaPortrait',
    outputFile: `${jobId}.${extension}`,
    renderCover,
    coverFrame,
    codec,
    ...(credits.size > 0 ? { credits: [...credits] } : {}),
    props: EnglishDramaPropsSchema.parse({
      episodeTitle: spec.episodeTitle,
      lessonBadge: spec.lessonBadge,
      vocabFooter: spec.vocabFooter,
      bgmSrc,
      bgmVolume: spec.bgmVolume,
      ...(spec.bgmDucking === undefined ? {} : { bgmDucking: spec.bgmDucking }),
      fps: spec.fps,
      width,
      height,
      layout,
      cover: { ...cover, videoSrc: videoSrc(coverCaptureId) },
      shots,
    }),
  };
}

function loadJson<T>(file: string, schema: z.ZodType<T>, errors: EpisodeIssue[]): T | undefined {
  let data: unknown;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    errors.push({ code: 'JSON_READ_ERROR', path: file, message: String(error) });
    return;
  }

  const result = schema.safeParse(data);
  if (result.success) return result.data;
  for (const issue of result.error.issues) {
    const field = issue.path.reduce<string>((prefix, part) =>
      typeof part === 'number' ? `${prefix}[${part}]` : `${prefix}.${String(part)}`, '');
    errors.push({ code: 'SCHEMA_ERROR', path: file + field, message: issue.message });
  }
}

export function compileEpisode(specPath: string, options: CompileOptions = {}): CompileResult {
  const episodeDir = path.dirname(path.resolve(specPath));
  const assetsPath = path.resolve(options.assetsPath ?? defaultAssetsPath);
  const assetsDir = path.dirname(assetsPath);
  const errors: EpisodeIssue[] = [];
  const spec = loadJson(specPath, EpisodeSpecSchema, errors);
  const registry = loadJson(assetsPath, AssetRegistrySchema, errors);
  if (!spec || !registry) return { valid: false, errors, warnings: [], outputFiles: [] };

  const resolveAudio = createEpisodeAudioResolver(episodeDir, options.audioAssetsPath);
  const voicesPath = path.resolve(options.voicesPath ?? defaultVoicesPath);
  const validation = validateEpisodeSpec(spec, {
    assetsRegistry: registry,
    assetsDir,
    episodeDir,
    voicesPath,
    strictMedia: options.strictMedia,
    requireSyncedTts: options.requireSyncedTts,
  }, resolveAudio);
  if (!validation.valid || options.validateOnly) return { ...validation, outputFiles: [] };

  const manifests = {
    'flow-keyframes.json': buildKeyframeQueue(spec, registry, assetsDir, episodeDir),
    'flow-videos.json': buildVideoQueue(spec, registry, episodeDir),
    'remotion-landscape.json': buildRemotionJob(spec, episodeDir, 'landscape', resolveAudio, voicesPath),
    'remotion-portrait.json': buildRemotionJob(spec, episodeDir, 'portrait', resolveAudio, voicesPath),
  };
  const generatedDir = path.join(episodeDir, 'generated');
  fs.mkdirSync(generatedDir, { recursive: true });
  const stagingDir = fs.mkdtempSync(path.join(generatedDir, '.compile-'));
  const outputFiles = [];
  try {
    for (const [name, manifest] of Object.entries(manifests)) {
      fs.writeFileSync(path.join(stagingDir, name), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    }
    for (const name of Object.keys(manifests)) {
      const outputFile = path.join(generatedDir, name);
      fs.renameSync(path.join(stagingDir, name), outputFile);
      outputFiles.push(outputFile);
    }
  } finally {
    for (const name of fs.readdirSync(stagingDir)) fs.unlinkSync(path.join(stagingDir, name));
    fs.rmdirSync(stagingDir);
  }

  return { ...validation, outputFiles };
}

function main() {
  const usage = 'Usage: npm run episode:compile -- --spec <episode-spec.json> [--assets <assets.json>] [--voices <voices.json>] [--audio-assets <audio-assets.json>] [--validate-only] [--strict-media] [--require-synced-tts]';
  const { values } = parseArgs({
    options: {
      spec: { type: 'string' },
      assets: { type: 'string' },
      voices: { type: 'string' },
      'audio-assets': { type: 'string' },
      'validate-only': { type: 'boolean' },
      'strict-media': { type: 'boolean' },
      'require-synced-tts': { type: 'boolean' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  if (!values.spec) throw new Error(usage);

  const result = compileEpisode(values.spec, {
    assetsPath: values.assets,
    voicesPath: values.voices,
    audioAssetsPath: values['audio-assets'],
    validateOnly: values['validate-only'],
    strictMedia: values['strict-media'],
    requireSyncedTts: values['require-synced-tts'],
  });
  for (const issue of result.warnings) console.warn(`Warning [${issue.code}] ${issue.path}: ${issue.message}`);
  for (const issue of result.errors) console.error(`Error [${issue.code}] ${issue.path}: ${issue.message}`);
  if (!result.valid) {
    process.exitCode = 1;
  } else if (values['validate-only']) {
    console.log('Episode validation passed.');
  } else {
    for (const file of result.outputFiles) console.log(`Wrote ${file}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { AudioAssetRegistrySchema, isAudioAssetId, type AudioAssetItem, type AudioAssetRegistry } from '../src/audio-assets';
import type { AssetRegistry, EpisodeSpec, EpisodeTarget } from '../src/episode-spec';
import { dedupeFilesByContent, isFile, pathKey, sha256File } from './file-io';

export { isFile } from './file-io';

export const defaultAudioAssetsPath = fileURLToPath(new URL('../../eng/audio_assets/audio-assets.json', import.meta.url));
const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const voiceRegistrySchema = z.array(z.object({ id: z.string().min(1) }));
const whisperInstruction = /\bwhisper(?:s|ed|ing)?\b|耳语|悄悄话|低语/i;
const chineseText = /[\u4e00-\u9fff]/;
const chinesePunctuation = /[，。！？、]/;

function findBareEnglish(speak: string, names: Set<string>): string | undefined {
  const clause = speak.trim();
  if (!chineseText.test(clause)) return;
  // Match whole English phrases, including contractions, before checking for an isolated word.
  const phrases = clause.matchAll(/[a-z]+(?:['‘’][a-z]+)*(?:[\s-]+[a-z]+(?:['‘’][a-z]+)*)*/gi);
  for (const { 0: phrase, index } of phrases) {
    if (!/^[a-z]{2,4}$/i.test(phrase) || names.has(phrase.toLowerCase())) continue;
    const before = clause.charAt(index - 1);
    const after = clause.slice(index + phrase.length);
    const next = after.charAt(0);
    if (/[a-z0-9_]/i.test(before) || /[a-z0-9_]/i.test(next)) continue;
    if (chinesePunctuation.test(before) || chinesePunctuation.test(next)
      || (index === 0 && /^\s*[\u4e00-\u9fff，。！？、]/.test(after))) return phrase;
  }
}

export interface EpisodeIssue {
  code: string;
  path: string;
  message: string;
}

export interface EpisodeValidation {
  valid: boolean;
  errors: EpisodeIssue[];
  warnings: EpisodeIssue[];
}

const BACKWARD_REF_RULES: ReadonlyArray<{ pattern: RegExp; reason: string }> = [
  { pattern: /\bfrom\s+(?:segment|seg|shot|scene)\s+\d+/i, reason: 'refers back to another shot' },
  { pattern: /\b(?:as|like)\s+in\s+(?:segment|seg|shot|scene)\s+\d+/i, reason: 'refers back to another shot' },
  { pattern: /\b(?:the\s+same\s+(?:room|courtyard|location|bag|schoolbag|prop|costume|outfit|person|character|boy|girl|man|woman))\b/i, reason: '"the same X" assumes implicit memory' },
  { pattern: /\bas\s+(?:before|established|previously|earlier)\b/i, reason: 'refers to earlier context' },
  { pattern: /\bcontinuing\s+from\s+(?:before|the\s+previous|earlier)\b/i, reason: 'vague continuation; describe the incoming state in full' },
  { pattern: /\bstill\s+(?:holding|wearing|wet|dirty|torn|open|closed|muddy)\b/i, reason: '"still X" assumes memory; state the current condition outright' },
  { pattern: /\bsame\s+as\s+(?:above|before|previous)\b/i, reason: 'refers to earlier context' },
  { pattern: /\bpreviously\s+(?:seen|shown|established)\b/i, reason: 'refers to earlier context' },
];

const TEXT_BLEED_RULES: ReadonlyArray<{ pattern: RegExp; reason: string }> = [
  { pattern: /#(?:[0-9a-f]{6}(?:[0-9a-f]{2})?)\b/i, reason: 'hex color code; use plain color words instead' },
  { pattern: /#(?=[0-9a-f]*[a-f])[0-9a-f]{3,4}\b/i, reason: 'short hex color code; use plain color words instead' },
  { pattern: /\b[1-9]\d{2,4}\s?K\b/, reason: 'Kelvin color temperature; use plain lighting words instead' },
  {
    pattern: /\((?:[A-Z][A-Za-z']*\s+){1,4}(?:Room|Courtyard|Hallway|Street|Lane|Interior|Exterior|Classroom|Kitchen|House|Garden|Park|School)\)/,
    reason: 'bracketed set label may render as visible text',
  },
];

/**
 * Checks a keyframe or video prompt for cross-shot backward references,
 * text-bleed tokens, em dashes, and missing AUDIO blocks on active videos.
 */
export function lintPromptPreflight(
  prompt: string,
  stage: 'keyframe' | 'endKeyframe' | 'video',
  fieldPath: string,
  options?: { checkAudioBlock?: boolean },
): { errors: EpisodeIssue[]; warnings: EpisodeIssue[] } {
  const errors: EpisodeIssue[] = [];
  const warnings: EpisodeIssue[] = [];

  for (const { pattern, reason } of BACKWARD_REF_RULES) {
    const match = pattern.exec(prompt);
    if (match) {
      errors.push({
        code: 'PROMPT_BACKWARD_REFERENCE',
        path: fieldPath,
        message: `Avoid backward reference ${JSON.stringify(match[0])} (${reason}); make each prompt self-contained.`,
      });
    }
  }

  for (const { pattern, reason } of TEXT_BLEED_RULES) {
    const match = pattern.exec(prompt);
    if (match) {
      errors.push({
        code: 'PROMPT_TEXT_BLEED_TOKEN',
        path: fieldPath,
        message: `Remove text-bleed token ${JSON.stringify(match[0])} (${reason}).`,
      });
    }
  }

  if (prompt.includes('\u2014')) {
    warnings.push({
      code: 'PROMPT_EM_DASH',
      path: fieldPath,
      message: 'Avoid em dashes (—) in prompts; use ":", ",", ".", or " - " instead.',
    });
  }

  if (stage === 'video' && options?.checkAudioBlock && !/(?:^|\n)\s*AUDIO\s*:/i.test(prompt)) {
    warnings.push({
      code: 'VIDEO_PROMPT_MISSING_AUDIO_BLOCK',
      path: fieldPath,
      message: 'Add an explicit AUDIO: block (Dialogue / SFX / Ambient / Not heard) to prevent unwanted background music.',
    });
  }

  return { errors, warnings };
}

interface ValidationOptions {
  assetsRegistry: AssetRegistry;
  assetsDir: string;
  episodeDir: string;
  voicesPath: string;
  audioAssetsPath?: string;
  strictMedia?: boolean;
  requireSyncedTts?: boolean;
}

function isRemote(src: string): boolean {
  return /^(?:https?:\/\/|data:)/i.test(src);
}

export function resolveEpisodeAudio(src: string, episodeDir: string): string {
  if (isRemote(src) || path.isAbsolute(src) || src.startsWith('sfx/')) return src;
  return path.resolve(episodeDir, src);
}

class AudioAssetResolutionError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

export function resolveAudioAsset(
  src: string,
  episodeDir: string,
  audioRegistry: AudioAssetRegistry | undefined,
  audioAssetsDir: string,
): string {
  if (!isAudioAssetId(src)) return resolveEpisodeAudio(src, episodeDir);

  const entry = audioRegistry?.assets[src];
  if (!entry) throw new AudioAssetResolutionError('UNKNOWN_AUDIO_ASSET', `Unknown audio asset: ${src}`);
  const file = path.resolve(audioAssetsDir, entry.file);
  if (!isFile(file)) throw new AudioAssetResolutionError('MISSING_AUDIO_ASSET', `Missing file for ${src}: ${file}`);
  return file;
}

export function readAudioAssetRegistry(file: string): AudioAssetRegistry | undefined {
  let data: string;
  try {
    data = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  return AudioAssetRegistrySchema.parse(JSON.parse(data.replace(/^\uFEFF/, '')));
}

export type EpisodeAudioResolver = ((src: string, kind: AudioAssetItem['kind']) => string) & {
  getAttribution?: (id: string) => string | undefined;
};

export function createEpisodeAudioResolver(episodeDir: string, audioAssetsPath = defaultAudioAssetsPath): EpisodeAudioResolver {
  const registryPath = path.resolve(audioAssetsPath);
  const registryDir = path.dirname(registryPath);
  let registry: AudioAssetRegistry | undefined;
  let registryError: AudioAssetResolutionError | undefined;
  try {
    registry = readAudioAssetRegistry(registryPath);
  } catch (error) {
    registryError = new AudioAssetResolutionError('INVALID_AUDIO_ASSETS_REGISTRY', `${registryPath}: ${String(error)}`);
  }

  const resolve = (src: string, kind: AudioAssetItem['kind']) => {
    if (isAudioAssetId(src)) {
      if (!src.startsWith(`${kind}.`)) {
        throw new AudioAssetResolutionError('AUDIO_ASSET_KIND_MISMATCH', `Expected a ${kind} audio asset, got ${src}.`);
      }
      if (registryError) throw registryError;
    }
    return resolveAudioAsset(src, episodeDir, registry, registryDir);
  };
  return Object.assign(resolve, { getAttribution: (id: string) => registry?.assets[id]?.attribution });
}

export function getTimelineEdit(shot: EpisodeSpec['timeline'][number], target: EpisodeTarget) {
  const { captureId: _captureId, portraitOverride, ...base } = shot;
  if (target === 'landscape' || !portraitOverride) return base;

  const { camera, ...overrides } = portraitOverride;
  return { ...base, ...overrides, camera: camera ? { ...base.camera, ...camera } : base.camera };
}

export function defaultCleanVocalsPath(captureId: string): string {
  return `audio/${captureId}_vocals.wav`;
}

function forbiddenPattern(term: string): RegExp {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  return new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, 'iu');
}

export function validateEpisodeSpec(
  spec: EpisodeSpec,
  options: ValidationOptions,
  resolveAudio = createEpisodeAudioResolver(options.episodeDir, options.audioAssetsPath),
): EpisodeValidation {
  const { assetsRegistry, assetsDir, episodeDir, voicesPath, strictMedia, requireSyncedTts } = options;
  const errors: EpisodeIssue[] = [];
  const warnings: EpisodeIssue[] = [];
  const mediaIssues = strictMedia ? errors : warnings;
  const blockedTerms = assetsRegistry.globalStyle.forbiddenPromptTerms.map((term) => ({
    term,
    pattern: forbiddenPattern(term),
  }));
  const captureIds = new Set<string>();
  const shotIds = new Set<string>();
  const checkedAssets = new Set<string>();
  const captureOutputs = new Set<string>();
  const characterNames = new Set(['leo']);
  for (const [id, asset] of Object.entries(assetsRegistry.assets)) {
    if (asset.kind !== 'character') continue;
    characterNames.add(id.replace(/^char\./, '').replace(/_v\d+$/, '').toLowerCase());
    if (asset.voiceId) characterNames.add(asset.voiceId.toLowerCase());
  }
  let voiceIds: Set<string> | undefined;

  if (
    spec.timeline.some((shot) => shot.tts || shot.portraitOverride?.tts)
    || Object.values(assetsRegistry.assets).some((asset) => asset.voiceId)
  ) {
    try {
      const voices = voiceRegistrySchema.parse(JSON.parse(fs.readFileSync(voicesPath, 'utf8').replace(/^\uFEFF/, '')));
      voiceIds = new Set(voices.map(({ id }) => id));
    } catch (error) {
      errors.push({ code: 'INVALID_VOICES_REGISTRY', path: voicesPath, message: String(error) });
    }
  }

  function checkFile(file: string, field: string, code: string, issues = mediaIssues) {
    if (!isFile(file)) issues.push({ code, path: field, message: `Missing file: ${file}` });
  }

  function checkAudio(src: string, field: string, code: string, kind?: AudioAssetItem['kind']) {
    if (kind && isAudioAssetId(src)) {
      try {
        resolveAudio(src, kind);
      } catch (error) {
        if (!(error instanceof AudioAssetResolutionError)) throw error;
        errors.push({ code: error.code, path: field, message: error.message });
      }
      return;
    }
    if (isRemote(src)) return;
    const file = src.startsWith('sfx/') ? path.join(publicDir, src) : resolveEpisodeAudio(src, episodeDir);
    checkFile(file, field, code);
  }

  function checkCaptureRef(id: string, field: string) {
    if (!captureIds.has(id)) {
      errors.push({ code: 'INVALID_CAPTURE_REF', path: field, message: `Unknown capture: ${id}` });
    }
  }

  for (const [index, capture] of spec.captures.entries()) {
    const field = `captures[${index}]`;
    if (captureIds.has(capture.id)) {
      errors.push({ code: 'DUPLICATE_CAPTURE_ID', path: `${field}.id`, message: `Duplicate capture: ${capture.id}` });
    }
    captureIds.add(capture.id);

    for (const [refIndex, ref] of capture.refAssets.entries()) {
      const refField = `${field}.refAssets[${refIndex}]`;
      if (!Object.hasOwn(assetsRegistry.assets, ref)) {
        errors.push({
          code: 'UNKNOWN_ASSET_REF',
          path: refField,
          message: `${ref}：请用户确认新增角色、场景或道具，并登记到 eng/assets/assets.json 后再使用。`,
        });
        continue;
      }
      if (checkedAssets.has(ref)) continue;
      checkedAssets.add(ref);
      const asset = assetsRegistry.assets[ref];
      if (asset.voiceId && voiceIds && !voiceIds.has(asset.voiceId)) {
        errors.push({ code: 'UNKNOWN_ASSET_VOICE', path: `assets.${ref}.voiceId`, message: `Unknown CosyVoice voice on asset ${ref}: ${asset.voiceId}` });
      }
      for (const image of [...asset.referenceImages, ...(asset.altReferenceImages ?? [])]) {
        checkFile(path.resolve(assetsDir, image), refField, 'MISSING_REFERENCE_IMAGE', errors);
      }
    }

    const resolvedRefImages = dedupeFilesByContent(
      capture.refAssets
        .filter((ref) => Object.hasOwn(assetsRegistry.assets, ref))
        .flatMap((ref) => assetsRegistry.assets[ref].referenceImages.map((file) => path.resolve(assetsDir, file))),
    );
    if (resolvedRefImages.length > 4) {
      warnings.push({
        code: 'TOO_MANY_REFERENCE_IMAGES',
        path: `${field}.refAssets`,
        message: `${capture.id} resolves to ${resolvedRefImages.length} reference images (>4). Consider trimming redundant refs for Flow upload limits.`,
      });
    }

    if (capture.video.frameMode === 'start_end' && !capture.endKeyframe) {
      errors.push({
        code: 'MISSING_END_KEYFRAME',
        path: `${field}.endKeyframe`,
        message: `${capture.id} requires an end keyframe when video.frameMode is start_end.`,
      });
    }

    for (const stage of ['keyframe', 'endKeyframe', 'video'] as const) {
      const media = capture[stage];
      if (!media) continue;
      for (const { term, pattern } of blockedTerms) {
        if (pattern.test(media.prompt)) {
          errors.push({
            code: 'FORBIDDEN_PROMPT_TERM',
            path: `${field}.${stage}.prompt`,
            message: `Remove the forbidden prompt term ${JSON.stringify(term)}.`,
          });
        }
      }
      const preflight = lintPromptPreflight(media.prompt, stage, `${field}.${stage}.prompt`, {
        checkAudioBlock: stage === 'video' && capture.video.status !== 'approved',
      });
      errors.push(...preflight.errors);
      warnings.push(...preflight.warnings);
      const output = media.outputFile;
      const outputKey = process.platform === 'win32' ? output.toLowerCase() : output;
      if (captureOutputs.has(outputKey)) {
        errors.push({ code: 'DUPLICATE_CAPTURE_OUTPUT', path: `${field}.${stage}.outputFile`, message: `Output is already used: ${output}` });
      }
      captureOutputs.add(outputKey);
    }

    if (capture.video.model !== 'veo_3.1_lite' && capture.video.model !== 'omni_1.2_flash') {
      if (capture.video.status === 'approved') {
        warnings.push({ code: 'MODEL_COST_WARNING', path: `${field}.video.model`, message: `${capture.id}: prefer omni_1.2_flash or veo_3.1_lite to save Flow credits.` });
      } else {
        errors.push({ code: 'FORBIDDEN_NON_LITE_VIDEO_MODEL', path: `${field}.video.model`, message: 'New Flow video submissions must use omni_1.2_flash or veo_3.1_lite.' });
      }
    }
    for (const stage of ['keyframe', 'endKeyframe'] as const) {
      if (stage === 'endKeyframe' && capture.video.frameMode !== 'start_end') continue;
      const frame = capture[stage];
      if (!frame) continue;
      const frameFile = path.resolve(episodeDir, frame.outputFile);
      const frameExists = (frame.status === 'approved' || frame.approvedSha256 !== undefined) && isFile(frameFile);
      if (frame.approvedSha256 !== undefined && frameExists && sha256File(frameFile) !== frame.approvedSha256.toLowerCase()) {
        errors.push({
          code: 'KEYFRAME_HASH_MISMATCH',
          path: `${field}.${stage}.approvedSha256`,
          message: `File SHA-256 differs from the approved SHA-256: ${frameFile}`,
        });
      }
      if (frame.status === 'approved') {
        if (!frameExists) {
          mediaIssues.push({ code: 'MISSING_KEYFRAME', path: `${field}.${stage}.outputFile`, message: `Missing file: ${frameFile}` });
        }
      } else {
        const label = stage === 'endKeyframe' ? 'end keyframe' : 'keyframe';
        warnings.push({
          code: 'KEYFRAME_NOT_APPROVED_FOR_VIDEO',
          path: `${field}.${stage}.status`,
          message: `${capture.id} ${label} is ${frame.status}. Video requires an approved ${label}.`,
        });
      }
    }
    checkFile(path.resolve(episodeDir, capture.video.outputFile), `${field}.video.outputFile`, 'MISSING_RAW_VIDEO');

    if (capture.storyboard) {
      const expectedPanels: Record<'2x1' | '3x1' | '2x2', number> = { '2x1': 2, '3x1': 3, '2x2': 4 };
      const expectedCount = expectedPanels[capture.storyboard.layout];
      if (capture.storyboard.panels.length !== expectedCount) {
        errors.push({
          code: 'STORYBOARD_PANEL_COUNT_MISMATCH',
          path: `${field}.storyboard.panels`,
          message: `${capture.id} storyboard layout ${capture.storyboard.layout} requires ${expectedCount} panels, got ${capture.storyboard.panels.length}.`,
        });
      }
      for (const [panelIndex, panel] of capture.storyboard.panels.entries()) {
        const panelAudit = lintPromptPreflight(panel.action, 'keyframe', `${field}.storyboard.panels[${panelIndex}].action`);
        errors.push(...panelAudit.errors);
        warnings.push(...panelAudit.warnings);
      }
    }
  }

  const seenLedgerKeys = new Set<string>();
  for (const [index, entry] of (spec.stateLedger ?? []).entries()) {
    const ledgerField = `stateLedger[${index}]`;
    if (!captureIds.has(entry.captureId)) {
      errors.push({
        code: 'INVALID_STATE_LEDGER_CAPTURE',
        path: `${ledgerField}.captureId`,
        message: `Unknown capture in stateLedger: ${entry.captureId}`,
      });
    }
    const ledgerKey = `${entry.captureId}::${entry.subject.toLowerCase()}`;
    if (seenLedgerKeys.has(ledgerKey)) {
      errors.push({
        code: 'DUPLICATE_STATE_LEDGER_ENTRY',
        path: ledgerField,
        message: `Duplicate stateLedger entry for ${entry.captureId} and subject "${entry.subject}".`,
      });
    }
    seenLedgerKeys.add(ledgerKey);
    const stateAudit = lintPromptPreflight(entry.state, 'keyframe', `${ledgerField}.state`);
    errors.push(...stateAudit.errors);
    warnings.push(...stateAudit.warnings);
  }

  for (const [index, shot] of spec.timeline.entries()) {
    const field = `timeline[${index}]`;
    if (shotIds.has(shot.id)) {
      errors.push({ code: 'DUPLICATE_SHOT_ID', path: `${field}.id`, message: `Duplicate shot: ${shot.id}` });
    }
    shotIds.add(shot.id);
    checkCaptureRef(shot.captureId, `${field}.captureId`);

    for (const [calloutIndex, callout] of (shot.callouts ?? []).entries()) {
      if (callout.endSec <= callout.startSec) {
        errors.push({
          code: 'INVALID_CALLOUT_RANGE',
          path: `${field}.callouts[${calloutIndex}].endSec`,
          message: 'Callout endSec must be greater than startSec.',
        });
      }
    }

    const portrait = shot.portraitOverride;
    const variants = [
      { target: 'landscape' as const, config: shot, field },
      ...(portrait ? [{ target: 'portrait' as const, config: portrait, field: `${field}.portraitOverride` }] : []),
    ];
    for (const { target, config, field: editField } of variants) {
      const { trimStartSec, trimEndSec } = config;
      if ((trimStartSec !== undefined || trimEndSec !== undefined)
        && (trimEndSec ?? shot.trimEndSec) <= (trimStartSec ?? shot.trimStartSec)) {
        errors.push({ code: 'INVALID_TRIM_RANGE', path: `${editField}.trimEndSec`, message: 'End trim must be greater than start trim.' });
      }

      const edit = getTimelineEdit(shot, target);
      if (edit.cleanVocals) {
        if (edit.originalVolume <= 0) {
          warnings.push({ code: 'CLEAN_VOCALS_ON_MUTED_SHOT', path: `${editField}.cleanVocals`, message: 'Clean vocals are inaudible when originalVolume is zero.' });
        } else {
          const file = path.resolve(episodeDir, edit.cleanVocalsSrc ?? defaultCleanVocalsPath(shot.captureId));
          checkFile(file, `${editField}.cleanVocalsSrc`, 'MISSING_CLEAN_VOCALS');
        }
        if (edit.tts) {
          warnings.push({ code: 'CLEAN_VOCALS_WITH_TTS', path: `${editField}.cleanVocals`, message: 'This edit enables both clean vocals and TTS.' });
        }
      }

      if (config.tts) {
        if (voiceIds && !voiceIds.has(config.tts.voice)) {
          errors.push({ code: 'UNKNOWN_TTS_VOICE', path: `${editField}.tts.voice`, message: `Unknown CosyVoice voice: ${config.tts.voice}` });
        }
        if (config.tts.instruct && whisperInstruction.test(config.tts.instruct)) {
          errors.push({ code: 'FORBIDDEN_WHISPER_INSTRUCT', path: `${editField}.tts.instruct`, message: 'Use a clear delivery for CosyVoice. Whisper instructions are forbidden.' });
        }
        for (const [clauseIndex, clause] of config.tts.clauses.entries()) {
          const clausePath = `${editField}.tts.clauses[${clauseIndex}].speak`;
          const compactLen = clause.speak.replace(/\s+/g, '').length;
          if (compactLen > 22) {
            warnings.push({
              code: 'TTS_CLAUSE_TOO_LONG',
              path: clausePath,
              message: `TTS clause is ${compactLen} chars (>22); split into shorter 1-2s clauses to keep CosyVoice energy steady.`,
            });
          }
          const bareWord = findBareEnglish(clause.speak, characterNames);
          if (bareWord) {
            warnings.push({
              code: 'MIXED_TTS_BARE_ENGLISH', path: clausePath,
              message: `CosyVoice may mispronounce the isolated English word "${bareWord}". Anchor it with an article or a short English phrase, such as "a pen".`,
            });
          }
        }
        checkFile(path.resolve(episodeDir, config.tts.outputFile), `${editField}.tts.outputFile`, 'MISSING_TTS_AUDIO',
          requireSyncedTts ? errors : warnings);
      }
      for (const [audioIndex, audio] of (config.voiceovers ?? []).entries()) {
        // Specs can retain a voiceover referencing the output that tts:sync will create.
        if (edit.tts && pathKey(path.resolve(episodeDir, edit.tts.outputFile)) === pathKey(path.resolve(episodeDir, audio.src))) {
          continue;
        }
        checkAudio(audio.src, `${editField}.voiceovers[${audioIndex}].src`, 'MISSING_VOICEOVER_AUDIO');
      }
      for (const [audioIndex, audio] of (config.sfx ?? []).entries()) {
        checkAudio(audio.src, `${editField}.sfx[${audioIndex}].src`, 'MISSING_SFX', 'sfx');
      }
    }
  }

  checkCaptureRef(spec.cover.captureId, 'cover.captureId');
  if (spec.bgmSrc) checkAudio(spec.bgmSrc, 'bgmSrc', 'MISSING_BGM', 'bgm');
  return { valid: errors.length === 0, errors, warnings };
}

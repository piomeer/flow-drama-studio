import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import type { z } from 'zod';
import { EpisodeSpecSchema, type EpisodeSpec } from '../src/episode-spec';
import { isFile } from './file-io';
import { analyzeWithWhisper, type MediaAnalysis } from './whisper';

const sheetFilter = 'fps=1,scale=480:-1,tile=4x2:padding=4:margin=4:color=black';
type EpisodeSpecInput = z.input<typeof EpisodeSpecSchema>;
type TimelineTrim = Pick<EpisodeSpec['timeline'][number], 'trimStartSec' | 'trimEndSec'>;
type TrimWindow = { suggestedTrimStartSec: number; suggestedTrimEndSec: number };
type Speech = Pick<MediaAnalysis, 'segments' | 'words'>;
type CutAudit = TimelineTrim & {
  shotId: string;
  playbackRate: number;
  unexpectedWords: Pick<MediaAnalysis['words'][number], 'word' | 'start' | 'end'>[];
  status: 'ok' | 'warn' | 'unavailable';
};
type CaptureEvaluation = {
  status: 'ok' | 'warn' | 'alert' | 'no_dialogue_expected';
  recommendedAction: 'keep_original_audio' | 'review_audio_manually' | 'replace_with_cosyvoice_or_retry' | 'visual_check_only';
  matchScore?: number;
  matchStartSec?: number;
  matchEndSec?: number;
  trailingNoiseStartSec?: number;
  trailingNoiseText?: string;
  suggestedSubtitle?: { startSec: number; endSec: number };
  missingTeachingWords?: string[];
  note?: string;
} & Partial<TrimWindow>;
type CaptureAudit = CaptureEvaluation & {
  captureId: string;
  videoPath: string;
  videoExists: boolean;
  expectedDialogue?: string;
  durationSec: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  hasAudio: boolean | null;
  transcript: string;
  segments: MediaAnalysis['segments'];
  words: MediaAnalysis['words'];
  contactSheetPath: string | null;
  timelineClipIds: string[];
  cutAudits: CutAudit[];
  notes: string[];
};
type MediaAudit = {
  episodeId: string;
  model: string;
  device: string | null;
  appliedShotIds: string[];
  captures: CaptureAudit[];
};

interface AnalyzeOptions {
  model?: string;
  apply?: boolean;
  mockWhisper?: string;
  skipSheets?: boolean;
  ffmpegPath?: string;
}

const round2 = (value: number) => Math.round(value * 100) / 100;
const timeEpsilon = 1e-9;
const americanSpelling = new Map(Object.entries({
  colour: 'color', colours: 'colors', colourful: 'colorful', favourite: 'favorite', favourites: 'favorites',
  grey: 'gray', mum: 'mom', centre: 'center', metre: 'meter', theatre: 'theater', practise: 'practice',
  recognise: 'recognize', neighbour: 'neighbor',
}));
const functionWords = new Set((
  "a an the is am are was were be it its it's this that these those what whats what's who where how "
  + "can could do does did you your i im i'm me my we our he she they them to of in on at for with and or but "
  + "not no yes oh ah uh wow hey hi hello look now here there today too very so let lets let's come go want have has"
).split(' '));

export function normalizeDialogue(text: string): string[] {
  const tokens = text.normalize('NFKC').toLowerCase().replace(/[‘’]/g, "'")
    .match(/[\p{L}\p{M}\p{N}]+(?:'[\p{L}\p{M}\p{N}]+)*/gu) ?? [];
  return tokens.map((token) => {
    if (token === "what's" || token === "it's") return token.replace("'", '');
    return americanSpelling.get(token) ?? token;
  });
}

function dialogueSimilarity(expected: string[], spoken: string[]): number {
  const remaining = new Map<string, number>();
  for (const token of expected) remaining.set(token, (remaining.get(token) ?? 0) + 1);
  let overlap = 0;
  for (const token of spoken) {
    const count = remaining.get(token) ?? 0;
    if (count === 0) continue;
    overlap += 1;
    remaining.set(token, count - 1);
  }

  // Longest common subsequence gives credit only to words heard in the right order.
  let previous = Array<number>(spoken.length + 1).fill(0);
  for (const token of expected) {
    const next = [0];
    for (const [index, word] of spoken.entries()) {
      next.push(word === token ? previous[index] + 1 : Math.max(previous[index + 1], next[index]));
    }
    previous = next;
  }
  const jaccard = overlap / (expected.length + spoken.length - overlap);
  const inOrder = previous[spoken.length] / Math.max(expected.length, spoken.length);
  return (jaccard + 2 * inOrder) / 3;
}

function findDialogueSpan(expected: string[], words: MediaAnalysis['words'], durationSec: number, preferredTrim?: TimelineTrim) {
  if (expected.length === 0) return;
  const tokens = words.filter(({ start, end }) => start <= end && start < durationSec)
    .flatMap((word) => normalizeDialogue(word.word).map((token) => ({ ...word, token })));
  let best: { score: number; start: number; end: number; confidence: number; withinTrim: boolean; spoken: string[] } | undefined;
  for (let offset = 0; offset < tokens.length; offset++) {
    for (let length = Math.max(1, expected.length - 2); length <= expected.length + 2 && offset + length <= tokens.length; length++) {
      const window = tokens.slice(offset, offset + length);
      const spoken = window.map(({ token }) => token);
      const score = dialogueSimilarity(expected, spoken);
      if (score <= 0 || (best && score < best.score)) continue;
      const start = window[0].start;
      const end = Math.min(durationSec, window[window.length - 1].end);
      if (end <= start) continue;
      const middle = (start + end) / 2;
      const withinTrim = !!preferredTrim && middle >= preferredTrim.trimStartSec && middle <= preferredTrim.trimEndSec;
      const confidence = window.reduce((sum, { probability }) => sum + probability, 0) / length;
      // Repeated dialogue can occur in both halves of a capture. Break ties using the original-audio cut.
      const breaksTie = best && (withinTrim === best.withinTrim ? confidence > best.confidence : withinTrim);
      if (!best || score > best.score || breaksTie) {
        best = { score, start, end, confidence, withinTrim, spoken };
      }
    }
  }
  return best;
}

function speechWords({ words, segments }: Speech): MediaAnalysis['words'] {
  return words.filter(({ start }) => {
    const containing = segments.filter((segment) => segment.start <= start && start < segment.end);
    return containing.length === 0 || containing.some(({ noSpeechProb }) => noSpeechProb < 0.6);
  });
}

function unexpectedSpeech(expected: string[], media: Speech): CutAudit['unexpectedWords'] {
  return speechWords(media).filter(({ word, start, end }) => end >= start && normalizeDialogue(word)
    .some((token) => token.length > 1 && !expected.includes(token)))
    .map(({ word, start, end }) => ({ word, start, end }));
}

function retainedWords(words: CutAudit['unexpectedWords'], { trimStartSec, trimEndSec }: TimelineTrim) {
  return words.filter(({ start, end }) => start < trimEndSec && end > trimStartSec);
}

function findTrailingNoise(expected: string[], matchEndSec: number, media: Speech) {
  const segments = media.segments.filter(({ noSpeechProb }) => noSpeechProb < 0.6);
  const events = [...segments, ...speechWords(media).map(({ word, start }) => ({ text: word, start }))];
  return events.filter(({ start, text }) => {
    if (start + timeEpsilon < matchEndSec + 0.6) return false;
    const tokens = normalizeDialogue(text);
    return tokens.length > 0 && tokens.every((token) => !expected.includes(token));
  }).sort((a, b) => a.start - b.start)[0];
}

export function evaluateCaptureAudio(
  expectedDialogue: string | undefined,
  media: Pick<MediaAnalysis, 'durationSec' | 'segments' | 'words'>,
  preferredTrim?: TimelineTrim,
): CaptureEvaluation {
  if (!expectedDialogue) return { status: 'no_dialogue_expected', recommendedAction: 'visual_check_only' };

  const expected = normalizeDialogue(expectedDialogue);
  const match = findDialogueSpan(expected, media.words, media.durationSec, preferredTrim);
  const matchScore = round2(match?.score ?? 0);
  const teachingWords = [...new Set(expected.filter((token) => !functionWords.has(token)))];
  const missingTeachingWords = teachingWords.filter((token) => !match?.spoken.includes(token));
  const status = missingTeachingWords.length > 0
    ? missingTeachingWords.length === teachingWords.length ? 'alert' : 'warn'
    : matchScore >= 0.75 ? 'ok' : matchScore >= 0.4 ? 'warn' : 'alert';
  const result: CaptureEvaluation = status === 'ok'
    ? { matchScore, status: 'ok', recommendedAction: 'keep_original_audio' }
    : status === 'warn'
      ? { matchScore, status: 'warn', recommendedAction: 'review_audio_manually', note: '原声仅部分匹配预期台词，请人工复听。' }
      : {
        matchScore, status: 'alert', recommendedAction: 'replace_with_cosyvoice_or_retry',
        note: '原声与预期台词不符，或出现乱码、无法辨认的对白。建议用本机 CosyVoice 2 配音，或在 Flow 中重新生成。',
      };
  if (missingTeachingWords.length > 0) {
    result.missingTeachingWords = missingTeachingWords;
    const note = `Missing or substituted teaching words: ${missingTeachingWords.join(', ')}.`;
    result.note = result.note ? `${result.note} ${note}` : note;
  }
  if (!match) return result;

  const noise = findTrailingNoise(expected, match.end, media);
  const suggestedTrimStartSec = match.start < 0.8 ? 0 : Math.max(0, round2(match.start - 0.35));
  let suggestedTrimEndSec = Math.min(media.durationSec, round2(match.end + 0.45));
  if (noise) {
    const boundary = Math.max(match.end + 0.15, noise.start - 0.15);
    const lastCentisecondBeforeNoise = (Math.ceil(boundary * 100 - timeEpsilon) - 1) / 100;
    suggestedTrimEndSec = Math.min(suggestedTrimEndSec, lastCentisecondBeforeNoise);
  }
  return {
    ...result,
    matchStartSec: match.start,
    matchEndSec: match.end,
    ...(noise && { trailingNoiseStartSec: noise.start, trailingNoiseText: noise.text.trim() }),
    suggestedTrimStartSec,
    suggestedTrimEndSec,
    suggestedSubtitle: {
      startSec: round2(match.start - suggestedTrimStartSec),
      endSec: round2(match.end - suggestedTrimStartSec + 0.15),
    },
  };
}

function jsonText(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function createContactSheet(captureId: string, videoPath: string, generatedDir: string, ffmpegPath: string): string {
  // Capture IDs become filenames. Reject path separators and FFmpeg image sequence patterns.
  if (/[<>:"/\\|?*%\x00-\x1f]/.test(captureId)) throw new Error(`Invalid contact sheet filename for ${captureId}`);
  const sheetDir = path.join(generatedDir, 'contact-sheets');
  fs.mkdirSync(sheetDir, { recursive: true });
  const pending = path.join(sheetDir, `.sheet-${randomUUID()}.jpg`);
  try {
    const result = spawnSync(ffmpegPath, [
      '-hide_banner', '-loglevel', 'error', '-i', videoPath, '-vf', sheetFilter, '-frames:v', '1', '-q:v', '3', '-y', pending,
    ], { encoding: 'utf8' });
    if (result.error) throw result.error;
    if (result.status !== 0 || !isFile(pending)) {
      throw new Error(result.stderr.trim() || `FFmpeg failed to write a contact sheet (${result.signal ?? `exit code ${result.status}`}).`);
    }
    fs.renameSync(pending, path.join(sheetDir, `${captureId}.jpg`));
    return `contact-sheets/${captureId}.jpg`;
  } finally {
    fs.rmSync(pending, { force: true });
  }
}

function hasValidTrim(audit: CaptureAudit): audit is CaptureAudit & TrimWindow {
  const { suggestedTrimStartSec: start, suggestedTrimEndSec: end, durationSec } = audit;
  return start !== undefined && end !== undefined && durationSec !== null
    && Number.isFinite(start) && Number.isFinite(end) && start >= 0 && start < end && end <= durationSec;
}

function applyCaptureTimings(
  raw: EpisodeSpecInput, spec: EpisodeSpec, audit: CaptureAudit, index: number | undefined,
  unexpectedWords: CutAudit['unexpectedWords'],
): string[] {
  if (index === undefined || audit.status !== 'ok' || !hasValidTrim(audit)
    || audit.cutAudits.some(({ status }) => status !== 'ok')) return [];

  const shot = spec.timeline[index];
  const { suggestedTrimStartSec: startSec, suggestedTrimEndSec: endSec, suggestedSubtitle } = audit;
  const portrait = shot.portraitOverride;
  if ((portrait?.trimEndSec ?? endSec) <= (portrait?.trimStartSec ?? startSec)) return [];
  // The suggested padding can expand a clean cut into adjacent speech.
  if (retainedWords(unexpectedWords, { trimStartSec: startSec, trimEndSec: endSec }).length > 0) {
    audit.notes.push(`Warning: the suggested trim for ${shot.id} would include unexpected speech. Kept the current timing.`);
    return [];
  }

  const rawShot = raw.timeline[index];
  let changed = shot.trimStartSec !== startSec || shot.trimEndSec !== endSec;
  if (changed) {
    rawShot.trimStartSec = startSec;
    rawShot.trimEndSec = endSec;
  }
  const bilingual = shot.subtitles.flatMap(({ mode }, subtitleIndex) => mode === 'bilingual' ? [subtitleIndex] : []);
  if (bilingual.length === 1 && suggestedSubtitle) {
    const start = round2(suggestedSubtitle.startSec / shot.playbackRate);
    const end = round2(suggestedSubtitle.endSec / shot.playbackRate);
    const subtitle = rawShot.subtitles![bilingual[0]];
    if (end > start && (subtitle.startSec !== start || subtitle.endSec !== end)) {
      Object.assign(subtitle, { startSec: start, endSec: end });
      changed = true;
    }
  }
  return changed ? [shot.id] : [];
}

function updateSpecAtomically(specPath: string, original: string, updated: EpisodeSpecInput): void {
  const pending = `${specPath}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(pending, jsonText(updated), { encoding: 'utf8', flag: 'wx' });
    if (fs.readFileSync(specPath, 'utf8') !== original) throw new Error(`Episode spec changed during analysis: ${specPath}`);
    fs.renameSync(pending, specPath);
  } finally {
    fs.rmSync(pending, { force: true });
  }
}

const statusLabel = {
  ok: '🟢 OK', warn: '🟡 WARN', alert: '🔴 ALERT', no_dialogue_expected: 'Visual only',
} satisfies Record<CaptureEvaluation['status'], string>;

function markdownText(text: string): string {
  return text.replace(/\s+/g, ' ').replace(/[\\|`*_\[\]<>]/g, '\\$&').trim();
}

export function buildMediaAuditMarkdown(audit: MediaAudit): string {
  const seconds = (value: number) => `${value.toFixed(2)}s`;
  const range = (start?: number, end?: number) => start === undefined || end === undefined ? '—' : `${seconds(start)}–${seconds(end)}`;
  const lines = [
    `# Media audit · ${audit.episodeId}`, '',
    `Whisper ${markdownText(audit.model)}${audit.device ? ` · ${markdownText(audit.device)}` : ''}`, '',
    '| Capture | Timeline clips | Duration | Audio | Match | Suggested trim | Contact sheet |',
    '| --- | --- | ---: | --- | ---: | --- | --- |',
  ];
  const notes = [];
  for (const capture of audit.captures) {
    const clips = capture.timelineClipIds.map(markdownText).join(', ') || '—';
    const duration = capture.durationSec === null ? '—' : seconds(capture.durationSec);
    const score = capture.matchScore?.toFixed(2) ?? '—';
    const trim = range(capture.suggestedTrimStartSec, capture.suggestedTrimEndSec);
    const sheet = capture.contactSheetPath ? `[View sheet](<${capture.contactSheetPath}>)` : '—';
    lines.push(`| ${markdownText(capture.captureId)} | ${clips} | ${duration} | ${statusLabel[capture.status]} | ${score} | ${trim} | ${sheet} |`);
    const details = [];
    if (capture.expectedDialogue) details.push(`Expected “${markdownText(capture.expectedDialogue)}”`);
    if (capture.transcript) details.push(`Heard “${markdownText(capture.transcript)}”`);
    if (capture.trailingNoiseStartSec !== undefined) {
      details.push(`Trailing speech at ${seconds(capture.trailingNoiseStartSec)} “${markdownText(capture.trailingNoiseText ?? '')}”`);
    }
    if (capture.suggestedSubtitle) details.push(`Subtitle ${range(capture.suggestedSubtitle.startSec, capture.suggestedSubtitle.endSec)} within trim`);
    if (capture.note) details.push(markdownText(capture.note));
    details.push(...capture.notes.map(markdownText));
    notes.push(`- **${markdownText(capture.captureId)}** ${details.join(' · ') || 'Check the visuals.'}`);
    if (capture.cutAudits.length >= 2 && capture.segments.length > 0) {
      const heard = capture.segments.map(({ start, end, text }) => `[${range(start, end)}] "${markdownText(text)}"`);
      notes.push(`  - Whisper segments: ${heard.join(' · ')}`);
    }
  }
  lines.push('', '## Capture notes', '', ...notes);
  if (audit.appliedShotIds.length > 0) lines.push('', `Updated timing for ${audit.appliedShotIds.map(markdownText).join(', ')}.`);
  return `${lines.join('\n')}\n`;
}

export function analyzeEpisodeMedia(specPath: string, options: AnalyzeOptions = {}): MediaAudit {
  const absoluteSpecPath = path.resolve(specPath);
  const episodeDir = path.dirname(absoluteSpecPath);
  const generatedDir = path.join(episodeDir, 'generated');
  const original = fs.readFileSync(absoluteSpecPath, 'utf8');
  const raw = JSON.parse(original.replace(/^\uFEFF/, '')) as EpisodeSpecInput;
  const spec = EpisodeSpecSchema.parse(raw);
  const model = options.model ?? 'small.en';
  const ffmpegPath = options.ffmpegPath ?? (process.env.FFMPEG_PATH || 'E:\\data\\AI_M\\Shotloom\\ffmpeg.exe');
  const captures = spec.captures.map(({ id, video }) => {
    const videoPath = path.resolve(episodeDir, video.outputFile);
    return { captureId: id, video, videoPath, videoExists: isFile(videoPath) };
  });
  fs.mkdirSync(generatedDir, { recursive: true });
  const items = captures.filter(({ videoExists }) => videoExists)
    .map(({ captureId, videoPath, video }) => ({ captureId, videoPath, language: video.spokenLanguage === 'en' ? 'en' : undefined }));
  const whisper = analyzeWithWhisper(generatedDir, model, items, options.mockWhisper);
  const analyses = new Map(whisper.items.map(({ captureId, ...media }) => [captureId, media]));
  const shotIndices = new Map<string, number[]>();
  for (const [index, shot] of spec.timeline.entries()) {
    const linked = shotIndices.get(shot.captureId);
    if (linked) linked.push(index);
    else shotIndices.set(shot.captureId, [index]);
  }

  const audit: MediaAudit = { episodeId: spec.episodeId, model: whisper.model, device: whisper.device, appliedShotIds: [], captures: [] };
  for (const { captureId, video, videoPath, videoExists } of captures) {
    const media = analyses.get(captureId);
    const linked = shotIndices.get(captureId) ?? [];
    const originalAudioCuts = linked.filter((index) => {
      const { originalVolume, tts } = spec.timeline[index];
      return originalVolume > 0 && !tts;
    });
    const originalAudioCut = originalAudioCuts.length === 1 ? originalAudioCuts[0] : undefined;
    const preferredTrim = originalAudioCut === undefined ? undefined : spec.timeline[originalAudioCut];
    const evaluation = evaluateCaptureAudio(video.expectedDialogue, media ?? { durationSec: 0, words: [], segments: [] }, preferredTrim);
    const notes = [];
    if (!videoExists) notes.push(`Raw video missing: ${video.outputFile}`);
    if (!media && videoExists) notes.push('Whisper output is missing for this capture.');
    if (media?.hasAudio === false) notes.push('No audio stream found.');
    const unexpectedWords = media ? unexpectedSpeech(normalizeDialogue(video.expectedDialogue ?? ''), media) : [];
    const cutAudits = originalAudioCuts.map((index): CutAudit => {
      const { id: shotId, trimStartSec, trimEndSec, playbackRate } = spec.timeline[index];
      const retained = retainedWords(unexpectedWords, { trimStartSec, trimEndSec });
      if (retained.length > 0) {
        const heard = retained.map(({ word, start, end }) => `"${word.trim()}" (${start.toFixed(2)}–${end.toFixed(2)}s)`);
        notes.push(`Warning: unexpected speech inside retained cut ${shotId}: ${heard.join(', ')}.`);
      }
      return {
        shotId, trimStartSec, trimEndSec, playbackRate, unexpectedWords: retained,
        status: !media ? 'unavailable' : retained.length > 0 ? 'warn' : 'ok',
      };
    });

    let contactSheetPath = null;
    if (!options.skipSheets && videoExists) {
      try {
        contactSheetPath = createContactSheet(captureId, videoPath, generatedDir, ffmpegPath);
      } catch (error) {
        notes.push(`Contact sheet failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const captureAudit: CaptureAudit = {
      captureId, videoPath, videoExists, expectedDialogue: video.expectedDialogue,
      durationSec: media?.durationSec ?? null, width: media?.width ?? null, height: media?.height ?? null,
      fps: media?.fps ?? null, hasAudio: media?.hasAudio ?? null, transcript: media?.transcript ?? '',
      segments: media?.segments ?? [], words: media?.words ?? [],
      ...evaluation, contactSheetPath, timelineClipIds: linked.map((index) => spec.timeline[index].id), cutAudits, notes,
    };
    audit.captures.push(captureAudit);
    if (options.apply && !preferredTrim?.portraitOverride?.tts) {
      audit.appliedShotIds.push(...applyCaptureTimings(raw, spec, captureAudit, originalAudioCut, unexpectedWords));
    }
  }

  if (audit.appliedShotIds.length > 0) updateSpecAtomically(absoluteSpecPath, original, raw);
  fs.writeFileSync(path.join(generatedDir, 'media-audit.json'), jsonText(audit), 'utf8');
  fs.writeFileSync(path.join(generatedDir, 'media-audit.md'), buildMediaAuditMarkdown(audit), 'utf8');
  return audit;
}

function main(): void {
  const usage = 'Usage: npm run episode:analyze -- --spec <episode-spec.json> [--model <name>] [--apply] [--mock-whisper <json>] [--skip-sheets] [--ffmpeg <path>]';
  const { values } = parseArgs({ options: {
    spec: { type: 'string' }, model: { type: 'string' }, apply: { type: 'boolean' },
    'mock-whisper': { type: 'string' }, 'skip-sheets': { type: 'boolean' }, ffmpeg: { type: 'string' }, help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log(usage);
    return;
  }
  if (!values.spec) throw new Error(usage);
  const audit = analyzeEpisodeMedia(values.spec, {
    model: values.model, apply: values.apply, mockWhisper: values['mock-whisper'],
    skipSheets: values['skip-sheets'], ffmpegPath: values.ffmpeg,
  });
  console.log(`Audited ${audit.captures.length} capture(s). Reports written to ${path.join(path.dirname(path.resolve(values.spec)), 'generated')}`);
  if (values.apply) console.log(`Updated ${audit.appliedShotIds.length} shot(s).`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

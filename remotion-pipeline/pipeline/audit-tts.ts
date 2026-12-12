import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { EpisodeSpecSchema } from '../src/episode-spec';
import { normalizeDialogue } from './analyze-media';
import { isFile, withPublishLock, writeJsonAtomically, writeTextAtomically } from './file-io';
import { analyzeWithWhisper, type MediaAnalysis } from './whisper';

const defaultMinProb = 0.65;

interface AuditOptions {
  mockWhisper?: string;
  model?: string;
  minProb?: number;
}

export function extractEnglishTokens(clauses: readonly { speak: string }[]): string[] {
  return [...new Set(clauses.flatMap(({ speak }) => normalizeDialogue(speak.replace(/\p{Script=Han}/gu, ' '))
    .filter((token) => /^[a-z]+(?:'[a-z]+)*$/.test(token))))];
}

export function evaluateTtsAudio(
  expectedWords: readonly string[],
  words: readonly Pick<MediaAnalysis['words'][number], 'word' | 'probability'>[],
  minProb = defaultMinProb,
) {
  const bestProbability = new Map<string, number>();
  for (const { word, probability } of words) {
    for (const token of normalizeDialogue(word)) {
      bestProbability.set(token, Math.max(probability, bestProbability.get(token) ?? 0));
    }
  }
  const missingWords: string[] = [];
  const lowConfidenceWords: { word: string; probability: number }[] = [];
  const expected = new Set(expectedWords.flatMap(normalizeDialogue));
  for (const word of expected) {
    const probability = bestProbability.get(word);
    if (probability === undefined) missingWords.push(word);
    else if (probability < minProb) lowConfidenceWords.push({ word, probability });
  }
  const status = missingWords.length > 0 ? 'alert' : lowConfidenceWords.length > 0 ? 'warn' : 'ok';
  return { status, missingWords, lowConfidenceWords } as const;
}

type TtsAudit = {
  episodeId: string;
  model: string;
  device: string | null;
  minProb: number;
  shots: (ReturnType<typeof evaluateTtsAudio> & {
    shotId: string;
    outputFile: string;
    expectedWords: string[];
    transcript: string;
  })[];
};

function buildMarkdown(audit: TtsAudit): string {
  const escape = (value: string) => value.replace(/\s+/g, ' ').replace(/[\\|`*_\[\]<>]/g, '\\$&').trim();
  const lines = [
    `# TTS pronunciation audit · ${audit.episodeId}`, '',
    `Whisper ${escape(audit.model)} · Minimum word probability ${audit.minProb}`, '',
  ];
  if (audit.shots.length === 0) lines.push('No existing TTS WAVs with English words to audit.');
  else {
    lines.push('| Shot | Status | Expected | Heard | Missing | Low confidence |', '| --- | --- | --- | --- | --- | --- |');
    for (const shot of audit.shots) {
      const low = shot.lowConfidenceWords.map(({ word, probability }) => `${word} (${probability})`).join(', ');
      lines.push(`| ${escape(shot.shotId)} | ${shot.status.toUpperCase()} | ${escape(shot.expectedWords.join(', '))} | ${escape(shot.transcript) || '—'} | ${escape(shot.missingWords.join(', ')) || '—'} | ${escape(low) || '—'} |`);
    }
  }
  return `${lines.join('\n')}\n`;
}

export function auditEpisodeTts(specPath: string, options: AuditOptions = {}): TtsAudit {
  const minProb = options.minProb ?? defaultMinProb;
  if (!Number.isFinite(minProb) || minProb < 0 || minProb > 1) throw new Error('--min-prob must be a number between 0 and 1.');
  const absoluteSpecPath = path.resolve(specPath);
  const episodeDir = path.dirname(absoluteSpecPath);
  const generatedDir = path.join(episodeDir, 'generated');
  const spec = EpisodeSpecSchema.parse(JSON.parse(fs.readFileSync(absoluteSpecPath, 'utf8').replace(/^\uFEFF/, '')));
  const candidates = spec.timeline.flatMap(({ id: shotId, tts }) => {
    if (!tts || path.extname(tts.outputFile).toLowerCase() !== '.wav') return [];
    const wavPath = path.resolve(episodeDir, tts.outputFile);
    if (!isFile(wavPath)) return [];
    const expectedWords = extractEnglishTokens(tts.clauses);
    return expectedWords.length > 0 ? [{ shotId, outputFile: tts.outputFile, wavPath, expectedWords }] : [];
  });

  fs.mkdirSync(generatedDir, { recursive: true });
  // The shared Whisper manifest uses captureId as a row key, including for WAVs keyed by shot ID.
  const items = candidates.map(({ shotId, wavPath }) => ({ captureId: shotId, videoPath: wavPath, language: 'en' }));
  const whisper = analyzeWithWhisper(generatedDir, options.model ?? 'small.en', items, options.mockWhisper);
  const analyzed = new Map(whisper.items.map((item) => [item.captureId, item]));
  const shots = candidates.map(({ shotId, outputFile, expectedWords }) => {
    const media = analyzed.get(shotId);
    if (!media) throw new Error(`Whisper output is missing for TTS shot ${shotId}.`);
    return { shotId, outputFile, expectedWords, transcript: media.transcript, ...evaluateTtsAudio(expectedWords, media.words, minProb) };
  });
  const audit: TtsAudit = { episodeId: spec.episodeId, model: whisper.model, device: whisper.device, minProb, shots };
  const jsonPath = path.join(generatedDir, 'tts-audit.json');
  const markdown = buildMarkdown(audit);
  withPublishLock(jsonPath, () => {
    writeJsonAtomically(jsonPath, audit);
    writeTextAtomically(path.join(generatedDir, 'tts-audit.md'), markdown);
  });
  return audit;
}

function main(): void {
  const usage = 'Usage: npm run tts:audit -- --spec <episode-spec.json> [--mock-whisper <json>] [--model small.en] [--min-prob 0.65]';
  const { values } = parseArgs({ options: {
    spec: { type: 'string' }, 'mock-whisper': { type: 'string' }, model: { type: 'string' },
    'min-prob': { type: 'string' }, help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log(usage);
    return;
  }
  if (!values.spec) throw new Error(usage);
  const audit = auditEpisodeTts(values.spec, {
    mockWhisper: values['mock-whisper'], model: values.model,
    minProb: values['min-prob'] === undefined ? undefined : Number(values['min-prob'].trim() || NaN),
  });
  const totals = { ok: 0, warn: 0, alert: 0 };
  for (const { status } of audit.shots) totals[status]++;
  console.log(`Audited ${audit.shots.length} TTS shot(s) (${totals.ok} OK, ${totals.warn} WARN, ${totals.alert} ALERT).`
    + ` Reports written to ${path.join(path.dirname(path.resolve(values.spec)), 'generated')}.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

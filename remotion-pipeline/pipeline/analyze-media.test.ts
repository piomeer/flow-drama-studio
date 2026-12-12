import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { z } from 'zod';
import { EpisodeSpecSchema } from '../src/episode-spec';
import { analyzeEpisodeMedia, evaluateCaptureAudio, normalizeDialogue } from './analyze-media';

const projectDir = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
type EpisodeSpecInput = z.input<typeof EpisodeSpecSchema>;

function createFixtureSpec(): EpisodeSpecInput {
  return {
    schemaVersion: '1.0',
    episodeId: 'test-ep01p2',
    episodeTitle: 'Test Episode Part 2',
    cover: { captureId: 'S01', headline: 'Cover', badge: 'Sample' },
    render: {
      landscape: { width: 1920, height: 1080 },
      portrait: { width: 1080, height: 1920 },
    },
    captures: [
      {
        id: 'S01',
        refAssets: ['char.xiaoyu'],
        keyframe: { model: 'nano_banana_3', prompt: 'Xiaoyu asks a question.', status: 'approved', outputFile: 'keyframes/S01.jpg' },
        video: { model: 'veo_3.1_lite', durationSec: 8, spokenLanguage: 'en', expectedDialogue: "What's this?", prompt: 'Xiaoyu asks.', status: 'approved', outputFile: 'raw_videos/S01.mp4' },
      },
      {
        id: 'S02',
        refAssets: ['char.leo'],
        keyframe: { model: 'nano_banana_3', prompt: 'Leo holds a book.', status: 'approved', outputFile: 'keyframes/S02.jpg' },
        video: { model: 'veo_3.1_lite', durationSec: 8, spokenLanguage: 'en', expectedDialogue: "It's a book!", prompt: 'Leo answers.', status: 'approved', outputFile: 'raw_videos/S02.mp4' },
      },
      {
        id: 'S03',
        refAssets: ['char.xiaoyu'],
        keyframe: { model: 'nano_banana_3', prompt: 'Xiaoyu asks again.', status: 'approved', outputFile: 'keyframes/S03.jpg' },
        video: { model: 'veo_3.1_lite', durationSec: 8, spokenLanguage: 'en', expectedDialogue: "What's this?", prompt: 'Xiaoyu asks.', status: 'approved', outputFile: 'raw_videos/S03.mp4' },
      },
      {
        id: 'S04',
        refAssets: ['char.leo'],
        keyframe: { model: 'nano_banana_3', prompt: 'Leo holds a pen.', status: 'approved', outputFile: 'keyframes/S04.jpg' },
        video: { model: 'veo_3.1_lite', durationSec: 8, spokenLanguage: 'en', expectedDialogue: "It's a pen!", prompt: 'Leo answers.', status: 'approved', outputFile: 'raw_videos/S04.mp4' },
      },
    ],
    timeline: [
      { id: 'shot-1', label: 'Shot 1', captureId: 'S01', trimStartSec: 0, trimEndSec: 2, playbackRate: 1, originalVolume: 1, subtitles: [{ english: "What's this?", chinese: '这是什么？', startSec: 0.1, endSec: 1.5 }] },
      { id: 'shot-2a', label: 'Shot 2a', captureId: 'S02', trimStartSec: 0, trimEndSec: 2, originalVolume: 0, tts: { voice: 'brother', mode: 'instruct2', instruct: 'cheerful', outputFile: 'audio/shot-2a.wav', clauses: [{ speak: '答对了！' }] } },
      { id: 'shot-2b', label: 'Shot 2b', captureId: 'S02', trimStartSec: 5.5, trimEndSec: 8, originalVolume: 1, subtitles: [{ english: "It's a book!", chinese: '是一本书！', startSec: 0.2, endSec: 2.0 }] },
      { id: 'shot-3', label: 'Shot 3', captureId: 'S03', trimStartSec: 0, trimEndSec: 4, originalVolume: 1, subtitles: [{ english: "What's this?", chinese: '这是什么？', startSec: 0.1, endSec: 2.0 }] },
      { id: 'shot-4b', label: 'Shot 4b', captureId: 'S04', trimStartSec: 0, trimEndSec: 3, originalVolume: 1, subtitles: [{ english: "It's a pen!", chinese: '是一支钢笔！', startSec: 0.1, endSec: 1.8 }] },
    ],
  };
}

const word = (word: string, start: number, end: number, probability = 0.99) => ({ word, start, end, probability });
const segment = (text: string, start: number, end: number, noSpeechProb = 0.05) => ({ text, start, end, noSpeechProb, avgLogprob: -0.2 });
const media = (captureId: string, words: ReturnType<typeof word>[], segments: ReturnType<typeof segment>[]) => ({
  captureId, durationSec: 8, width: 1280, height: 720, fps: 24, hasAudio: true,
  transcript: segments.map(({ text }) => text).join(' '), words, segments,
});

const question = "What's this?";
const book = "It's a book!";
const pen = "It's a pen!";
const s01 = media('S01', [word(' WHAT’S', 1.15, 1.65), word(' this?', 1.7, 2.2)], [segment(question, 1.15, 2.2)]);
const s02 = media('S02', [
  word("It's", 0.4, 0.7, 0.55), word('a', 0.72, 0.8, 0.6), word('book', 0.83, 1.2, 0.58),
  word('Its', 6.1, 6.5), word('a', 6.55, 6.7), word('book!', 6.75, 7.5),
], [segment(book, 0.4, 1.2), segment(book, 6.1, 7.5)]);
const s03 = media('S03', [
  word('Whats', 0.3, 0.8), word('this?', 0.85, 1.7), word('hush', 3.2, 3.6),
  word('Zaba', 4.8, 5.3), word('lorum', 5.4, 6.2),
], [segment(question, 0.3, 1.7), segment('hush', 3.2, 3.6, 0.6), segment('Zaba lorum', 4.8, 6.2)]);
const s04 = media('S04', [word('Mira', 4.8, 5.25), word('tavalo!', 5.3, 6.15)], [segment('Mira tavalo!', 4.8, 6.15)]);

test('S01 exact English dialogue keeps its lead-in and tail with trim-relative subtitles', () => {
  assert.deepEqual(normalizeDialogue("'WHAT’S' this?! DON’T—move."), ['whats', 'this', "don't", 'move']);
  const result = evaluateCaptureAudio(question, s01);
  assert.equal(result.status, 'ok');
  assert.equal(result.recommendedAction, 'keep_original_audio');
  assert.equal(result.matchScore, 1);
  assert.deepEqual([result.matchStartSec, result.matchEndSec], [1.15, 2.2]);
  assert.deepEqual([result.suggestedTrimStartSec, result.suggestedTrimEndSec], [0.8, 2.65]);
  assert.deepEqual(result.suggestedSubtitle, { startSec: 0.35, endSec: 1.55 });
});

test('S02 chooses the clearer second delivery for the second cut', () => {
  const result = evaluateCaptureAudio(book, s02);
  assert.equal(result.status, 'ok');
  assert.equal(result.matchScore, 1);
  assert.deepEqual([result.matchStartSec, result.matchEndSec], [6.1, 7.5]);
  assert.deepEqual([result.suggestedTrimStartSec, result.suggestedTrimEndSec], [5.75, 7.95]);
  assert.deepEqual(result.suggestedSubtitle, { startSec: 0.35, endSec: 1.9 });
  const loudEarlyDelivery = { ...s02, words: s02.words.map((word, index) => ({ ...word, probability: index < 3 ? 1 : 0.9 })) };
  const secondCut = evaluateCaptureAudio(book, loudEarlyDelivery, { trimStartSec: 5.3, trimEndSec: 7.9 });
  assert.equal(secondCut.matchStartSec, 6.1);
});

test('British textbook spellings receive a perfect match against US Whisper spelling', () => {
  const us = ['color', 'colors', 'colorful', 'favorite', 'favorites', 'gray', 'mom', 'center', 'meter', 'theater', 'practice', 'recognize', 'neighbor'];
  const uk = 'Colour colours colourful favourite favourites grey mum centre metre theatre practise recognise neighbour';
  assert.deepEqual(normalizeDialogue(uk), us);
  const words = us.map((token, index) => word(token, index * 0.3, index * 0.3 + 0.25));
  const result = evaluateCaptureAudio(uk, media('spelling', words, []));
  assert.equal(result.status, 'ok');
  assert.equal(result.matchScore?.toFixed(2), '1.00');
});

test('S03 flags trailing gibberish, keeps an early lead-in and cuts strictly before noise', () => {
  const result = evaluateCaptureAudio(question, s03);
  assert.equal(result.status, 'ok');
  assert.equal(result.trailingNoiseStartSec, 4.8);
  assert.equal(result.trailingNoiseText, 'Zaba lorum');
  assert.deepEqual([result.suggestedTrimStartSec, result.suggestedTrimEndSec], [0, 2.15]);
  assert.deepEqual(result.suggestedSubtitle, { startSec: 0.3, endSec: 1.85 });

  const closeNoise = evaluateCaptureAudio(question, {
    ...s03, words: [...s03.words.slice(0, 2), word('Zaba', 2.3, 2.5)], segments: s03.segments.slice(0, 1),
  });
  assert.equal(closeNoise.trailingNoiseStartSec, 2.3);
  assert.equal(closeNoise.trailingNoiseText, 'Zaba');
  assert.equal(closeNoise.suggestedTrimEndSec, 2.14);
});

test('S04 unrelated dialogue alerts and suggests local CosyVoice 2 or a Flow retry', () => {
  const result = evaluateCaptureAudio(pen, s04);
  assert.ok(result.matchScore !== undefined && result.matchScore < 0.4);
  assert.equal(result.status, 'alert');
  assert.equal(result.recommendedAction, 'replace_with_cosyvoice_or_retry');
  assert.match(result.note ?? '', /原声.*CosyVoice 2.*Flow/);
  assert.equal(result.suggestedTrimStartSec, undefined);
});

test('A wrong lesson word or reversed dialogue warrants review, and absent reference text is visual-only', () => {
  const wrongNoun = evaluateCaptureAudio(pen, s02);
  assert.equal(wrongNoun.status, 'alert');
  assert.equal(wrongNoun.recommendedAction, 'replace_with_cosyvoice_or_retry');
  assert.deepEqual(wrongNoun.missingTeachingWords, ['pen']);
  const reversed = evaluateCaptureAudio(question, { ...s01, words: [word('this', 0.2, 0.4), word("what's", 0.4, 0.7)] });
  assert.equal(reversed.status, 'warn');
  assert.deepEqual(evaluateCaptureAudio(undefined, s01), { status: 'no_dialogue_expected', recommendedAction: 'visual_check_only' });
});

test('A high dialogue score cannot hide a substituted teaching word', () => {
  const spoken = 'Can you see it is red today?';
  const heard = media('color', spoken.split(' ').map((token, index) => word(token, index, index + 0.5)), []);
  const result = evaluateCaptureAudio('Can you see it is green today?', heard);
  assert.ok(result.matchScore! >= 0.75);
  assert.equal(result.status, 'warn');
  assert.equal(result.recommendedAction, 'review_audio_manually');
  assert.deepEqual(result.missingTeachingWords, ['green']);
  assert.match(result.note ?? '', /substituted teaching words: green/);
});

test('Mocked audit reports by default and apply only updates eligible shots on a temporary copy', (t) => {
  const tempDir = fs.mkdtempSync(path.join(projectDir, '.media-audit-test-'));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(tempDir)), projectDir);
    fs.rmSync(tempDir, { recursive: true });
  });
  const specPath = path.join(tempDir, 'episode-spec.json');
  const mockPath = path.join(tempDir, 'whisper.json');
  const generatedDir = path.join(tempDir, 'generated');
  const original = createFixtureSpec();
  original.timeline.find(({ id }) => id === 'shot-1')!.playbackRate = 1.25;
  const alertShot = { ...original.timeline.find(({ id }) => id === 'shot-4b')!, id: 'shot-4-original', tts: undefined };
  const multipleCuts = { ...original.timeline.find(({ id }) => id === 'shot-3')!, id: 'shot-3-alternate' };
  const portraitTts = {
    ...original.timeline.find(({ id }) => id === 'shot-2a')!,
    id: 'shot-2-portrait-tts', tts: undefined,
    portraitOverride: { tts: original.timeline.find(({ id }) => id === 'shot-2a')!.tts },
  };
  original.timeline.push(alertShot, multipleCuts, portraitTts);
  const before = `\uFEFF${JSON.stringify(original)}\n`;
  fs.writeFileSync(specPath, before, 'utf8');
  fs.writeFileSync(mockPath, JSON.stringify({ model: 'small.en', device: 'mock', items: [s01, s02, s03, s04] }));

  const options = { mockWhisper: mockPath, skipSheets: true };
  const reportOnly = analyzeEpisodeMedia(specPath, options);
  assert.deepEqual(reportOnly.appliedShotIds, []);
  assert.equal(fs.readFileSync(specPath, 'utf8'), before);

  const audit = analyzeEpisodeMedia(specPath, { ...options, apply: true });
  assert.deepEqual(audit.appliedShotIds, ['shot-1', 'shot-2b']);
  assert.deepEqual(audit.captures[1].timelineClipIds, ['shot-2a', 'shot-2b', 'shot-2-portrait-tts']);
  const expected = JSON.parse(JSON.stringify(original)) as EpisodeSpecInput;
  for (const [id, trimStartSec, trimEndSec, startSec, endSec] of [
    ['shot-1', 0.8, 2.65, 0.28, 1.24], ['shot-2b', 5.75, 7.95, 0.35, 1.9],
  ] as const) {
    const shot = expected.timeline.find((shot) => shot.id === id)!;
    Object.assign(shot, { trimStartSec, trimEndSec });
    Object.assign(shot.subtitles![0], { startSec, endSec });
  }
  const appliedText = fs.readFileSync(specPath, 'utf8');
  const applied = JSON.parse(appliedText);
  assert.deepEqual(applied, expected);
  assert.equal(EpisodeSpecSchema.safeParse(applied).success, true);
  assert.deepEqual(fs.readdirSync(tempDir).sort(), ['episode-spec.json', 'generated', 'whisper.json']);
  assert.deepEqual(fs.readdirSync(generatedDir).sort(), ['media-audit.json', 'media-audit.md']);
  const jsonReport = JSON.parse(fs.readFileSync(path.join(generatedDir, 'media-audit.json'), 'utf8'));
  assert.deepEqual(jsonReport.appliedShotIds, audit.appliedShotIds);
  assert.equal(jsonReport.captures[2].trailingNoiseStartSec, 4.8);
  assert.deepEqual(jsonReport.captures[1].words, s02.words);
  assert.deepEqual(jsonReport.captures[1].cutAudits.map(({ shotId }: { shotId: string }) => shotId), ['shot-2b']);
  const markdown = fs.readFileSync(path.join(generatedDir, 'media-audit.md'), 'utf8');
  assert.match(markdown, /🔴 ALERT.*0\.00/);
  assert.match(markdown, /Trailing speech at 4\.80s/);
  assert.match(markdown, /Whisper segments: \[0\.30s–1\.70s\] "What's this\?" · \[3\.20s–3\.60s\] "hush" · \[4\.80s–6\.20s\] "Zaba lorum"/);
  assert.match(markdown, /Updated timing for shot-1, shot-2b/);
  assert.deepEqual(analyzeEpisodeMedia(specPath, { ...options, apply: true }).appliedShotIds, []);
  assert.equal(fs.readFileSync(specPath, 'utf8'), appliedText);
});

test('Unexpected speech anywhere in a retained cut is reported and blocks apply', (t) => {
  const tempDir = fs.mkdtempSync(path.join(projectDir, '.media-audit-test-'));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(tempDir)), projectDir);
    fs.rmSync(tempDir, { recursive: true });
  });
  const specPath = path.join(tempDir, 'episode-spec.json');
  const mockPath = path.join(tempDir, 'whisper.json');
  const spec = createFixtureSpec();
  const [capture] = spec.captures;
  const [shot] = spec.timeline;
  spec.captures = [capture];
  spec.timeline = [shot];
  capture.video.expectedDialogue = 'Come back!';
  Object.assign(shot, { trimStartSec: 0, trimEndSec: 3.4 });
  const heard = media(capture.id, [
    word('Come', 0, 0.3), word('back!', 0.31, 0.8), word('Whoa!', 1.12, 2),
    word('a', 1.9, 2), word('hush', 2.1, 2.3), word('Wait!', 3.35, 3.5),
  ], [segment('Come back!', 0, 0.8), segment('Whoa!', 1.12, 2), segment('hush', 2.1, 2.3, 0.6)]);
  fs.writeFileSync(mockPath, JSON.stringify({ model: 'small.en', device: null, items: [heard] }));
  const options = { mockWhisper: mockPath, skipSheets: true, apply: true };
  const before = JSON.stringify(spec);
  fs.writeFileSync(specPath, before);
  const audit = analyzeEpisodeMedia(specPath, options);
  assert.deepEqual(audit.captures[0].cutAudits, [{
    shotId: shot.id, trimStartSec: 0, trimEndSec: 3.4, playbackRate: shot.playbackRate,
    unexpectedWords: [{ word: 'Whoa!', start: 1.12, end: 2 }, { word: 'Wait!', start: 3.35, end: 3.5 }], status: 'warn',
  }]);
  assert.match(audit.captures[0].notes.join('\n'), /Warning: unexpected speech.*Whoa!.*1\.12–2\.00s/);
  assert.match(fs.readFileSync(path.join(tempDir, 'generated', 'media-audit.md'), 'utf8'), /unexpected speech.*Whoa!/);
  assert.deepEqual(audit.appliedShotIds, []);
  assert.equal(fs.readFileSync(specPath, 'utf8'), before);

  shot.trimEndSec = 1.12;
  fs.writeFileSync(specPath, JSON.stringify(spec));
  const cleanCut = analyzeEpisodeMedia(specPath, options);
  assert.equal(cleanCut.captures[0].cutAudits[0].status, 'ok');
  assert.deepEqual(cleanCut.appliedShotIds, []); // The proposed trim would reintroduce "Whoa!".
  assert.match(cleanCut.captures[0].notes.join('\n'), /suggested trim.*would include unexpected speech/);

  fs.writeFileSync(mockPath, JSON.stringify({ model: 'small.en', device: null, items: [{
    ...heard, words: heard.words.map((entry) => entry.word === 'Whoa!' ? { ...entry, start: 1.4 } : entry),
    segments: heard.segments.map((entry) => entry.text === 'Whoa!' ? { ...entry, start: 1.4 } : entry),
  }] }));
  const safeTrim = analyzeEpisodeMedia(specPath, options);
  assert.deepEqual(safeTrim.appliedShotIds, [shot.id]);
});

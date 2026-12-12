import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { z } from 'zod';
import { AssetRegistrySchema, EpisodeSpecSchema } from '../src/episode-spec';
import { auditEpisodeTts, evaluateTtsAudio, extractEnglishTokens } from './audit-tts';
import { validateEpisodeSpec } from './validate-episode';

const projectDir = path.resolve(fileURLToPath(new URL('../', import.meta.url)));

function tempFolder(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(projectDir, '.tts-audit-test-'));
  assert.equal(path.dirname(path.resolve(dir)), projectDir);
  t.after(() => fs.rmSync(dir, { recursive: true }));
  return dir;
}

function shot(id: string, ...speak: string[]) {
  return {
    id, label: id, captureId: 'capture', trimEndSec: 2,
    tts: { voice: 'leo', outputFile: `${id}.wav`, clauses: speak.map((speak) => ({ speak })) },
  };
}

function spec(timeline: z.input<typeof EpisodeSpecSchema>['timeline']): z.input<typeof EpisodeSpecSchema> {
  return {
    schemaVersion: '1.0', episodeId: 'test-tts', episodeTitle: 'TTS audit fixture',
    render: { landscape: { width: 1920, height: 1080 }, portrait: { width: 1080, height: 1920 } },
    cover: { captureId: 'capture', headline: 'TTS audit' },
    captures: [{
      id: 'capture', refAssets: ['char.leo'],
      keyframe: { model: 'nano_banana_pro', status: 'pending', prompt: 'A playground', outputFile: 'capture.jpg' },
      video: { model: 'veo_3.1_lite', status: 'pending', prompt: 'A playground', outputFile: 'capture.mp4' },
    }],
    timeline,
  };
}

function writeWav(file: string) {
  const sampleRate = 8_000;
  const wav = Buffer.alloc(44 + sampleRate * 2);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  fs.writeFileSync(file, wav);
}

test('Mixed-language linter warns on isolated short English and accepts phrases and names', (t) => {
  const dir = tempFolder(t);
  const voicesPath = path.join(dir, 'voices.json');
  fs.writeFileSync(voicesPath, JSON.stringify([{ id: 'leo' }]));
  fs.writeFileSync(path.join(dir, 'leo.jpg'), '');
  const assetsRegistry = AssetRegistrySchema.parse({
    schemaVersion: '1.0', policy: 'Test fixtures',
    globalStyle: { imageStylePrefix: 'Illustration', imageStyleSuffix: 'Paper', videoStyleGuard: '2D', forbiddenPromptTerms: ['photorealistic'] },
    assets: { 'char.leo': { kind: 'character', locked: true, voiceId: 'leo', referenceImages: ['leo.jpg'], promptAnchor: 'Leo' } },
  });
  const shotConfig = shot('mixed',
    'pen，就是钢笔！', '钢笔就是 a pen！', "你就回，It's a pen！", 'Leo，你知道吗？', '这个词，PEN！',
    '它 is red。', '看看 the book。', 'Pen就是钢笔。', 'pen!',
  );
  const result = validateEpisodeSpec(EpisodeSpecSchema.parse(spec([shotConfig])), {
    assetsRegistry, assetsDir: dir, episodeDir: dir, voicesPath,
  });
  assert.deepEqual(result.errors, []);
  const risks = result.warnings.filter(({ code }) => code === 'MIXED_TTS_BARE_ENGLISH');
  assert.deepEqual(risks.map(({ path }) => path), [0, 4, 7].map((index) => `timeline[0].tts.clauses[${index}].speak`));
  assert.match(risks[0].message, /article.*a pen/);
});

test('TTS keyword evaluation normalizes spelling and uses the best probability per keyword', () => {
  const tokens = extractEnglishTokens([{ speak: '颜色是grey。' }, { speak: "It's a pen! A pen." }]);
  assert.deepEqual(tokens, ['gray', 'its', 'a', 'pen']);
  assert.deepEqual(evaluateTtsAudio(['grey', 'pen'], [
    { word: 'gray', probability: 0.65 }, { word: 'Pen', probability: 0.4 }, { word: 'pen!', probability: 0.8 },
  ]), { status: 'ok', missingWords: [], lowConfidenceWords: [] });
  assert.deepEqual(evaluateTtsAudio(['pen'], [{ word: 'pen', probability: 0.64 }]), {
    status: 'warn', missingWords: [], lowConfidenceWords: [{ word: 'pen', probability: 0.64 }],
  });
});

test('TTS episode audit flags pen heard as pin and writes both reports', (t) => {
  const dir = tempFolder(t);
  const specPath = path.join(dir, 'episode-spec.json');
  const mockWhisper = path.join(dir, 'whisper.json');
  const generated = path.join(dir, 'generated');
  const input = JSON.stringify(spec([
    shot('mispronounced', '钢笔就是 a pen！'), shot('clean', "你就回，It's a pen！", 'a pen'),
    shot('quiet', 'a pen'), shot('missing-file', 'a pen'), shot('chinese', '只有中文。'),
  ]));
  fs.writeFileSync(specPath, input);
  for (const id of ['mispronounced', 'clean', 'quiet', 'chinese']) writeWav(path.join(dir, `${id}.wav`));
  const mockItem = (captureId: string, words: [string, number][]) => ({
    captureId, durationSec: 1, width: null, height: null, fps: null, hasAudio: true, segments: [],
    transcript: words.map(([word]) => word).join(' '),
    words: words.map(([word, probability], index) => ({ word, probability, start: index / 10, end: (index + 1) / 10 })),
  });
  fs.writeFileSync(mockWhisper, JSON.stringify({ model: 'small.en', device: 'mock', items: [
    mockItem('mispronounced', [['a', 0.97], ['pin', 0.4]]),
    mockItem('clean', [['It’s', 0.95], ['a', 0.91], ['pen!', 0.97], ['a', 0.75], ['pen', 0.64]]),
    mockItem('quiet', [['a', 0.96], ['pen', 0.58]]),
  ] }));
  const audit = auditEpisodeTts(specPath, { mockWhisper });
  assert.equal(audit.minProb, 0.65);
  assert.deepEqual(audit.shots.map(({ shotId, status }) => [shotId, status]), [
    ['mispronounced', 'alert'], ['clean', 'ok'], ['quiet', 'warn'],
  ]);
  assert.deepEqual(audit.shots[0].missingWords, ['pen']);
  assert.deepEqual(audit.shots[1].expectedWords, ['its', 'a', 'pen']);
  assert.deepEqual(audit.shots[2].lowConfidenceWords, [{ word: 'pen', probability: 0.58 }]);
  assert.deepEqual(fs.readdirSync(generated).sort(), ['tts-audit.json', 'tts-audit.md']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(generated, 'tts-audit.json'), 'utf8')), audit);
  assert.match(fs.readFileSync(path.join(generated, 'tts-audit.md'), 'utf8'), /mispronounced \| ALERT \| a, pen \| a pin \| pen/);
  assert.equal(auditEpisodeTts(specPath, { mockWhisper, minProb: 0.58 }).shots[2].status, 'ok');
  assert.equal(fs.readFileSync(specPath, 'utf8'), input);
});

test('Python probes an audio-only WAV with ffprobe', (t) => {
  const dir = tempFolder(t);
  const wav = path.join(dir, 'probe.wav');
  writeWav(wav);
  const script = [
    'import json, sys',
    'from pathlib import Path',
    'sys.path.insert(0, "scripts")',
    'from whisper_analyze import probe_video',
    'print(json.dumps(probe_video(Path(sys.argv[1]))))',
  ].join('\n');
  const pythonCommands = process.platform === 'win32'
    ? [['python'], ['py', '-3'], ['wsl.exe', '-d', 'Ubuntu-22.04', '--', 'python3']]
    : [['python3'], ['python']];
  const cwd = projectDir;
  const python = pythonCommands.find(([command, ...args]) => spawnSync(command, [...args, '--version'], { cwd }).status === 0);
  assert.ok(python, 'Python 3 is required for the Whisper probe smoke test.');
  const [command, ...args] = python;
  const compositorDir = path.join(projectDir, 'node_modules', '@remotion', 'compositor-win32-x64-msvc');
  const env = process.platform === 'win32' && fs.existsSync(path.join(compositorDir, 'ffprobe.exe'))
    ? { ...process.env, PATH: `${compositorDir}${path.delimiter}${process.env.PATH ?? ''}` }
    : process.env;
  const result = spawnSync(command, [...args, '-B', '-c', script, path.relative(cwd, wav).replaceAll('\\', '/')], { cwd, env, encoding: 'utf8' });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { durationSec: 1, width: null, height: null, fps: null, hasAudio: true });
});

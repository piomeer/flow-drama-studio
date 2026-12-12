import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { EnglishDramaPropsSchema, ShotTtsConfigSchema } from '../src/drama-schema';
import { preflightDramaJob } from './preflight';
import { syncTtsForJobFile } from './sync-tts';
import { computeTtsInputHash } from './tts-cache';

const projectDir = fileURLToPath(new URL('../', import.meta.url));
const rawTimings = [{ text: 'Hello', startSec: 0, endSec: 1 }];

function fixtures(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(projectDir, '.tts-test-'));
  assert.equal(path.dirname(dir), path.resolve(projectDir));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const read = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));
  const write = (file: string, value: unknown) => fs.writeFileSync(file, JSON.stringify(value), 'utf8');
  const videoSrc = path.join(dir, 'source.mp4');
  fs.writeFileSync(videoSrc, '');
  const shots = ['one', 'two', 'three'].map((id) => ({
    id, label: id, videoSrc, trimEndSec: 2,
    tts: { voice: 'reader', outputFile: path.join(dir, `${id}.wav`), clauses: [{ speak: 'Hello', displayEnglish: 'Hello!' }] },
  }));
  const job = { jobId: 'tts-test', compositionId: 'EnglishDrama', props: { episodeTitle: 'TTS test', shots } };
  const jobPath = path.join(dir, 'job.json');
  write(jobPath, job);

  const batches: Array<{ workDir: string; outputs: string[] }> = [];
  const runCosyVoice = (manifest: string) => {
    const { items } = read(manifest) as { items: { output: string; timing_output: string }[] };
    batches.push({ workDir: path.dirname(manifest), outputs: items.map(({ output }) => output) });
    for (const item of items) {
      writePcmWav(item.output, 1.125);
      write(item.timing_output, rawTimings);
    }
  };
  const postProcessAudio = (raw: string, final: string) => fs.copyFileSync(raw, final);
  return { dir, job, jobPath, shots, read, write, batches, runCosyVoice, postProcessAudio };
}

function writePcmWav(file: string, duration: number) {
  const byteRate = 48_000;
  const bytes = duration * byteRate;
  // An odd-sized JUNK chunk verifies padding and nonstandard data offsets.
  const wav = Buffer.alloc(54 + bytes);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEJUNK', 8);
  wav.writeUInt32LE(1, 16);
  wav.write('fmt ', 22);
  wav.writeUInt32LE(16, 26);
  wav.writeUInt16LE(1, 30);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt32LE(24_000, 34);
  wav.writeUInt32LE(byteRate, 38);
  wav.writeUInt16LE(2, 42);
  wav.writeUInt16LE(16, 44);
  wav.write('data', 46);
  wav.writeUInt32LE(bytes, 50);
  fs.writeFileSync(file, wav);
}

test('TTS cache keeps exact PCM duration and raw timings, batches only misses, and can force one shot', (t) => {
  const f = fixtures(t);
  const { runCosyVoice, postProcessAudio } = f;
  const [one, two, three] = f.shots;
  const sync = (shotIds?: string[], force?: boolean) => syncTtsForJobFile(f.jobPath, {
    runCosyVoice, postProcessAudio, shotIds, force,
  });

  assert.equal(sync(['one']).updatedShots, 1);
  assert.deepEqual(f.read(f.jobPath).props.shots[1], two);
  assert.deepEqual(f.read(f.jobPath).props.shots[2], three);
  const metaPath = `${one.tts.outputFile}.tts-meta.json`;
  const meta = f.read(metaPath);
  assert.deepEqual(meta, {
    schemaVersion: '1.0', inputHash: computeTtsInputHash(ShotTtsConfigSchema.parse(one.tts)),
    voice: 'reader', tempo: 1, finalDurationSec: 1.125, rawTimings,
  });

  assert.equal(sync().updatedShots, 3);
  assert.deepEqual(f.batches.map(({ outputs }) => outputs.length), [1, 2]);
  sync();
  assert.equal(f.batches.length, 2);
  const before = f.read(f.jobPath).props.shots[1];
  sync(['one'], true);
  assert.equal(f.batches.at(-1)?.outputs.length, 1);
  assert.deepEqual(f.read(f.jobPath).props.shots[1], before);

  fs.writeFileSync(metaPath, '{}');
  sync(['one']);
  assert.equal(f.batches.length, 4);
  const workDirs = f.batches.map(({ workDir }) => workDir);
  assert.equal(new Set(workDirs).size, 4);
  for (const dir of workDirs) assert.equal(fs.existsSync(dir), false);
});

test('a failed post-process keeps the previous WAV and cache and removes run files', (t) => {
  const f = fixtures(t);
  const { runCosyVoice, postProcessAudio } = f;
  syncTtsForJobFile(f.jobPath, { shotIds: ['one'], runCosyVoice, postProcessAudio });
  const wav = f.shots[0].tts.outputFile;
  const files = [wav, `${wav}.tts-meta.json`, f.jobPath];
  const before = files.map((file) => fs.readFileSync(file));
  assert.throws(() => syncTtsForJobFile(f.jobPath, {
    shotIds: ['one'], force: true, runCosyVoice,
    postProcessAudio: (_raw, output) => {
      fs.writeFileSync(output, 'incomplete');
      throw new Error('post-process failed');
    },
  }), /post-process failed/);
  assert.deepEqual(files.map((file) => fs.readFileSync(file)), before);
  assert.equal(fs.existsSync(f.batches.at(-1)!.workDir), false);
  assert.equal(fs.readdirSync(f.dir).length, 4);
});

test('TTS input hash changes for synthesis inputs and voice references, and ignores display text', (t) => {
  const { dir, write } = fixtures(t);
  const registry = path.join(dir, 'voices.json');
  const reference = path.join(dir, 'reference.wav');
  write(registry, [{ id: 'reader', reference_wav: 'reference.wav' }]);
  const config = ShotTtsConfigSchema.parse({ voice: 'reader', outputFile: 'read.wav', clauses: [{ speak: 'Hello' }] });
  const hash = () => computeTtsInputHash(config, registry);
  const fallback = hash();
  assert.match(fallback, /^[0-9a-f]{64}$/);
  assert.equal(fallback, computeTtsInputHash(config, path.join(dir, 'missing.json')));
  writePcmWav(reference, 1);
  const first = hash();
  assert.notEqual(first, fallback);
  config.clauses[0].displayEnglish = 'Hi!';
  assert.equal(hash(), first);
  config.seed++;
  assert.notEqual(hash(), first);
  config.seed--;
  writePcmWav(reference, 2);
  assert.notEqual(hash(), first);
});

test('TTS mirror matches shot IDs and clauses and fits timing to the preserved portrait edit', (t) => {
  const f = fixtures(t);
  const [one, two, three] = f.shots;
  const override = {
    trimStartSec: 0.1, trimEndSec: 1.4, camera: { originX: 20 }, stickers: [], callouts: [],
    cleanVocals: true, cleanVocalsSrc: 'portrait.wav',
  };
  const matching = { ...one, ...override };
  const nonmatching = { ...two, tts: { ...two.tts, clauses: [{ speak: 'Goodbye' }] } };
  const mirrorPath = path.join(f.dir, 'portrait.json');
  f.write(mirrorPath, { ...f.job, props: { ...f.job.props, shots: [three, nonmatching, matching] } });
  syncTtsForJobFile(f.jobPath, {
    shotIds: ['one', 'two'], syncMirrorJobs: [mirrorPath],
    runCosyVoice: f.runCosyVoice, postProcessAudio: f.postProcessAudio,
  });
  const [untouched, different, synced] = f.read(mirrorPath).props.shots;
  assert.deepEqual(untouched, three);
  assert.deepEqual(different, nonmatching);
  for (const [key, value] of Object.entries(override)) assert.deepEqual(synced[key], value);
  assert.equal(synced.voiceovers.length, 1);
  assert.equal(synced.subtitles[0].english, 'Hello!');
  assert.equal(synced.originalVolume, 0);
  assert.equal(synced.playbackRate, 1);
});

test('TTS sync rejects conflicting WAV targets before synthesis', (t) => {
  const f = fixtures(t);
  f.shots[1].tts.outputFile = path.join(f.dir, 'nested', '..', 'one.wav');
  f.write(f.jobPath, f.job);
  assert.throws(() => syncTtsForJobFile(f.jobPath, {
    runCosyVoice: () => assert.fail('Synthesis should not run'),
  }), /conflicting.*output/i);
});

test('drama preflight checks synced TTS, exact WAV playback and source trim thresholds', (t) => {
  const f = fixtures(t);
  const [one, two, three] = f.shots;
  writePcmWav(two.tts.outputFile, 1.125);
  const job = {
    ...f.job, compositionId: 'EnglishDramaPortrait',
    props: EnglishDramaPropsSchema.parse({
      ...f.job.props, fps: 100,
      shots: [
        { ...one, trimEndSec: 2.05 },
        { ...two, trimEndSec: 1.6, playbackRate: 0.8, voiceovers: [{ src: two.tts.outputFile, atSec: 0.15, playbackRate: 0.5 }] },
        { ...three, tts: undefined, trimEndSec: 2.15 },
      ],
    }),
  };
  let probes = 0;
  const result = preflightDramaJob(job, { ffprobe: () => { probes++; return 2; } });
  assert.deepEqual(result.errors.map(({ code }) => code), ['UNSYNCED_TTS', 'VOICEOVER_OVERRUN', 'TRIM_EXCEEDS_VIDEO_DURATION']);
  assert.match(result.errors[1].message, /0\.400/);
  assert.deepEqual(result.warnings.map(({ code }) => code), ['TRIM_SLIGHTLY_EXCEEDS_VIDEO', 'SLOW_PLAYBACK_RATE']);
  assert.equal(probes, 1);
});

test('drama preflight falls back to a probe for non-PCM voiceovers', (t) => {
  const f = fixtures(t);
  const [shot] = f.shots;
  const file = shot.tts.outputFile;
  writePcmWav(file, 1);
  const wav = fs.readFileSync(file);
  wav.writeUInt16LE(3, 30); // Non-PCM format tag.
  fs.writeFileSync(file, wav);
  const job = {
    ...f.job,
    props: { ...f.job.props, shots: [{ ...shot, voiceovers: [{ src: file }] }] },
  };
  const result = preflightDramaJob(job, {
    ffprobe: (src, kind) => {
      assert.equal(src, kind === 'audio' ? file : shot.videoSrc);
      return kind === 'audio' ? 2.5 : 2.1;
    },
  });
  assert.equal(result.errors[0]?.code, 'VOICEOVER_OVERRUN');
  assert.equal(result.errors[0]?.overrunSec, 0.5);
});

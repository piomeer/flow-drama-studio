import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { AudioAssetRegistrySchema, isAudioAssetId } from '../src/audio-assets';
import { computeBgmDuckingMultiplier, extractSpeechIntervals } from '../src/audio-ducking';
import { BgmDuckingSchema, EnglishDramaPropsSchema, computeDramaTimeline } from '../src/drama-schema';
import { AssetRegistrySchema, EpisodeSpecSchema } from '../src/episode-spec';
import { compileEpisode } from './compile-episode';
import { importAudioAsset } from './import-audio-asset';
import { hashJobJson, runPipeline } from './render';
import { validateEpisodeSpec } from './validate-episode';

const projectDir = fs.realpathSync(fileURLToPath(new URL('../', import.meta.url)));
const ffmpegCandidates = [
  process.env.FFMPEG_PATH,
  path.resolve(projectDir, '../Shotloom/ffmpeg.exe'),
  path.resolve(projectDir, '../../Shotloom/ffmpeg.exe'),
].filter((candidate): candidate is string => Boolean(candidate));
const ffmpegPath = ffmpegCandidates.find((candidate) => fs.existsSync(candidate)) ?? 'ffmpeg';
const sfx = { kind: 'sfx', file: 'sfx/ding.wav', label: 'Ding', license: 'CC0', sourceName: 'Test tone' };
const bgm = { ...sfx, kind: 'bgm', file: 'bgm/playful.wav', label: 'Playful' };

function tempDir(t: TestContext): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(projectDir, '.audio-assets-test-')));
  assert.equal(path.dirname(dir), projectDir);
  t.after(() => fs.rmSync(dir, { recursive: true }));
  return dir;
}

function writeJson(file: string, value: unknown) {
  fs.writeFileSync(file, JSON.stringify(value), 'utf8');
}

function audioRegistry() {
  return AudioAssetRegistrySchema.parse({ schemaVersion: '1.0', assets: { 'sfx.ding': sfx, 'bgm.playful': bgm } });
}

function writeTestWav(file: string) {
  const sampleRate = 22050;
  const dataSize = sampleRate * 2;
  const wav = Buffer.alloc(44 + dataSize);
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
  wav.writeUInt32LE(dataSize, 40);
  for (let sample = Math.ceil(sampleRate / 4); sample < sampleRate * 0.75; sample++) {
    wav.writeInt16LE(Math.round(5000 * Math.sin(2 * Math.PI * 440 * sample / sampleRate)), 44 + sample * 2);
  }
  fs.writeFileSync(file, wav);
}

function assertWavFormat(file: string, channels: number) {
  const data = fs.readFileSync(file);
  assert.equal(data.toString('ascii', 0, 4), 'RIFF');
  assert.equal(data.toString('ascii', 8, 16), 'WAVEfmt ');
  assert.equal(data.readUInt16LE(20), 1);
  assert.equal(data.readUInt16LE(22), channels);
  assert.equal(data.readUInt32LE(24), 44100);
  assert.equal(data.readUInt16LE(34), 16);
}

test('audio asset registry parses IDs, metadata and defaults', () => {
  const registry = audioRegistry();
  assert.deepEqual(registry.defaults, { sfxTargetLufs: -14, bgmTargetLufs: -20, sampleRate: 44100 });
  assert.deepEqual(registry.assets['sfx.ding'], { ...sfx, tags: [] });
  assert.ok(isAudioAssetId('sfx.ding_v2-soft'));
  assert.ok(isAudioAssetId('bgm.playful'));
  assert.ok(!isAudioAssetId('sfx/ding.wav'));
  assert.ok(!isAudioAssetId('sfx.Ding'));
});

test('audio asset registry rejects a mismatched kind, invalid ID and unsafe media paths', () => {
  const result = AudioAssetRegistrySchema.safeParse({ schemaVersion: '1.0', assets: { 'sfx.foo': bgm } });
  assert.equal(result.success, false);
  if (!result.success) assert.deepEqual(result.error.issues[0].path, ['assets', 'sfx.foo', 'kind']);
  for (const [id, file] of [['sfx.Ding', 'sfx/ding.wav'], ['sfx.ding', '../ding.wav'], ['sfx.ding', 'E:/ding.wav']]) {
    assert.equal(AudioAssetRegistrySchema.safeParse({ schemaVersion: '1.0', assets: { [id]: { ...sfx, file } } }).success, false);
  }
});

test('FFmpeg import trims SFX, preserves BGM and no-trim boundaries, and updates the registry', (t) => {
  const dir = tempDir(t);
  const input = path.join(dir, 'test tone.wav');
  writeTestWav(input);
  const registryPath = path.join(dir, 'library', 'audio-assets.json');
  const options = { input, label: 'Ding', license: 'CC0', sourceName: 'Test tone', registryPath, ffmpegPath };
  const ding = importAudioAsset({ ...options, id: 'sfx.ding', tags: ['bright'], sourceUrl: 'https://example.test/tone', attribution: 'Test source' });
  assert.equal(ding.outputFile, path.join(dir, 'library', 'sfx', 'ding.wav'));
  assert.ok(ding.asset.durationSec! > 0 && ding.asset.durationSec! < 0.8);
  assertWavFormat(ding.outputFile, 1);
  assert.ok(fs.statSync(path.join(dir, 'library', 'bgm')).isDirectory());

  const playful = importAudioAsset({ ...options, id: 'bgm.playful', label: 'Playful' });
  assert.equal(playful.outputFile, path.join(dir, 'library', 'bgm', 'playful.wav'));
  assert.equal(playful.asset.durationSec, 1);
  assertWavFormat(playful.outputFile, 2);
  const registryText = fs.readFileSync(registryPath, 'utf8');
  assert.equal(registryText[0], '{');
  assert.deepEqual(AudioAssetRegistrySchema.parse(JSON.parse(registryText)).assets, {
    'sfx.ding': ding.asset, 'bgm.playful': playful.asset,
  });

  const replacement = importAudioAsset({ ...options, id: 'sfx.ding', label: 'Untrimmed ding', noTrim: true });
  assert.equal(replacement.asset.durationSec, 1);
  assert.deepEqual(AudioAssetRegistrySchema.parse(JSON.parse(fs.readFileSync(registryPath, 'utf8'))).assets, {
    'sfx.ding': replacement.asset, 'bgm.playful': playful.asset,
  });
  assert.deepEqual(fs.readdirSync(path.dirname(registryPath)).sort(), ['audio-assets.json', 'bgm', 'sfx']);
});

test('failed FFmpeg replacement keeps the earlier WAV and registry and removes temporary files', (t) => {
  const dir = tempDir(t);
  const registryPath = path.join(dir, 'audio-assets.json');
  const output = path.join(dir, sfx.file);
  fs.mkdirSync(path.dirname(output));
  writeTestWav(output);
  writeJson(registryPath, audioRegistry());
  const before = [fs.readFileSync(output), fs.readFileSync(registryPath)];

  assert.throws(() => importAudioAsset({
    id: 'sfx.ding', input: path.join(dir, 'missing.wav'), label: 'New ding',
    license: 'CC0', sourceName: 'Test tone', registryPath, ffmpegPath,
  }), /FFmpeg failed/);
  assert.deepEqual([fs.readFileSync(output), fs.readFileSync(registryPath)], before);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['audio-assets.json', 'bgm', 'sfx']);
});

function episodeFixture(t: TestContext) {
  const episodeDir = tempDir(t);
  const assetsPath = path.join(episodeDir, 'assets.json');
  const audioAssetsPath = path.join(episodeDir, 'library', 'audio-assets.json');
  const specPath = path.join(episodeDir, 'episode-spec.json');
  const voicesPath = path.join(episodeDir, 'voices.json');
  const assetsRegistry = AssetRegistrySchema.parse({
    schemaVersion: '1.0', policy: 'Test',
    globalStyle: { imageStylePrefix: 'Start', imageStyleSuffix: 'End', videoStyleGuard: 'Guard', forbiddenPromptTerms: ['forbidden'] },
    assets: { 'prop.book': { kind: 'prop', locked: true, referenceImages: ['reference.jpg'], promptAnchor: 'Book' } },
  });
  const spec = EpisodeSpecSchema.parse({
    schemaVersion: '1.0', episodeId: 'audio-test', episodeTitle: 'Audio test',
    bgmSrc: 'bgm.playful', bgmDucking: { enabled: false, duckedRatio: 0.5 },
    cover: { headline: 'Audio test', captureId: 'C1' }, render: { landscape: {}, portrait: {} },
    captures: [{
      id: 'C1', refAssets: ['prop.book'],
      keyframe: { model: 'nano_banana_pro', prompt: 'Keyframe', status: 'approved', outputFile: 'shot.jpg' },
      video: { model: 'veo_3.1_lite', frameMode: 'start_only', status: 'approved', prompt: 'Video', outputFile: 'shot.mp4' },
    }],
    timeline: [{ id: 'shot', label: 'Shot', captureId: 'C1', trimEndSec: 2, sfx: [{ src: 'sfx.ding' }] }],
  });
  for (const file of ['reference.jpg', 'shot.jpg', 'shot.mp4']) fs.writeFileSync(path.join(episodeDir, file), '');
  const library = path.dirname(audioAssetsPath);
  const wavFiles = [sfx.file, bgm.file].map((file) => path.join(library, file));
  for (const file of wavFiles) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeTestWav(file);
  }
  writeJson(assetsPath, assetsRegistry);
  writeJson(audioAssetsPath, audioRegistry());

  return {
    episodeDir, audioAssetsPath, spec, wavFiles,
    validate: (strictMedia = false) => validateEpisodeSpec(spec, {
      assetsRegistry, assetsDir: episodeDir, episodeDir, voicesPath, audioAssetsPath, strictMedia,
    }),
    compile: () => {
      writeJson(specPath, spec);
      return compileEpisode(specPath, { assetsPath, voicesPath, audioAssetsPath, strictMedia: true });
    },
    jobProps: (target: 'landscape' | 'portrait') => EnglishDramaPropsSchema.parse(
      JSON.parse(fs.readFileSync(path.join(episodeDir, 'generated', `remotion-${target}.json`), 'utf8')).props,
    ),
  };
}

test('validator and compiler resolve registry IDs in both edits and pass through ducking settings', (t) => {
  const fixture = episodeFixture(t);
  fixture.spec.timeline[0].portraitOverride = { sfx: [{ src: 'sfx.ding', atSec: 0.5, volume: 0.8 }] };
  assert.deepEqual(fixture.validate(true).errors, []);
  const result = fixture.compile();
  assert.equal(result.valid, true, JSON.stringify(result.errors));
  assert.equal(result.outputFiles.length, 4);
  for (const target of ['landscape', 'portrait'] as const) {
    const props = fixture.jobProps(target);
    assert.equal(props.bgmSrc, fixture.wavFiles[1]);
    assert.equal(props.shots[0].sfx[0].src, fixture.wavFiles[0]);
    assert.equal(props.shots[0].sfx[0].atSec, target === 'portrait' ? 0.5 : 0);
    assert.deepEqual(props.bgmDucking, { enabled: false, duckedRatio: 0.5, attackSec: 0.22, releaseSec: 0.32 });
  }
});

test('compiler credits only referenced assets, deduplicated per render target', (t) => {
  const fixture = episodeFixture(t);
  writeJson(fixture.audioAssetsPath, {
    schemaVersion: '1.0',
    assets: {
      'bgm.playful': { ...bgm, license: 'CC-BY', attribution: 'Playful by A' },
      'sfx.ding': { ...sfx, license: 'CC-BY', attribution: 'Ding by B' },
      'sfx.unused': { ...sfx, license: 'CC-BY', attribution: 'Unused by C' },
    },
  });
  const [shot] = fixture.spec.timeline;
  shot.sfx.push({ ...shot.sfx[0], atSec: 0.5 });
  shot.portraitOverride = { sfx: [] };
  const result = fixture.compile();
  assert.equal(result.valid, true, JSON.stringify(result.errors));
  const credits = (target: string) => JSON.parse(fs.readFileSync(
    path.join(fixture.episodeDir, 'generated', `remotion-${target}.json`), 'utf8',
  )).credits;
  assert.deepEqual(credits('landscape'), ['Playful by A', 'Ding by B']);
  assert.deepEqual(credits('portrait'), ['Playful by A']);
});

test('render job hash is stable across object key order and sensitive to array order', () => {
  const job = { jobId: 'job', props: { shots: [1, 2], width: 1280 }, credits: ['credit'] };
  assert.match(hashJobJson(job), /^[a-f0-9]{64}$/);
  assert.equal(hashJobJson(job), hashJobJson({
    credits: ['credit'], props: { width: 1280, shots: [1, 2] }, jobId: 'job',
  }));
  assert.notEqual(hashJobJson(job), hashJobJson({ ...job, props: { ...job.props, shots: [2, 1] } }));
});

test('render preflight rejects unsynced drama before staging, and failed staging preserves peer runs', async (t) => {
  const dir = tempDir(t);
  const jobPath = path.join(dir, 'job.json');
  const stageRoot = path.join(projectDir, 'public', '_staged');
  fs.mkdirSync(stageRoot, { recursive: true });
  const peer = fs.mkdtempSync(path.join(stageRoot, 'peer-'));
  t.after(() => fs.rmdirSync(peer));
  const before = new Set(fs.readdirSync(stageRoot));
  const job = {
    jobId: 'preflight-test', compositionId: 'EnglishDrama',
    props: {
      episodeTitle: 'Preflight test',
      shots: [{
        id: 'shot', label: 'Shot', videoSrc: path.join(dir, 'missing.mp4'), trimEndSec: 1,
        tts: { voice: 'reader', outputFile: path.join(dir, 'missing.wav'), clauses: [{ speak: 'Hello!' }] },
      }],
    },
  };
  writeJson(jobPath, job);
  const options = { jobPaths: [jobPath], outDir: dir };
  await assert.rejects(runPipeline(options), /UNSYNCED_TTS/);
  assert.deepEqual(new Set(fs.readdirSync(stageRoot)), before);
  await assert.rejects(runPipeline({ ...options, skipPreflight: true }), /Referenced local media asset not found/);
  assert.deepEqual(new Set(fs.readdirSync(stageRoot)), before);
});

test('unknown audio IDs fail validation and compilation even without an audio registry', (t) => {
  const fixture = episodeFixture(t);
  fixture.spec.timeline[0].sfx[0].src = 'sfx.unknown';
  assert.deepEqual(fixture.validate().errors.map(({ code, path }) => [code, path]), [
    ['UNKNOWN_AUDIO_ASSET', 'timeline[0].sfx[0].src'],
  ]);
  fs.unlinkSync(fixture.audioAssetsPath);
  const result = fixture.compile();
  assert.equal(result.valid, false);
  assert.deepEqual(result.outputFiles, []);
  assert.deepEqual(result.errors.map(({ code, path }) => [code, path]), [
    ['UNKNOWN_AUDIO_ASSET', 'timeline[0].sfx[0].src'], ['UNKNOWN_AUDIO_ASSET', 'bgmSrc'],
  ]);
});

test('missing registered WAV yields a validation error without strict media mode', (t) => {
  const fixture = episodeFixture(t);
  fs.unlinkSync(fixture.wavFiles[1]);
  assert.deepEqual(fixture.validate().errors.map(({ code, path }) => [code, path]), [
    ['MISSING_AUDIO_ASSET', 'bgmSrc'],
  ]);
});

test('BGM and portrait SFX reject IDs of the wrong kind', (t) => {
  const fixture = episodeFixture(t);
  fixture.spec.bgmSrc = 'sfx.ding';
  fixture.spec.timeline[0].portraitOverride = { sfx: [{ src: 'bgm.playful', atSec: 0, volume: 0.5 }] };
  const result = fixture.compile();
  assert.equal(result.valid, false);
  assert.deepEqual(result.errors.map(({ code, path }) => [code, path]), [
    ['AUDIO_ASSET_KIND_MISMATCH', 'timeline[0].portraitOverride.sfx[0].src'],
    ['AUDIO_ASSET_KIND_MISMATCH', 'bgmSrc'],
  ]);
});

test('legacy public paths, episode-local WAVs and remote URLs compile without a registry', (t) => {
  const fixture = episodeFixture(t);
  fs.unlinkSync(fixture.audioAssetsPath);
  const publicSfx = path.join(projectDir, 'public', 'sfx', 'ding.wav');
  const hadPublicSfx = fs.existsSync(publicSfx);
  if (!hadPublicSfx) {
    fs.mkdirSync(path.dirname(publicSfx), { recursive: true });
    writeTestWav(publicSfx);
    t.after(() => {
      if (fs.existsSync(publicSfx)) fs.unlinkSync(publicSfx);
      const sfxDir = path.dirname(publicSfx);
      const publicDir = path.dirname(sfxDir);
      if (fs.existsSync(sfxDir) && fs.readdirSync(sfxDir).length === 0) fs.rmdirSync(sfxDir);
      if (fs.existsSync(publicDir) && fs.readdirSync(publicDir).length === 0) fs.rmdirSync(publicDir);
    });
  }
  const localAudio = path.join(fixture.episodeDir, 'audio', 'S04.wav');
  fs.mkdirSync(path.dirname(localAudio));
  writeTestWav(localAudio);
  fixture.spec.bgmSrc = 'https://example.test/music.wav';
  delete fixture.spec.bgmDucking;
  fixture.spec.timeline[0].sfx = ['sfx/ding.wav', 'audio/S04.wav'].map((src) => ({ src, atSec: 0, volume: 0.5 }));
  const result = fixture.compile();
  assert.equal(result.valid, true, JSON.stringify(result.errors));
  const props = fixture.jobProps('landscape');
  assert.deepEqual(props.shots[0].sfx.map(({ src }) => src), ['sfx/ding.wav', localAudio]);
  assert.equal(props.bgmSrc, fixture.spec.bgmSrc);
  assert.equal(props.bgmDucking, undefined);
});

const fps = 25;
const ducking = BgmDuckingSchema.parse({});
function speechIntervals(...shots: Array<Record<string, unknown>>) {
  const props = EnglishDramaPropsSchema.parse({
    episodeTitle: 'Ducking test', fps,
    shots: shots.map((shot, index) => ({ id: `shot-${index}`, label: 'Shot', videoSrc: 'shot.mp4', trimEndSec: 2, ...shot })),
  });
  return extractSpeechIntervals(computeDramaTimeline(props).segments, fps);
}

test('silent, SFX-only, muted dialogue and banner shots leave BGM at full gain', () => {
  const intervals = speechIntervals(
    { originalVolume: 0 },
    { sfx: [{ src: 'sfx/ding.wav' }] },
    { originalVolume: 0, subtitles: [{ startSec: 0.4, endSec: 1.2 }] },
    { subtitles: [{ startSec: 0.4, endSec: 1.2, mode: 'banner' }] },
  );
  assert.deepEqual(intervals, []);
  for (const frame of [0, 52, 130, 175, 199]) {
    assert.equal(computeBgmDuckingMultiplier(frame, fps, intervals, ducking), 1);
  }
});

test('voiceover coverage extends to the last subtitle or shot end and speech ranges sort and merge', () => {
  const intervals = speechIntervals(
    {
      originalVolume: 0, voiceovers: [{ src: 'later.wav', atSec: 0.35 }, { src: 'earlier.wav', atSec: 0.2 }],
      subtitles: [{ startSec: 1, endSec: 2.5 }, { startSec: 0.4, endSec: 0.6 }, { startSec: 3, endSec: 4 }],
    },
    { originalVolume: 0, voiceovers: [{ src: 'voice.wav', atSec: 0.4 }] },
    { subtitles: [{ startSec: 0.68, endSec: 1 }, { startSec: 0.2, endSec: 0.6 }] },
  );
  assert.deepEqual(intervals, [
    { startFrame: 5, endFrame: 49 }, { startFrame: 60, endFrame: 99 }, { startFrame: 105, endFrame: 125 },
  ]);
});

test('ducking smoothly attacks, holds at 0.35 for voiceovers and original speech, then releases', () => {
  const intervals = speechIntervals(
    { originalVolume: 0, voiceovers: [{ src: 'voice.wav', atSec: 0.44 }], subtitles: [{ startSec: 0.6, endSec: 1.2 }] },
    { subtitles: [{ startSec: 0.4, endSec: 1.2 }] },
  );
  assert.deepEqual(intervals, [{ startFrame: 11, endFrame: 30 }, { startFrame: 60, endFrame: 80 }]);
  const gain = (frame: number) => computeBgmDuckingMultiplier(frame, fps, intervals, ducking);
  assert.equal(gain(5), 1);
  assert.ok(gain(5) > gain(6) && gain(6) > gain(8) && gain(8) > gain(11));
  for (const frame of [11, 20, 30, 60, 75, 80]) assert.equal(gain(frame), 0.35);
  assert.ok(gain(80) < gain(81) && gain(81) < gain(84) && gain(84) < gain(88));
  assert.equal(gain(88), 1);
});

test('close speech intervals use the lower gain across overlapping attack and release', () => {
  const intervals = [{ startFrame: 10, endFrame: 20 }, { startFrame: 27, endFrame: 40 }];
  const gain = (frame: number, speech = intervals) => computeBgmDuckingMultiplier(frame, fps, speech, ducking);
  for (let frame = 21; frame < 27; frame++) {
    assert.equal(gain(frame), Math.min(gain(frame, [intervals[0]]), gain(frame, [intervals[1]])));
    assert.ok(gain(frame) < 1);
  }
});

test('cleaned original dialogue still ducks BGM during its subtitles', () => {
  const intervals = speechIntervals({
    cleanVocals: true,
    cleanVocalsSrc: 'audio/shot_vocals.wav',
    originalVolume: 1,
    subtitles: [{ startSec: 0.4, endSec: 1.2 }],
  });
  assert.deepEqual(intervals, [{ startFrame: 10, endFrame: 30 }]);
  assert.equal(computeBgmDuckingMultiplier(20, fps, intervals, ducking), 0.35);
  assert.equal(computeBgmDuckingMultiplier(45, fps, intervals, ducking), 1);
});

test('disabled ducking leaves BGM at full gain for every frame', () => {
  const intervals = [{ startFrame: 10, endFrame: 20 }];
  for (let frame = 0; frame < 35; frame++) {
    assert.equal(computeBgmDuckingMultiplier(frame, fps, intervals, { ...ducking, enabled: false }), 1);
  }
});

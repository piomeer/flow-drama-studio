import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DramaShotSchema } from '../src/drama-schema';
import { AssetRegistrySchema, EpisodeSpecSchema } from '../src/episode-spec';
import { cleanEpisodeVocals, collectCleanVocalsTasks } from './clean-vocals';
import { buildRemotionJob } from './compile-episode';
import { defaultCleanVocalsPath, validateEpisodeSpec } from './validate-episode';

const projectDir = fs.realpathSync(fileURLToPath(new URL('../', import.meta.url)));
const tts = { voice: 'reader', outputFile: 'audio/tts.wav', clauses: [{ speak: 'Hello!' }] };

function rawSpec(...shots: Record<string, unknown>[]) {
  return {
    schemaVersion: '1.0', episodeId: 'vocals-test', episodeTitle: 'Vocals test',
    cover: { headline: 'Vocals test', captureId: 'S01' }, render: { landscape: {}, portrait: {} },
    captures: ['S01', 'S02'].map((id) => ({
      id, refAssets: ['prop.book'],
      keyframe: { model: 'nano_banana_pro', prompt: 'Keyframe', status: 'approved', outputFile: `keyframes/${id}.jpg` },
      video: { model: 'veo_3.1_lite', prompt: 'Video', status: 'approved', outputFile: `raw_videos/${id}.mp4` },
    })),
    timeline: shots.map((shot, index) => ({
      id: `shot-${index}`, label: 'Shot', captureId: 'S01', trimEndSec: 2, ...shot,
    })),
  };
}

function fixture(t: TestContext, ...shots: Record<string, unknown>[]) {
  const episodeDir = fs.mkdtempSync(path.join(projectDir, '.clean-vocals-test-'));
  assert.equal(path.dirname(episodeDir), projectDir);
  t.after(() => fs.rmSync(episodeDir, { recursive: true }));

  function write(file: string, contents = file) {
    const absolute = path.join(episodeDir, file);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, contents, 'utf8');
    return absolute;
  }

  const assetsRegistry = AssetRegistrySchema.parse({
    schemaVersion: '1.0', policy: 'Test',
    globalStyle: { imageStylePrefix: 'Start', imageStyleSuffix: 'End', videoStyleGuard: 'Guard', forbiddenPromptTerms: ['blocked'] },
    assets: { 'prop.book': { kind: 'prop', locked: true, referenceImages: ['reference.jpg'], promptAnchor: 'Book' } },
  });
  const raw = rawSpec(...shots);
  const spec = EpisodeSpecSchema.parse(raw);
  const specPath = write('episode-spec.json', JSON.stringify(raw));
  const voicesPath = write('voices.json', JSON.stringify([{ id: 'reader' }]));
  write('reference.jpg');
  write(tts.outputFile);
  for (const { keyframe, video } of spec.captures) {
    write(keyframe.outputFile);
    write(video.outputFile);
  }

  const validate = (strictMedia = false) => validateEpisodeSpec(spec, {
    assetsRegistry, assetsDir: episodeDir, episodeDir, voicesPath, strictMedia,
  });
  return { episodeDir, spec, specPath, validate, write };
}

test('legacy shots parse without vocals fields and episode specs accept relative paths in both edits', () => {
  const legacy = EpisodeSpecSchema.parse(rawSpec({})).timeline[0];
  assert.equal(legacy.originalVolume, 1);
  assert.equal(legacy.cleanVocals, undefined);
  assert.equal(legacy.cleanVocalsSrc, undefined);
  const parsed = EpisodeSpecSchema.parse(rawSpec({
    cleanVocals: true, cleanVocalsSrc: 'audio/base.wav',
    portraitOverride: { cleanVocals: false, cleanVocalsSrc: 'audio/portrait.wav' },
  })).timeline[0];
  assert.equal(parsed.cleanVocals, true);
  assert.equal(parsed.cleanVocalsSrc, 'audio/base.wav');
  assert.deepEqual(parsed.portraitOverride, { cleanVocals: false, cleanVocalsSrc: 'audio/portrait.wav' });
  for (const src of ['', '../outside.wav', '/absolute.wav', 'E:/bad.wav', 'audio\\bad.wav']) {
    assert.equal(EpisodeSpecSchema.safeParse(rawSpec({ cleanVocalsSrc: src })).success, false);
    assert.equal(EpisodeSpecSchema.safeParse(rawSpec({ portraitOverride: { cleanVocalsSrc: src } })).success, false);
  }
  assert.equal(EpisodeSpecSchema.safeParse(rawSpec({ cleanVocals: 'true' })).success, false);
  const drama = { id: 'shot', label: 'Shot', videoSrc: 'shot.mp4', trimEndSec: 2, cleanVocals: true };
  assert.equal(DramaShotSchema.parse({ ...drama, cleanVocalsSrc: 'https://example.test/voice.wav' }).cleanVocals, true);
  assert.equal(DramaShotSchema.safeParse({ ...drama, cleanVocalsSrc: '' }).success, false);
});

test('validator uses effective portrait settings and reports missing, muted and TTS cases', (t) => {
  const { validate, write } = fixture(t,
    { cleanVocals: true, portraitOverride: { originalVolume: 0 } },
    { originalVolume: 0, cleanVocals: true, tts, portraitOverride: { originalVolume: 1, cleanVocalsSrc: 'audio/portrait.wav' } },
    { originalVolume: 1, cleanVocals: false, cleanVocalsSrc: 'audio/unused.wav' },
    { cleanVocals: true, cleanVocalsSrc: 'audio/available.wav', portraitOverride: { cleanVocals: false } },
  );
  write('audio/available.wav');
  const normal = validate();
  const strict = validate(true);
  const missing = ['timeline[0].cleanVocalsSrc', 'timeline[1].portraitOverride.cleanVocalsSrc'];
  const paths = (issues: typeof normal.warnings, code: string) =>
    issues.filter((issue) => issue.code === code).map((issue) => issue.path);

  assert.equal(normal.valid, true);
  assert.equal(strict.valid, false);
  assert.deepEqual(paths(normal.warnings, 'MISSING_CLEAN_VOCALS'), missing);
  assert.deepEqual(paths(strict.errors, 'MISSING_CLEAN_VOCALS'), missing);
  assert.deepEqual(paths(strict.warnings, 'MISSING_CLEAN_VOCALS'), []);
  assert.deepEqual(paths(strict.warnings, 'CLEAN_VOCALS_ON_MUTED_SHOT'), [
    'timeline[0].portraitOverride.cleanVocals', 'timeline[1].cleanVocals',
  ]);
  assert.deepEqual(paths(strict.warnings, 'CLEAN_VOCALS_WITH_TTS'), [
    'timeline[1].cleanVocals', 'timeline[1].portraitOverride.cleanVocals',
  ]);
  write(defaultCleanVocalsPath('S01'));
  write('audio/portrait.wav');
  assert.equal(validate(true).valid, true);
});

test('compiler resolves only opted-in audible sidecars and honors portrait overrides', (t) => {
  const { spec, episodeDir } = fixture(t,
    { cleanVocals: true, portraitOverride: { cleanVocalsSrc: 'audio/portrait.wav', trimEndSec: 1, playbackRate: 1.2 } },
    { cleanVocals: false, cleanVocalsSrc: 'audio/custom.wav', portraitOverride: { cleanVocals: true } },
    { cleanVocals: true, cleanVocalsSrc: 'audio/custom.wav', portraitOverride: { originalVolume: 0 } },
    { cleanVocals: true, originalVolume: 0, cleanVocalsSrc: 'audio/unused.wav' },
    {},
  );
  const landscape = buildRemotionJob(spec, episodeDir, 'landscape').props.shots;
  const portrait = buildRemotionJob(spec, episodeDir, 'portrait').props.shots;
  const defaultSrc = path.join(episodeDir, 'audio', 'S01_vocals.wav');
  const customSrc = path.join(episodeDir, 'audio', 'custom.wav');
  assert.deepEqual(landscape.map((shot) => shot.cleanVocalsSrc), [defaultSrc, undefined, customSrc, undefined, undefined]);
  assert.deepEqual(portrait.map((shot) => shot.cleanVocalsSrc), [
    path.join(episodeDir, 'audio', 'portrait.wav'), customSrc, undefined, undefined, undefined,
  ]);
  assert.equal(portrait[0].trimEndSec, 1);
  assert.equal(portrait[0].playbackRate, 1.2);
  assert.equal(portrait[0].originalVolume, 1);
  assert.ok(!Object.hasOwn(landscape[4], 'cleanVocals'));
  assert.ok(!Object.hasOwn(landscape[4], 'cleanVocalsSrc'));
});

test('task collection merges shared and adjacent cuts while retaining gaps and custom portrait outputs', (t) => {
  const { spec, episodeDir } = fixture(t,
    { cleanVocals: true, trimStartSec: 1, trimEndSec: 2.5, portraitOverride: { trimStartSec: 0.5 } },
    { cleanVocals: true, trimStartSec: 2.5, trimEndSec: 4, portraitOverride: { cleanVocalsSrc: 'audio/portrait.wav' } },
    { cleanVocals: true, trimStartSec: 5, trimEndSec: 6, portraitOverride: { tts, trimEndSec: 8 } },
    { cleanVocals: true, trimStartSec: 4, trimEndSec: 5, originalVolume: 0 },
    { cleanVocals: true, trimEndSec: 8, tts, portraitOverride: { cleanVocalsSrc: 'audio/tts-portrait.wav' } },
    { cleanVocals: false, captureId: 'S02', portraitOverride: { cleanVocals: true, trimStartSec: 0.25 } },
  );
  const before = structuredClone(spec);
  const tasks = collectCleanVocalsTasks(spec, episodeDir);
  assert.deepEqual(spec, before);
  assert.deepEqual(tasks, [
    {
      captureId: 'S01', videoPath: path.join(episodeDir, 'raw_videos', 'S01.mp4'),
      outputPath: path.join(episodeDir, 'audio', 'S01_vocals.wav'), targetLufs: -16, sampleRate: 44100,
      activeRanges: [{ startSec: 0.5, endSec: 4 }, { startSec: 5, endSec: 6 }],
    },
    {
      captureId: 'S01', videoPath: path.join(episodeDir, 'raw_videos', 'S01.mp4'),
      outputPath: path.join(episodeDir, 'audio', 'portrait.wav'), targetLufs: -16, sampleRate: 44100,
      activeRanges: [{ startSec: 2.5, endSec: 4 }],
    },
    {
      captureId: 'S02', videoPath: path.join(episodeDir, 'raw_videos', 'S02.mp4'),
      outputPath: path.join(episodeDir, 'audio', 'S02_vocals.wav'), targetLufs: -16, sampleRate: 44100,
      activeRanges: [{ startSec: 0.25, endSec: 2 }],
    },
  ]);
});

test('task collection rejects conflicting output paths even if a WAV already exists', (t) => {
  const { spec, episodeDir, write } = fixture(t,
    { cleanVocals: true },
    { captureId: 'S02', portraitOverride: { cleanVocals: true, cleanVocalsSrc: 'audio/S01_vocals.wav' } },
  );
  write('audio/S01_vocals.wav');
  assert.throws(() => collectCleanVocalsTasks(spec, episodeDir), /Conflicting capture IDs S01 and S02/);
});

test('task collection protects raw_videos, its directory aliases and custom capture paths', (t) => {
  const { spec, episodeDir, write } = fixture(t, { cleanVocals: true, cleanVocalsSrc: 'raw_videos/other.wav' });
  const shot = spec.timeline[0];
  assert.throws(() => collectCleanVocalsTasks(spec, episodeDir), /raw_videos/);
  const alias = path.join(episodeDir, 'camera-alias');
  fs.symlinkSync(path.join(episodeDir, 'raw_videos'), alias, 'junction');
  t.after(() => fs.rmSync(alias, { force: true }));
  shot.cleanVocalsSrc = 'camera-alias/other.wav';
  assert.throws(() => collectCleanVocalsTasks(spec, episodeDir), /raw_videos/);
  spec.captures[1].video.outputFile = 'custom/source.mp4';
  write(spec.captures[1].video.outputFile);
  shot.cleanVocalsSrc = spec.captures[1].video.outputFile;
  assert.throws(() => collectCleanVocalsTasks(spec, episodeDir), /overwrite capture media/);
});

test('cleanEpisodeVocals writes merged tasks, preserves sources, and honors cache and force', (t) => {
  const { episodeDir, spec, specPath, write } = fixture(t,
    { cleanVocals: true, trimEndSec: 2 },
    { cleanVocals: true, trimStartSec: 1.5, trimEndSec: 3, portraitOverride: { trimEndSec: 4 } },
  );
  const rawFile = path.join(episodeDir, 'raw_videos', 'S01.mp4');
  const output = write('audio/S01_vocals.wav');
  function setTime(file: string, time: number) {
    fs.utimesSync(file, time, time);
  }
  setTime(rawFile, 2000);
  setTime(output, 3000);
  const rawBefore = fs.readFileSync(rawFile);
  const rawMtime = fs.statSync(rawFile).mtimeMs;
  const sourceSpec = fs.readFileSync(specPath);

  let calls = 0;
  const item = { captureId: 'S01', outputPath: output, durationSec: 8, measuredLufs: -22, appliedGainDb: 6, elapsedSec: 1 };
  const summary = { device: 'cpu', model: 'HDEMUCS_HIGH_MUSDB_PLUS', items: [item] };
  const runCleaner = (manifestPath: string, outputPath: string) => {
    calls += 1;
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const stagedWav = manifest.items[0].outputPath;
    assert.notEqual(stagedWav, output);
    assert.equal(path.dirname(stagedWav), path.dirname(output));
    assert.deepEqual(manifest, {
      items: [{
        captureId: 'S01', videoPath: rawFile, outputPath: stagedWav, targetLufs: -16, sampleRate: 44100,
        activeRanges: [{ startSec: 0, endSec: 4 }],
      }],
    });
    fs.writeFileSync(stagedWav, 'clean vocals', 'utf8');
    setTime(stagedWav, 2000);
    fs.writeFileSync(outputPath, JSON.stringify({ ...summary, items: [{ ...item, outputPath: stagedWav }] }), 'utf8');
  };

  assert.equal(collectCleanVocalsTasks(spec, episodeDir).length, 1);
  assert.deepEqual(cleanEpisodeVocals(specPath, { runCleaner }), { ...summary, skipped: [] });
  assert.equal(calls, 1);
  const sidecar = `${output}.clean-meta.json`;
  const metadata = JSON.parse(fs.readFileSync(sidecar, 'utf8'));
  assert.deepEqual(metadata, {
    schemaVersion: '1.0', captureId: 'S01', sourceSize: rawBefore.length, sourceMtimeMs: rawMtime,
    activeRanges: [{ startSec: 0, endSec: 4 }], targetLufs: -16, sampleRate: 44100, model: summary.model,
  });
  const recut = structuredClone(spec);
  recut.timeline[0].trimEndSec = 1.25;
  assert.equal(collectCleanVocalsTasks(recut, episodeDir).length, 1);
  recut.timeline[0].trimEndSec = 1.75;
  assert.equal(collectCleanVocalsTasks(recut, episodeDir).length, 0);
  fs.writeFileSync(sidecar, JSON.stringify({ ...metadata, model: 'other' }));
  assert.equal(collectCleanVocalsTasks(spec, episodeDir).length, 1);
  fs.writeFileSync(sidecar, JSON.stringify(metadata));
  assert.deepEqual(collectCleanVocalsTasks(spec, episodeDir), []);
  assert.deepEqual(cleanEpisodeVocals(specPath, { runCleaner }), {
    ...summary, device: null, items: [], skipped: [{ captureId: 'S01', outputPath: output }],
  });
  assert.equal(calls, 1);
  assert.equal(collectCleanVocalsTasks(spec, episodeDir, { force: true }).length, 1);
  assert.deepEqual(cleanEpisodeVocals(specPath, { runCleaner, force: true }), { ...summary, skipped: [] });
  assert.equal(calls, 2);
  assert.deepEqual(fs.readFileSync(rawFile), rawBefore);
  assert.equal(fs.statSync(rawFile).mtimeMs, rawMtime);
  assert.deepEqual(fs.readFileSync(specPath), sourceSpec);
  assert.equal(fs.readdirSync(episodeDir).some((name) => name.startsWith('.clean-vocals-')), false);

  setTime(rawFile, 4000);
  assert.equal(collectCleanVocalsTasks(spec, episodeDir).length, 1);
  setTime(rawFile, 2000);
  assert.equal(collectCleanVocalsTasks(spec, episodeDir).length, 0);
  fs.appendFileSync(rawFile, 'changed size');
  setTime(rawFile, 2000);
  assert.equal(collectCleanVocalsTasks(spec, episodeDir).length, 1);
});

test('cleanEpisodeVocals does not launch the cleaner for legacy specs or missing raw video', (t) => {
  const fixtureLegacy = fixture(t, {});
  const fixtureMissing = fixture(t, { cleanVocals: true });
  fs.unlinkSync(path.join(fixtureMissing.episodeDir, 'raw_videos', 'S01.mp4'));
  const runCleaner = () => assert.fail('The cleaner should not run');
  assert.deepEqual(cleanEpisodeVocals(fixtureLegacy.specPath, { runCleaner }), {
    device: null, model: 'HDEMUCS_HIGH_MUSDB_PLUS', items: [], skipped: [],
  });
  assert.throws(() => cleanEpisodeVocals(fixtureMissing.specPath, { runCleaner }), /Missing capture video/);
});

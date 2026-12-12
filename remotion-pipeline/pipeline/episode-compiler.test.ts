import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { EnglishDramaPropsSchema } from '../src/drama-schema';
import { AssetRegistrySchema, EpisodeSpecSchema } from '../src/episode-spec';
import { buildKeyframeQueue, buildRemotionJob, buildVideoQueue, compileEpisode } from './compile-episode';
import { syncTtsForJobFile } from './sync-tts';
import { validateEpisodeSpec } from './validate-episode';

const projectDir = fileURLToPath(new URL('../', import.meta.url));
const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-drama-episode-test-'));
process.on('exit', () => fs.rmSync(workspaceDir, { recursive: true, force: true }));
const episodeDir = path.join(workspaceDir, 'eng', 'episodes', 'sample-ep01');
const specPath = path.join(episodeDir, 'episode-spec.json');
const assetsDir = path.join(workspaceDir, 'eng', 'assets');
const assetsPath = path.join(assetsDir, 'assets.json');
const voicesPath = path.join(workspaceDir, 'CosyVoice', 'voices', 'voices.json');
const generatedDir = path.join(episodeDir, 'generated');

function seedSyntheticWorkspace() {
  for (const dir of [
    path.join(assetsDir, 'characters'),
    path.join(assetsDir, 'style_anchors'),
    path.join(episodeDir, 'audio'),
    path.join(episodeDir, 'keyframes'),
    path.join(episodeDir, 'raw_videos'),
    path.dirname(voicesPath),
  ]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(path.join(assetsDir, 'characters', 'shared.jpg'), 'shared-ref');
  fs.writeFileSync(path.join(assetsDir, 'characters', 'xiaoyu.jpg'), 'xiaoyu-ref');
  fs.writeFileSync(path.join(assetsDir, 'characters', 'brother.jpg'), 'brother-ref');
  fs.writeFileSync(path.join(assetsDir, 'style_anchors', '2d_main.jpg'), 'style-main');
  fs.writeFileSync(path.join(assetsDir, 'style_anchors', '2d_v2.jpg'), 'style-v2');

  fs.writeFileSync(assetsPath, JSON.stringify({
    schemaVersion: '1.0',
    policy: 'Reuse locked assets; confirm before registering new ones in eng/assets/assets.json.',
    globalStyle: {
      imageStylePrefix: '2D hand-drawn animation keyframe.',
      imageStyleSuffix: 'Match the reference artwork and keep the frame free of lettering.',
      videoStyleGuard: 'Maintain the exact hand-drawn 2D artwork and flat cartoon mouths of the approved start frame.',
      forbiddenPromptTerms: ['--ar', '4K', 'Pixar', '3D', 'CGI', 'photorealistic'],
    },
    assets: {
      'char.xiaoyu': { kind: 'character', locked: true, voiceId: 'xiaoyu', referenceImages: ['characters/xiaoyu.jpg'], promptAnchor: 'Xiaoyu anchor.' },
      'char.brother': { kind: 'character', locked: true, voiceId: 'brother', referenceImages: ['characters/brother.jpg'], promptAnchor: 'Brother anchor.' },
      'char.leo': { kind: 'character', locked: true, voiceId: 'leo', referenceImages: ['characters/shared.jpg'], promptAnchor: 'Leo anchor.' },
      'scene.courtyard': { kind: 'scene', locked: true, referenceImages: ['characters/shared.jpg'], promptAnchor: 'Courtyard anchor.' },
      'prop.schoolbag': { kind: 'prop', locked: true, referenceImages: ['characters/shared.jpg'], promptAnchor: 'Schoolbag anchor.' },
      'style.2d_main': { kind: 'style', locked: true, referenceImages: ['style_anchors/2d_main.jpg'], promptAnchor: '2D main style.' },
      'style.2d_v2': { kind: 'style', locked: true, referenceImages: ['style_anchors/2d_v2.jpg'], promptAnchor: '2D v2 style.' },
    },
  }));

  fs.writeFileSync(voicesPath, JSON.stringify([
    { id: 'brother', display_name: 'Brother', reference_wav: 'brother.wav', reference_text: 'Go on.', default_mode: 'instruct2', default_instruct: 'cheerful', default_seed: 42 },
    { id: 'xiaoyu', display_name: 'Xiaoyu', reference_wav: 'xiaoyu.wav', reference_text: "What's this?", default_mode: 'zero_shot', default_instruct: 'curious', default_seed: 42 },
    { id: 'leo', display_name: 'Leo', reference_wav: 'leo.wav', reference_text: "What's this?", default_mode: 'zero_shot', default_instruct: 'lively', default_seed: 42 },
  ]));

function writeSyntheticWav(file: string, durationSec: number) {
  const sampleRate = 24000;
  const dataSize = Math.round(sampleRate * durationSec) * 2;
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
  fs.writeFileSync(file, wav);
}

  const captures = Array.from({ length: 8 }, (_, index) => {
    const id = `S0${index + 1}`;
    fs.writeFileSync(path.join(episodeDir, 'keyframes', `${id}.jpg`), `keyframe-${id}`);
    fs.writeFileSync(path.join(episodeDir, 'raw_videos', `${id}.mp4`), `video-${id}`);
    return {
      id,
      refAssets: ['char.xiaoyu', 'style.2d_main'],
      keyframe: { model: 'nano_banana_pro', prompt: `Keyframe ${id}`, status: 'approved', outputFile: `keyframes/${id}.jpg` },
      video: { model: index === 0 || index === 4 ? 'veo_3.1' : 'veo_3.1_lite', durationSec: 8, spokenLanguage: index % 2 === 0 ? 'en' : 'none', prompt: `Video ${id}`, status: 'approved', outputFile: `raw_videos/${id}.mp4` },
    };
  });
  writeSyntheticWav(path.join(episodeDir, 'audio', 'S04_brother.wav'), 1.5);
  writeSyntheticWav(path.join(episodeDir, 'audio', 'S06_brother.wav'), 1.5);
  writeSyntheticWav(path.join(episodeDir, 'audio', 'custom.wav'), 1.0);

  const timeline = [
    { id: 'shot-1', label: 'Shot 1', captureId: 'S01', trimStartSec: 0, trimEndSec: 3, originalVolume: 1, camera: { startScale: 1, endScale: 1, originX: 50, originY: 50, punchIn: false } },
    { id: 'shot-2', label: 'Shot 2', captureId: 'S02', trimStartSec: 0, trimEndSec: 3, originalVolume: 1 },
    { id: 'shot-3', label: 'Shot 3', captureId: 'S03', trimStartSec: 0, trimEndSec: 3, originalVolume: 1 },
    {
      id: 'shot-4', label: 'Shot 4', captureId: 'S04', trimStartSec: 0, trimEndSec: 4, originalVolume: 0, playbackRate: 1.05,
      portraitOverride: { trimEndSec: 3.2 },
      tts: {
        voice: 'brother', mode: 'instruct2', instruct: '用语速轻快、阳光活泼、带点宠妹笑意的15岁少年语气说', seed: 42, tempo: 1.18,
        outputFile: 'audio/S04_brother.wav',
        clauses: [{ speak: '他问，这是什么？' }, { speak: "What's this，就是，这是什么！" }, { speak: 'this，就是这呀！' }],
      },
    },
    { id: 'shot-5', label: 'Shot 5', captureId: 'S05', trimStartSec: 0, trimEndSec: 3, originalVolume: 1 },
    {
      id: 'shot-6', label: 'Shot 6', captureId: 'S06', trimStartSec: 0, trimEndSec: 5, originalVolume: 0, playbackRate: 0.68,
      tts: {
        voice: 'brother', mode: 'instruct2', instruct: '用语速轻快、阳光活泼、带点宠妹笑意的15岁少年语气说', seed: 42, tempo: 1.28,
        outputFile: 'audio/S06_brother.wav',
        clauses: [{ speak: '你就回，It\'s my schoolbag！' }, { speak: "It's，就是它是！" }, { speak: 'my，就是我的！' }, { speak: 'schoolbag，就是书包呀！' }],
      },
    },
    { id: 'shot-7', label: 'Shot 7', captureId: 'S07', trimStartSec: 0, trimEndSec: 3, originalVolume: 1 },
    { id: 'shot-8a', label: 'Shot 8a', captureId: 'S08', trimStartSec: 0, trimEndSec: 2, originalVolume: 1 },
    { id: 'shot-8b', label: 'Shot 8b', captureId: 'S08', trimStartSec: 2, trimEndSec: 4, originalVolume: 1 },
  ];

  fs.writeFileSync(specPath, JSON.stringify({
    schemaVersion: '1.0',
    episodeId: 'sample-ep01',
    episodeTitle: 'Sample Episode 01',
    cover: { captureId: 'S05', headline: 'Sample Cover' },
    render: {
      landscape: { width: 1920, height: 1080 },
      portrait: { width: 1080, height: 1920 },
    },
    captures,
    timeline,
  }));
}
seedSyntheticWorkspace();
const outputNames = [
  'flow-keyframes.json',
  'flow-videos.json',
  'remotion-landscape.json',
  'remotion-portrait.json',
];

function readJson(file: string): unknown {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function fileSha256(file: string): string {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function loadSpec() {
  return EpisodeSpecSchema.parse(readJson(specPath));
}

function loadRegistry() {
  return AssetRegistrySchema.parse(readJson(assetsPath));
}

function lint(spec: ReturnType<typeof loadSpec>) {
  return validateEpisodeSpec(spec, {
    assetsRegistry: loadRegistry(), assetsDir, episodeDir, voicesPath, strictMedia: true,
  });
}

function copyApprovedEpisode(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(projectDir, '.episode-compiler-'));
  assert.equal(path.dirname(dir), path.resolve(projectDir));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  for (const folder of ['audio', 'keyframes', 'raw_videos']) {
    fs.cpSync(path.join(episodeDir, folder), path.join(dir, folder), { recursive: true });
  }
  const copyPath = path.join(dir, 'episode-spec.json');
  fs.copyFileSync(specPath, copyPath);
  return { dir, copyPath, outputDir: path.join(dir, 'generated') };
}

test('the approved episode compiles to four manifests and preserves both verified edits', (t) => {
  const { dir, copyPath, outputDir } = copyApprovedEpisode(t);
  const result = compileEpisode(copyPath, { assetsPath, voicesPath, strictMedia: true });
  assert.equal(result.valid, true, JSON.stringify(result.errors));
  assert.deepEqual(result.errors, []);
  for (const name of outputNames) {
    assert.ok(fs.statSync(path.join(outputDir, name)).isFile(), name);
  }

  const spec = loadSpec();
  const assetsRegistry = loadRegistry();
  const keyframes = readJson(path.join(outputDir, 'flow-keyframes.json')) as {
    episodeId: string;
    items: Array<{ captureId: string; referenceImages: string[]; assembledPrompt: string }>;
  };
  assert.equal(keyframes.episodeId, spec.episodeId);
  assert.deepEqual(keyframes.items.map((item) => item.captureId), spec.captures.map((item) => item.id));
  for (const item of keyframes.items) {
    assert.ok(item.referenceImages.every((file) => path.isAbsolute(file) && fs.statSync(file).isFile()));
    assert.ok(item.assembledPrompt.startsWith(assetsRegistry.globalStyle.imageStylePrefix));
    assert.ok(item.assembledPrompt.endsWith(assetsRegistry.globalStyle.imageStyleSuffix));
  }

  const videos = readJson(path.join(outputDir, 'flow-videos.json')) as ReturnType<typeof buildVideoQueue>;
  assert.equal(videos.episodeId, spec.episodeId);
  assert.deepEqual(videos.ready, []);
  assert.deepEqual(videos.blocked, []);
  assert.deepEqual(videos.completed.map(({ captureId }) => captureId), spec.captures.map(({ id }) => id));
  for (const item of videos.completed) {
    assert.equal(item.frameMode, 'start_only');
    assert.equal(item.startFrameImage, path.join(dir, 'keyframes', `${item.captureId}.jpg`));
    assert.equal(item.startFrameSha256, fileSha256(item.startFrameImage));
    assert.ok(!Object.hasOwn(item, 'endFrameImage'));
    assert.ok(!Object.hasOwn(item, 'endFrameSha256'));
    assert.ok(item.assembledPrompt.endsWith(assetsRegistry.globalStyle.videoStyleGuard));
  }

  const brotherEdits = new Map([
    ['shot-4', { tempo: 1.18, playbackRate: 1.05, lines: ['他问，这是什么？', "What's this，就是，这是什么！", 'this，就是这呀！'] }],
    ['shot-6', { tempo: 1.28, playbackRate: 0.68, lines: ["你就回，It's my schoolbag！", "It's，就是它是！", 'my，就是我的！', 'schoolbag，就是书包呀！'] }],
  ]);
  for (const target of ['landscape', 'portrait'] as const) {
    const job = readJson(path.join(outputDir, `remotion-${target}.json`)) as ReturnType<typeof buildRemotionJob>;
    const props = EnglishDramaPropsSchema.parse(job.props);
    assert.equal(job.jobId, `${spec.episodeId}-${target}`);
    assert.equal(job.outputFile, `${job.jobId}.mp4`);
    assert.equal(job.compositionId, target === 'portrait' ? 'EnglishDramaPortrait' : 'EnglishDrama');
    assert.equal(job.renderCover, true);
    assert.equal(job.codec, 'h264');
    assert.equal(props.shots.length, 9);
    assert.deepEqual(props.shots.slice(-2).map((shot) => [shot.id, path.basename(shot.videoSrc)]), [
      ['shot-8a', 'S08.mp4'], ['shot-8b', 'S08.mp4'],
    ]);
    for (const [shotId, edit] of brotherEdits) {
      const shot = props.shots.find(({ id }) => id === shotId)!;
      assert.equal(shot.playbackRate, edit.playbackRate);
      assert.equal(shot.tts?.tempo, edit.tempo);
      assert.deepEqual(shot.tts?.clauses.map(({ speak }) => speak), edit.lines);
    }
  }
});

test('validation-only mode leaves generated files untouched', (t) => {
  const { copyPath, outputDir } = copyApprovedEpisode(t);
  fs.mkdirSync(outputDir);
  const outputs = outputNames.map((name) => path.join(outputDir, name));
  for (const file of outputs) fs.writeFileSync(file, 'existing manifest');
  const timestamps = outputs.map((file) => fs.statSync(file).mtimeMs);
  const result = compileEpisode(copyPath, { assetsPath, voicesPath, validateOnly: true, strictMedia: true });
  assert.equal(result.valid, true);
  assert.deepEqual(result.outputFiles, []);
  assert.deepEqual(outputs.map((file) => fs.statSync(file).mtimeMs), timestamps);
  for (const file of outputs) assert.equal(fs.readFileSync(file, 'utf8'), 'existing manifest');
});

test('raw prompts reject forbidden terms as words or phrases, regardless of case', () => {
  const spec = structuredClone(loadSpec());
  spec.captures[0].keyframe.prompt += ' --ar 16:9';
  spec.captures[0].video.prompt += ' Pixar, 4K UHD';
  spec.captures[1].keyframe.prompt += ' --artist, pixarish';
  const issues = lint(spec).errors.filter(({ code }) => code === 'FORBIDDEN_PROMPT_TERM');
  assert.deepEqual(issues.map(({ path }) => path), [
    'captures[0].keyframe.prompt', 'captures[0].video.prompt', 'captures[0].video.prompt',
  ]);
});

test('unknown asset references tell the user how to register a new asset', () => {
  const spec = structuredClone(loadSpec());
  spec.captures[0].refAssets.push('char.teacher_li');
  const issue = lint(spec).errors.find(({ code }) => code === 'UNKNOWN_ASSET_REF');
  assert.ok(issue);
  assert.match(issue.message, /char\.teacher_li.*确认.*新增角色.*场景.*道具.*eng\/assets\/assets\.json/);
});

test('Veo 3.1 Lite accepts English speech and carries expected dialogue into the video queue', () => {
  const spec = structuredClone(loadSpec());
  Object.assign(spec.captures[0].video, {
    spokenLanguage: 'en', model: 'veo_3.1_lite', status: 'pending', expectedDialogue: "What's this?",
  });
  const parsed = EpisodeSpecSchema.parse(spec);
  const result = lint(parsed);
  assert.equal(result.valid, true);
  assert.deepEqual(result.errors, []);
  assert.ok(!result.warnings.some(({ code, path }) => code === 'MODEL_COST_WARNING' && path === 'captures[0].video.model'));

  const { ready, completed } = buildVideoQueue(parsed, loadRegistry(), episodeDir);
  const item = ready.find(({ captureId }) => captureId === spec.captures[0].id);
  assert.equal(item?.expectedDialogue, "What's this?");
  assert.equal(item?.spokenLanguage, 'en');
  assert.equal(item?.model, 'veo_3.1_lite');
  assert.ok(completed.some((queued) => !Object.hasOwn(queued, 'expectedDialogue')));
});

test('CosyVoice whisper instructions are forbidden', () => {
  const spec = structuredClone(loadSpec());
  spec.timeline.find(({ id }) => id === 'shot-4')!.tts!.instruct = '轻声耳语';
  assert.ok(lint(spec).errors.some(({ code }) => code === 'FORBIDDEN_WHISPER_INSTRUCT'));
});

test('the video queue requires both QA approval and a keyframe file', () => {
  const spec = structuredClone(loadSpec());
  spec.captures[0].keyframe.status = 'generated';
  const registry = loadRegistry();
  const queue = buildVideoQueue(spec, registry, episodeDir);
  assert.deepEqual(queue.ready, []);
  assert.equal(queue.completed.length, 7);
  assert.ok(!queue.completed.some(({ captureId }) => captureId === 'S01'));
  assert.deepEqual(queue.blocked.map(({ captureId }) => captureId), ['S01']);
  assert.match(queue.blocked[0].reason, /generated.*approved/);
  assert.ok(lint(spec).warnings.some(({ code }) => code === 'KEYFRAME_NOT_APPROVED_FOR_VIDEO'));

  const missing = buildVideoQueue(spec, registry, path.join(episodeDir, 'generated'));
  assert.equal(missing.ready.length, 0);
  assert.match(missing.blocked.find(({ captureId }) => captureId === 'S02')!.reason, /missing.*S02\.jpg/i);
});

test('the video queue resumes Lite submissions and blocks an archived non-Lite video with missing output', (t) => {
  const { dir } = copyApprovedEpisode(t);
  const spec = loadSpec();
  spec.captures[1].video.status = 'pending';
  spec.captures[2].video.status = 'rejected';
  spec.captures[3].video.status = 'generated';
  for (const capture of spec.captures.slice(4, 6)) {
    fs.unlinkSync(path.join(dir, capture.video.outputFile));
  }

  const { ready, completed, blocked } = buildVideoQueue(spec, loadRegistry(), dir);
  assert.deepEqual(completed.map(({ captureId }) => captureId), ['S01', 'S07', 'S08']);
  assert.deepEqual(ready.map(({ captureId, status }) => [captureId, status]), [
    ['S02', 'pending'], ['S03', 'rejected'], ['S04', 'generated'], ['S06', 'approved'],
  ]);
  for (const item of ready) assert.equal(item.startFrameSha256, fileSha256(item.startFrameImage));
  assert.deepEqual(blocked.map(({ captureId }) => captureId), ['S05']);
  assert.match(blocked[0].reason, /Flow video submissions must use omni_1\.2_flash or veo_3\.1_lite/);
});

test('non-Lite models are valid for approved legacy video and forbidden for active video', () => {
  const spec = loadSpec();
  const registry = loadRegistry();
  const { id, video } = spec.captures[0];
  assert.equal(video.model, 'veo_3.1');
  const approved = lint(spec);
  assert.equal(approved.valid, true);
  assert.ok(approved.warnings.some(({ code, path }) =>
    code === 'MODEL_COST_WARNING' && path === 'captures[0].video.model'));
  assert.ok(buildVideoQueue(spec, registry, episodeDir).completed.some(({ captureId }) => captureId === id));

  for (const status of ['pending', 'generated', 'rejected'] as const) {
    video.status = status;
    const validation = lint(spec);
    assert.equal(validation.valid, false);
    const issue = validation.errors.find(({ code }) => code === 'FORBIDDEN_NON_LITE_VIDEO_MODEL');
    assert.equal(issue?.path, 'captures[0].video.model');
    assert.match(issue.message, /Flow video submissions must use omni_1\.2_flash or veo_3\.1_lite/);
    assert.ok(!validation.warnings.some(({ code, path }) =>
      code === 'MODEL_COST_WARNING' && path === 'captures[0].video.model'));
    const queue = buildVideoQueue(spec, registry, episodeDir);
    assert.ok(![...queue.ready, ...queue.completed].some(({ captureId }) => captureId === id));
    assert.match(queue.blocked.find(({ captureId }) => captureId === id)!.reason, /omni_1\.2_flash or veo_3\.1_lite/);
  }
});

test('the compiler verifies an approved start frame SHA-256 case-insensitively', (t) => {
  const { dir, copyPath, outputDir } = copyApprovedEpisode(t);
  const spec = loadSpec();
  const { id, keyframe, video } = spec.captures[1];
  const file = path.join(dir, keyframe.outputFile);
  const expectedHash = fileSha256(file);
  keyframe.approvedSha256 = expectedHash.toUpperCase();
  video.status = 'pending';
  fs.writeFileSync(copyPath, JSON.stringify(spec));
  const options = { assetsPath, voicesPath, strictMedia: true };
  assert.equal(compileEpisode(copyPath, options).valid, true);
  const manifest = readJson(path.join(outputDir, 'flow-videos.json')) as ReturnType<typeof buildVideoQueue>;
  assert.equal(manifest.ready.find(({ captureId }) => captureId === id)?.startFrameSha256, expectedHash);

  fs.appendFileSync(file, 'changed after approval');
  const result = compileEpisode(copyPath, options);
  assert.equal(result.valid, false);
  assert.deepEqual(result.outputFiles, []);
  assert.ok(result.errors.some(({ code, path }) =>
    code === 'KEYFRAME_HASH_MISMATCH' && path === 'captures[1].keyframe.approvedSha256'));
  const queue = buildVideoQueue(spec, loadRegistry(), dir);
  assert.deepEqual(queue.ready, []);
  assert.match(queue.blocked.find(({ captureId }) => captureId === id)!.reason, /keyframe SHA-256/i);
});

test('omitting frameMode defaults to start_only', () => {
  const spec = loadSpec();
  const { frameMode: _frameMode, ...video } = spec.captures[0].video;
  assert.equal(EpisodeSpecSchema.parse({
    ...spec,
    captures: [{ ...spec.captures[0], video }],
  }).captures[0].video.frameMode, 'start_only');
});

test('start_end requires an end keyframe', () => {
  const spec = loadSpec();
  spec.captures[0].video.frameMode = 'start_end';

  const result = lint(EpisodeSpecSchema.parse(spec));
  assert.equal(result.valid, false);
  assert.ok(result.errors.some(({ code, path }) =>
    code === 'MISSING_END_KEYFRAME' && path === 'captures[0].endKeyframe'));
});

function loadStartEndSpec() {
  const spec = loadSpec();
  const capture = spec.captures[0];
  capture.video.model = 'veo_3.1_lite';
  capture.video.frameMode = 'start_end';
  capture.endKeyframe = {
    ...capture.keyframe,
    prompt: 'Xiaoyu beams as Leo hands her the blue balloon.',
    outputFile: 'keyframes/S01_end.jpg',
    status: 'pending',
  };
  return EpisodeSpecSchema.parse(spec);
}

test('start_end adds the styled end frame to the keyframe queue and lints its prompt', () => {
  const spec = loadStartEndSpec();
  const registry = loadRegistry();
  const { items } = buildKeyframeQueue(spec, registry, assetsDir, episodeDir);
  const [start, end] = items;
  assert.equal(start.captureId, 'S01');
  assert.equal(end.captureId, 'S01_end');
  assert.deepEqual(end.referenceImages, start.referenceImages);
  assert.equal(end.outputFile, path.join(episodeDir, 'keyframes', 'S01_end.jpg'));
  const { keyframe, endKeyframe } = spec.captures[0];
  assert.equal(end.assembledPrompt, start.assembledPrompt.replace(keyframe.prompt, endKeyframe!.prompt));

  endKeyframe!.prompt += ' --ar 16:9';
  assert.ok(lint(spec).errors.some(({ code, path }) =>
    code === 'FORBIDDEN_PROMPT_TERM' && path === 'captures[0].endKeyframe.prompt'));
});

test('start_end blocks until both frames are approved and on disk', (t) => {
  const spec = loadStartEndSpec();
  const { keyframe, endKeyframe } = spec.captures[0];
  assert.ok(endKeyframe);
  const registry = loadRegistry();
  const tempEpisodeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'episode-compiler-'));
  t.after(() => fs.rmSync(tempEpisodeDir, { recursive: true }));
  const startFrameImage = path.join(tempEpisodeDir, keyframe.outputFile);
  const endFrameImage = path.join(tempEpisodeDir, endKeyframe.outputFile);
  fs.mkdirSync(path.dirname(startFrameImage), { recursive: true });
  fs.copyFileSync(path.join(episodeDir, keyframe.outputFile), startFrameImage);
  const queue = () => buildVideoQueue(spec, registry, tempEpisodeDir);
  const validate = () => validateEpisodeSpec(spec, { assetsRegistry: registry, assetsDir, episodeDir: tempEpisodeDir, voicesPath });

  fs.copyFileSync(startFrameImage, endFrameImage);
  assert.equal(queue().ready.length, 0);
  assert.match(queue().blocked.find(({ captureId }) => captureId === 'S01')!.reason, /end keyframe.*pending.*approved/i);
  assert.ok(validate().warnings.some(({ code, path }) =>
    code === 'KEYFRAME_NOT_APPROVED_FOR_VIDEO' && path === 'captures[0].endKeyframe.status'));

  fs.unlinkSync(endFrameImage);
  endKeyframe.status = 'approved';
  assert.equal(queue().ready.length, 0);
  assert.match(queue().blocked.find(({ captureId }) => captureId === 'S01')!.reason, /missing end keyframe.*S01_end\.jpg/i);
  assert.ok(validate().warnings.some(({ code, path }) =>
    code === 'MISSING_KEYFRAME' && path === 'captures[0].endKeyframe.outputFile'));

  fs.copyFileSync(startFrameImage, endFrameImage);
  endKeyframe.approvedSha256 = fileSha256(endFrameImage);
  assert.ok(!validate().errors.some(({ code }) => code === 'KEYFRAME_HASH_MISMATCH'));
  const [ready] = queue().ready;
  assert.equal(ready.captureId, 'S01');
  assert.equal(ready.frameMode, 'start_end');
  assert.equal(ready.startFrameImage, startFrameImage);
  assert.equal(ready.startFrameSha256, fileSha256(startFrameImage));
  assert.equal(ready.endFrameImage, endFrameImage);
  assert.equal(ready.endFrameSha256, endKeyframe.approvedSha256);

  fs.mkdirSync(path.dirname(ready.outputFile), { recursive: true });
  fs.writeFileSync(ready.outputFile, 'approved video');
  assert.deepEqual(queue().ready, []);
  assert.deepEqual(queue().completed, [ready]);

  fs.appendFileSync(endFrameImage, 'changed after approval');
  assert.ok(validate().errors.some(({ code, path }) =>
    code === 'KEYFRAME_HASH_MISMATCH' && path === 'captures[0].endKeyframe.approvedSha256'));
  const changed = queue();
  assert.deepEqual(changed.ready, []);
  assert.deepEqual(changed.completed, []);
  assert.match(changed.blocked.find(({ captureId }) => captureId === 'S01')!.reason, /end keyframe SHA-256/i);
});

test('invalid trims and capture references are errors in the timeline and cover', () => {
  const spec = loadSpec();
  spec.timeline[0].trimEndSec = spec.timeline[0].trimStartSec;
  spec.timeline[1].captureId = 'S99';
  spec.cover.captureId = 'S98';
  const issues = lint(spec).errors;
  assert.ok(issues.some(({ code }) => code === 'INVALID_TRIM_RANGE'));
  assert.deepEqual(issues.filter(({ code }) => code === 'INVALID_CAPTURE_REF').map(({ path }) => path), [
    'timeline[1].captureId', 'cover.captureId',
  ]);
});

test('missing raw media becomes an error in strict media mode', () => {
  const spec = loadSpec();
  const options = { assetsRegistry: loadRegistry(), assetsDir, episodeDir: generatedDir, voicesPath };
  const normal = validateEpisodeSpec(spec, options);
  const strict = validateEpisodeSpec(spec, { ...options, strictMedia: true });
  assert.equal(normal.valid, true);
  assert.equal(normal.warnings.filter(({ code }) => code === 'MISSING_RAW_VIDEO').length, 8);
  assert.equal(strict.valid, false);
  assert.equal(strict.errors.filter(({ code }) => code === 'MISSING_RAW_VIDEO').length, 8);
});

test('strict media compile allows a first dub, while render-readiness requires its WAV', (t) => {
  const { dir, copyPath } = copyApprovedEpisode(t);
  const spec = loadSpec();
  const dubbed = spec.timeline.find((shot) => shot.tts)!;
  fs.unlinkSync(path.join(dir, dubbed.tts!.outputFile));
  const options = { assetsPath, voicesPath, strictMedia: true };
  const fresh = compileEpisode(copyPath, options);
  assert.equal(fresh.valid, true, JSON.stringify(fresh.errors));
  assert.ok(fresh.warnings.some(({ code }) => code === 'MISSING_TTS_AUDIO'));
  const readiness = compileEpisode(copyPath, { ...options, requireSyncedTts: true });
  assert.ok(readiness.errors.some(({ code }) => code === 'MISSING_TTS_AUDIO'));

  const manual = spec.timeline.find((shot) => !shot.tts)!;
  manual.voiceovers.push({ src: 'audio/missing-manual.wav', atSec: 0, volume: 1, playbackRate: 1 });
  fs.writeFileSync(copyPath, JSON.stringify(spec));
  assert.ok(compileEpisode(copyPath, options).errors.some(({ code }) => code === 'MISSING_VOICEOVER_AUDIO'));
});

test('recompile restores synced TTS in each edit and ignores stale sidecars', (t) => {
  const { dir, copyPath, outputDir } = copyApprovedEpisode(t);
  const spec = loadSpec();
  const shot = spec.timeline.find(({ tts }) => tts)!;
  shot.originalVolume = 1;
  shot.voiceovers = [];
  shot.subtitles = [];
  shot.portraitOverride = { trimStartSec: 0, trimEndSec: 1 };
  fs.writeFileSync(copyPath, JSON.stringify(spec));
  const options = { assetsPath, voicesPath, strictMedia: true };
  const compile = () => assert.equal(compileEpisode(copyPath, options).valid, true);
  const landscapePath = path.join(outputDir, 'remotion-landscape.json');
  const portraitPath = path.join(outputDir, 'remotion-portrait.json');
  const loadShot = (file: string) => {
    const job = readJson(file) as ReturnType<typeof buildRemotionJob>;
    return job.props.shots.find(({ id }) => id === shot.id)!;
  };
  compile();
  assert.deepEqual(loadShot(landscapePath).voiceovers, []);
  syncTtsForJobFile(landscapePath, {
    shotIds: [shot.id], syncMirrorJobs: [portraitPath], voicesPath,
    runCosyVoice: (manifestPath) => {
      const { items: [item] } = readJson(manifestPath) as {
        items: Array<{ segments: string[]; output: string; timing_output: string }>;
      };
      fs.copyFileSync(path.join(dir, shot.tts!.outputFile), item.output);
      fs.writeFileSync(item.timing_output, JSON.stringify(item.segments.map((text, index) => ({
        text, startSec: index / 5, endSec: (index + 1) / 5,
      }))));
    },
    postProcessAudio: (input, output) => fs.copyFileSync(input, output),
  });
  const synced = [landscapePath, portraitPath].map(loadShot);
  assert.equal(synced[0].originalVolume, 0);
  assert.equal(synced[0].voiceovers[0].src, path.join(dir, shot.tts!.outputFile));
  assert.equal(synced[0].subtitles.length, shot.tts!.clauses.length);
  assert.notEqual(synced[0].playbackRate, synced[1].playbackRate);
  compile();
  assert.deepEqual([landscapePath, portraitPath].map(loadShot), synced);

  shot.tts!.seed++;
  fs.writeFileSync(copyPath, JSON.stringify(spec));
  compile();
  assert.deepEqual(loadShot(landscapePath).voiceovers, []);
  assert.equal(loadShot(landscapePath).originalVolume, 1);
});

test('a partial portrait override preserves base camera settings and relinks local voiceovers', () => {
  const spec = loadSpec();
  spec.timeline[0].portraitOverride = { camera: { originX: 20 }, originalVolume: 0 };
  spec.timeline[0].voiceovers.push({ src: 'audio/custom.wav', atSec: 0, volume: 1, playbackRate: 1 });
  const parsed = EpisodeSpecSchema.parse(spec);
  const landscape = buildRemotionJob(parsed, episodeDir, 'landscape').props.shots[0];
  const portrait = buildRemotionJob(parsed, episodeDir, 'portrait').props.shots[0];
  assert.equal(landscape.originalVolume, 1);
  assert.equal(portrait.originalVolume, 0);
  assert.deepEqual(portrait.camera, { ...landscape.camera, originX: 20 });
  assert.equal(portrait.voiceovers[0].src, path.join(episodeDir, 'audio', 'custom.wav'));
  assert.deepEqual(portrait.sfx, landscape.sfx);
});

test('Flow reference image aliases share one slot while keeping their prompt anchors', (t) => {
  const { copyPath, outputDir } = copyApprovedEpisode(t);
  const spec = loadSpec();
  const registry = loadRegistry();
  const capture = spec.captures[0];
  const refs = ['char.leo', 'scene.courtyard', 'prop.schoolbag'];
  capture.refAssets = [...refs];
  fs.writeFileSync(copyPath, JSON.stringify(spec));
  assert.equal(compileEpisode(copyPath, { assetsPath, voicesPath, strictMedia: true }).valid, true);
  const { items } = readJson(path.join(outputDir, 'flow-keyframes.json')) as ReturnType<typeof buildKeyframeQueue>;
  const canonicalImage = path.resolve(assetsDir, registry.assets[refs[0]].referenceImages[0]);
  assert.deepEqual(items[0].referenceImages, [canonicalImage]);
  assert.deepEqual(items[0].assembledPrompt.split('\n\n').slice(2, -1), refs.map((ref) => registry.assets[ref].promptAnchor));

  capture.refAssets.push('char.xiaoyu', 'char.brother', 'style.2d_main');
  const referenceWarning = () => lint(spec).warnings.find(({ code, path }) =>
    code === 'TOO_MANY_REFERENCE_IMAGES' && path === 'captures[0].refAssets');
  assert.equal(referenceWarning(), undefined);
  capture.refAssets.push('style.2d_v2');
  assert.match(referenceWarning()!.message, /resolves to 5 reference images/);
});

test('long TTS clauses warn without blocking valid specs', () => {
  const spec = loadSpec();
  spec.timeline.find(({ id }) => id === 'shot-4')!.tts!.clauses[0].speak = '这是一段故意超过二十二个字的长句子用来测试分句提醒有没有生效！';
  const result = lint(spec);
  assert.equal(result.valid, true);
  assert.ok(result.warnings.some(({ code }) => code === 'TTS_CLAUSE_TOO_LONG'));
});

test('nano_banana_3 defaults thinking and resolution while preserving omitted nano_banana_pro fields', (t) => {
  const { copyPath, outputDir } = copyApprovedEpisode(t);
  const raw = readJson(copyPath) as ReturnType<typeof loadSpec>;

  // Capture 0: nano_banana_3 with omitted thinking/resolution -> defaults to medium / 1K
  raw.captures[0].keyframe = {
    ...raw.captures[0].keyframe,
    model: 'nano_banana_3',
  };
  // Capture 1: nano_banana_3 with explicit high / 2K
  raw.captures[1].keyframe = {
    ...raw.captures[1].keyframe,
    model: 'nano_banana_3',
    thinking: 'high',
    resolution: '2K',
  };
  // Capture 2 stays nano_banana_pro with omitted thinking/resolution

  const parsed = EpisodeSpecSchema.parse(raw);
  assert.equal(parsed.captures[0].keyframe.model, 'nano_banana_3');
  assert.equal(parsed.captures[1].keyframe.thinking, 'high');
  assert.equal(parsed.captures[1].keyframe.resolution, '2K');

  fs.writeFileSync(copyPath, JSON.stringify(raw));
  const result = compileEpisode(copyPath, { assetsPath, voicesPath, strictMedia: true });
  assert.equal(result.valid, true);

  const { items } = readJson(path.join(outputDir, 'flow-keyframes.json')) as ReturnType<typeof buildKeyframeQueue>;
  const item0 = items.find((item) => item.captureId === raw.captures[0].id)!;
  const item1 = items.find((item) => item.captureId === raw.captures[1].id)!;
  const item2 = items.find((item) => item.captureId === raw.captures[2].id)!;

  assert.equal(item0.model, 'nano_banana_3');
  assert.equal(item0.thinking, 'medium');
  assert.equal(item0.resolution, '1K');

  assert.equal(item1.model, 'nano_banana_3');
  assert.equal(item1.thinking, 'high');
  assert.equal(item1.resolution, '2K');

  assert.equal(item2.model, 'nano_banana_pro');
  assert.equal('thinking' in item2, false);
  assert.equal('resolution' in item2, false);
});

test('omni_1.2_flash passes validation without model errors or warnings and preserves resolution/durationSec in video queue', (t) => {
  const { dir } = copyApprovedEpisode(t);
  const spec = loadSpec();
  const target = spec.captures[0];
  target.video = {
    ...target.video,
    model: 'omni_1.2_flash',
    resolution: '360p',
    durationSec: 5,
    status: 'pending',
  };

  const validation = lint(spec);
  assert.equal(validation.valid, true);
  assert.equal(
    validation.warnings.some(({ code, path: issuePath }) =>
      code === 'MODEL_COST_WARNING' && issuePath === 'captures[0].video.model'),
    false,
  );

  const queue = buildVideoQueue(spec, loadRegistry(), dir);
  const readyItem = queue.ready.find(({ captureId }) => captureId === target.id);
  assert.ok(readyItem);
  assert.equal(readyItem.model, 'omni_1.2_flash');
  assert.equal(readyItem.resolution, '360p');
  assert.equal(readyItem.durationSec, 5);
});

test('omni_1.2_flash defaults omitted resolution to 360p while preserving explicit resolution and leaving veo_3.1_lite resolution omitted', (t) => {
  const { dir } = copyApprovedEpisode(t);
  const spec = loadSpec();
  const omniDefault = spec.captures[0];
  omniDefault.video = {
    ...omniDefault.video,
    model: 'omni_1.2_flash',
    status: 'pending',
  };
  delete omniDefault.video.resolution;

  const omni720 = spec.captures[1];
  omni720.video = {
    ...omni720.video,
    model: 'omni_1.2_flash',
    resolution: '720p',
    status: 'pending',
  };

  const veoLite = spec.captures[2];
  veoLite.video = {
    ...veoLite.video,
    model: 'veo_3.1_lite',
    status: 'pending',
  };
  delete veoLite.video.resolution;

  const queue = buildVideoQueue(spec, loadRegistry(), dir);
  const item0 = queue.ready.find(({ captureId }) => captureId === omniDefault.id)!;
  const item1 = queue.ready.find(({ captureId }) => captureId === omni720.id)!;
  const item2 = queue.ready.find(({ captureId }) => captureId === veoLite.id)!;

  assert.equal(item0.resolution, '360p');
  assert.equal(item1.resolution, '720p');
  assert.equal('resolution' in item2, false);
});

test('omni_1.2_flash supports start_end with both frames approved and on disk', (t) => {
  const { dir } = copyApprovedEpisode(t);
  const spec = loadSpec();
  const target = spec.captures[0];
  target.video = {
    ...target.video,
    model: 'omni_1.2_flash',
    frameMode: 'start_end',
    durationSec: 6,
    status: 'pending',
  };
  target.endKeyframe = {
    ...target.keyframe,
    prompt: 'Xiaoyu beams at the camera.',
    outputFile: 'keyframes/S01_end.jpg',
    status: 'pending',
  };

  const registry = loadRegistry();
  const startFrameImage = path.join(dir, target.keyframe.outputFile);
  const endFrameImage = path.join(dir, target.endKeyframe.outputFile);
  fs.copyFileSync(startFrameImage, endFrameImage);

  const blockedQueue = buildVideoQueue(spec, registry, dir);
  assert.match(blockedQueue.blocked.find(({ captureId }) => captureId === target.id)!.reason, /end keyframe.*pending.*approved/i);

  target.endKeyframe.status = 'approved';
  target.endKeyframe.approvedSha256 = fileSha256(endFrameImage);

  const readyQueue = buildVideoQueue(spec, registry, dir);
  const readyItem = readyQueue.ready.find(({ captureId }) => captureId === target.id)!;
  assert.equal(readyItem.model, 'omni_1.2_flash');
  assert.equal(readyItem.resolution, '360p');
  assert.equal(readyItem.frameMode, 'start_end');
  assert.equal(readyItem.startFrameImage, startFrameImage);
  assert.equal(readyItem.endFrameImage, endFrameImage);
  assert.equal(readyItem.endFrameSha256, target.endKeyframe.approvedSha256);
});

test('globalStyle imageStyleSuffix and videoStyleGuard are scene-agnostic without hardcoded courtyard', () => {
  const registry = loadRegistry();
  assert.doesNotMatch(registry.globalStyle.imageStyleSuffix, /courtyard/i);
  assert.doesNotMatch(registry.globalStyle.videoStyleGuard, /courtyard/i);
});

test('pre-flight prompt linter rejects backward references and text-bleed tokens', () => {
  const spec = structuredClone(loadSpec());
  spec.captures[0].keyframe.prompt = 'Xiaoyu stands in the same room as before, still holding #FFAA00 bag.';
  spec.captures[1].video.prompt = 'Continuing from shot 1 under 5600K light (Living Room) #f0a.';
  const result = lint(spec);
  assert.equal(result.valid, false);
  assert.deepEqual(
    result.errors
      .filter(({ code }) => code === 'PROMPT_BACKWARD_REFERENCE' || code === 'PROMPT_TEXT_BLEED_TOKEN')
      .map(({ code, path: issuePath }) => [code, issuePath]),
    [
      ['PROMPT_BACKWARD_REFERENCE', 'captures[0].keyframe.prompt'],
      ['PROMPT_BACKWARD_REFERENCE', 'captures[0].keyframe.prompt'],
      ['PROMPT_BACKWARD_REFERENCE', 'captures[0].keyframe.prompt'],
      ['PROMPT_TEXT_BLEED_TOKEN', 'captures[0].keyframe.prompt'],
      ['PROMPT_BACKWARD_REFERENCE', 'captures[1].video.prompt'],
      ['PROMPT_TEXT_BLEED_TOKEN', 'captures[1].video.prompt'],
      ['PROMPT_TEXT_BLEED_TOKEN', 'captures[1].video.prompt'],
      ['PROMPT_TEXT_BLEED_TOKEN', 'captures[1].video.prompt'],
    ],
  );
});

test('pre-flight prompt linter warns on em dashes and missing AUDIO blocks on pending videos', () => {
  const spec = structuredClone(loadSpec());
  // Approved legacy video without AUDIO: does not emit VIDEO_PROMPT_MISSING_AUDIO_BLOCK.
  assert.equal(lint(spec).warnings.some(({ code }) => code === 'VIDEO_PROMPT_MISSING_AUDIO_BLOCK'), false);

  spec.captures[1].keyframe.prompt = 'Xiaoyu smiles — 2K warm amber light.';
  spec.captures[1].video.status = 'pending';
  spec.captures[1].video.prompt = 'Xiaoyu waves at the 1K camera in warm amber light.';
  const missingAudio = lint(spec);
  assert.equal(missingAudio.valid, true);
  assert.ok(missingAudio.warnings.some(({ code, path: p }) => code === 'PROMPT_EM_DASH' && p === 'captures[1].keyframe.prompt'));
  assert.ok(missingAudio.warnings.some(({ code, path: p }) => code === 'VIDEO_PROMPT_MISSING_AUDIO_BLOCK' && p === 'captures[1].video.prompt'));
  assert.equal(missingAudio.errors.some(({ code }) => code === 'PROMPT_TEXT_BLEED_TOKEN'), false);

  spec.captures[1].video.prompt = [
    'Xiaoyu waves warmly in the sunlit room.',
    'AUDIO:',
    '  Dialogue: Xiaoyu says, "Hello!" - bright and cheerful.',
    '  Not heard: no background music, no singing.',
  ].join('\n');
  assert.equal(
    lint(spec).warnings.some(({ code, path: p }) => code === 'VIDEO_PROMPT_MISSING_AUDIO_BLOCK' && p === 'captures[1].video.prompt'),
    false,
  );
});

test('stateLedger validates capture references, blocks duplicates, and propagates into video queue', () => {
  const spec = structuredClone(loadSpec());
  const registry = loadRegistry();
  spec.stateLedger = [
    {
      subject: 'prop.schoolbag',
      captureId: 'S02',
      state: 'Closed with front buckles fastened, held in both hands.',
      mustAvoid: ['Do not duplicate the schoolbag'],
    },
    { subject: 'prop.schoolbag', captureId: 'S02', state: 'Duplicate entry.' },
    { subject: 'prop.other', captureId: 'S99', state: 'Unknown capture.' },
  ];
  const bad = lint(spec);
  assert.equal(bad.valid, false);
  assert.deepEqual(
    bad.errors
      .filter(({ code }) => code === 'INVALID_STATE_LEDGER_CAPTURE' || code === 'DUPLICATE_STATE_LEDGER_ENTRY')
      .map(({ code, path: issuePath }) => [code, issuePath]),
    [
      ['DUPLICATE_STATE_LEDGER_ENTRY', 'stateLedger[1]'],
      ['INVALID_STATE_LEDGER_CAPTURE', 'stateLedger[2].captureId'],
    ],
  );

  spec.stateLedger = [spec.stateLedger[0]];
  assert.equal(lint(spec).valid, true);
  const queue = buildVideoQueue(spec, registry, episodeDir);
  const s02 = queue.completed.find(({ captureId }) => captureId === 'S02') as { stateLedger?: unknown[] };
  const s01 = queue.completed.find(({ captureId }) => captureId === 'S01') as { stateLedger?: unknown[] };
  assert.deepEqual(s02.stateLedger, [{
    subject: 'prop.schoolbag',
    state: 'Closed with front buckles fastened, held in both hands.',
    mustAvoid: ['Do not duplicate the schoolbag'],
  }]);
  assert.equal(Object.hasOwn(s01, 'stateLedger'), false);
});

test('storyboard validates layout panel count and compiles contact-sheet prompt in keyframe queue', () => {
  const spec = structuredClone(loadSpec());
  const registry = loadRegistry();
  spec.stateLedger = [
    {
      subject: 'prop.schoolbag',
      captureId: 'S01',
      state: 'One teal-blue schoolbag held upright.',
      mustAvoid: ['Only one schoolbag in frame'],
    },
  ];
  spec.captures[0].storyboard = {
    layout: '3x1',
    panels: [
      { moment: '0s', framing: 'Medium shot', action: 'Xiaoyu lifts the bag.' },
      { moment: '4s', framing: 'Medium close-up', action: 'Xiaoyu smiles.' },
    ],
  };
  const bad = lint(spec);
  assert.equal(bad.valid, false);
  assert.ok(bad.errors.some(({ code, path: p }) => code === 'STORYBOARD_PANEL_COUNT_MISMATCH' && p === 'captures[0].storyboard.panels'));

  spec.captures[0].storyboard = {
    layout: '2x1',
    outputFile: 'keyframes/S01_board.jpg',
    panels: [
      { moment: '0s', framing: 'Medium shot', action: 'Xiaoyu holds one teal-blue schoolbag.', mustAvoid: ['Do not add extra bags'] },
      { moment: '4s', framing: 'Medium close-up', action: 'Xiaoyu tilts her head with a warm smile.' },
    ],
  };
  assert.equal(lint(spec).valid, true);
  const { items } = buildKeyframeQueue(spec, registry, assetsDir, episodeDir);
  const s01 = items[0] as { storyboardLayout?: string; storyboardPrompt?: string; storyboardOutputFile?: string };
  assert.equal(s01.storyboardLayout, '2x1');
  assert.equal(s01.storyboardOutputFile, path.join(episodeDir, 'keyframes', 'S01_board.jpg'));
  assert.match(s01.storyboardPrompt ?? '', /2x1 storyboard contact sheet/);
  assert.match(s01.storyboardPrompt ?? '', /CONTINUITY STATE:/);
  assert.match(s01.storyboardPrompt ?? '', /Only one schoolbag in frame/);
  assert.match(s01.storyboardPrompt ?? '', /PANEL A - LEFT:/);
  assert.match(s01.storyboardPrompt ?? '', /PANEL B - RIGHT:/);
  assert.match(s01.storyboardPrompt ?? '', /Do not add extra bags/);
  assert.equal(Object.hasOwn(items[1], 'storyboardPrompt'), false);
});

test('buildVideoQueue does not duplicate videoStyleGuard when already present in video.prompt', () => {
  const spec = loadSpec();
  const registry = loadRegistry();
  const guard = registry.globalStyle.videoStyleGuard.trim();
  spec.captures[1].video.status = 'pending';
  spec.captures[1].video.prompt = `${guard}\n\nCAMERA: 2D eye-level medium shot.`;
  const queue = buildVideoQueue(spec, registry, episodeDir);
  const item = queue.ready.find(({ captureId }) => captureId === spec.captures[1].id);
  assert.ok(item);
  assert.equal(item.assembledPrompt.split(guard).length - 1, 1);
});

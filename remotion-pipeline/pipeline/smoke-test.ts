import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT, runPipeline } from './render';

function assertValidMp4(filePath: string) {
  assert.ok(fs.existsSync(filePath), `Expected MP4 file to exist: ${filePath}`);
  const stat = fs.statSync(filePath);
  assert.ok(
    stat.size > 10 * 1024,
    `Expected MP4 size > 10KB, got ${stat.size} bytes (${filePath})`,
  );

  const header = Buffer.alloc(16);
  const fd = fs.openSync(filePath, 'r');
  try {
    fs.readSync(fd, header, 0, 16, 0);
  } finally {
    fs.closeSync(fd);
  }
  const boxType = header.subarray(4, 8).toString('ascii');
  assert.equal(
    boxType,
    'ftyp',
    `Expected valid MP4 'ftyp' header box, got '${boxType}' in ${filePath}`,
  );
}

function assertValidPng(filePath: string) {
  assert.ok(fs.existsSync(filePath), `Expected PNG file to exist: ${filePath}`);
  const stat = fs.statSync(filePath);
  assert.ok(
    stat.size > 5 * 1024,
    `Expected PNG size > 5KB, got ${stat.size} bytes (${filePath})`,
  );

  const header = Buffer.alloc(8);
  const fd = fs.openSync(filePath, 'r');
  try {
    fs.readSync(fd, header, 0, 8, 0);
  } finally {
    fs.closeSync(fd);
  }
  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.ok(
    header.equals(pngSig),
    `Expected valid PNG signature in ${filePath}`,
  );
}

async function main() {
  const outDir = path.join(PROJECT_ROOT, 'out', 'smoke-test');
  const jobsDir = path.join(PROJECT_ROOT, 'jobs');

  console.log('=== Remotion Pipeline Smoke Test ===');
  const report = await runPipeline({
    batchPath: jobsDir,
    outDir,
    renderStillCover: true,
  });

  assert.equal(report.failed, 0, `Expected 0 failed jobs, got ${report.failed}`);
  assert.ok(
    report.succeeded >= 2,
    `Expected at least 2 succeeded jobs, got ${report.succeeded}`,
  );

  for (const item of report.results) {
    assert.equal(item.status, 'success', `Job ${item.jobId} failed: ${item.error}`);
    assert.ok(item.outputPath, `Missing outputPath for ${item.jobId}`);
    assert.ok(item.coverPath, `Missing coverPath for ${item.jobId}`);
    assertValidMp4(item.outputPath);
    assertValidPng(item.coverPath);
    console.log(
      `[PASS] ${item.jobId}: ${item.width}x${item.height} @ ${item.fps}fps, ${item.durationSec}s, ${(
        (item.fileSizeBytes || 0) / 1024
      ).toFixed(1)} KB`,
    );
  }

  const reportPath = path.join(outDir, 'render-report.json');
  assert.ok(fs.existsSync(reportPath), 'Expected render-report.json to exist');

  console.log('\n=== ALL SMOKE TESTS PASSED ===');
}

main().catch((err) => {
  console.error('\n[FAIL] Smoke test failed:', err);
  process.exitCode = 1;
});

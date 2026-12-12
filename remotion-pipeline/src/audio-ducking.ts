import type { ComputedDramaSegment, EnglishDramaProps } from './drama-schema';

interface SpeechInterval {
  startFrame: number;
  endFrame: number;
}

export function extractSpeechIntervals(segments: ComputedDramaSegment[], fps: number): SpeechInterval[] {
  const intervals: SpeechInterval[] = [];
  for (const { from, durationInFrames, shot } of segments) {
    const durationSec = durationInFrames / fps;
    const hasVoiceover = shot.voiceovers.length > 0;

    function addInterval(startSec: number, endSec: number) {
      const start = Math.max(0, startSec);
      const end = Math.min(durationSec, endSec);
      if (start >= end) return;
      intervals.push({
        startFrame: from + Math.min(durationInFrames - 1, Math.round(start * fps)),
        endFrame: from + Math.min(durationInFrames - 1, Math.round(end * fps)),
      });
    }

    for (const sub of shot.subtitles) {
      if (hasVoiceover || (shot.originalVolume > 0 && sub.mode !== 'banner')) {
        addInterval(sub.startSec, sub.endSec);
      }
    }
    if (hasVoiceover) {
      const start = Math.min(...shot.voiceovers.map(({ atSec }) => atSec));
      const end = shot.subtitles.length > 0
        ? Math.max(...shot.subtitles.map(({ endSec }) => endSec))
        : durationSec;
      addInterval(start, end);
    }
  }

  intervals.sort((a, b) => a.startFrame - b.startFrame);
  const merged: SpeechInterval[] = [];
  for (const interval of intervals) {
    const previous = merged.at(-1);
    if (previous && interval.startFrame <= previous.endFrame + 2) {
      previous.endFrame = Math.max(previous.endFrame, interval.endFrame);
    } else {
      merged.push(interval);
    }
  }
  return merged;
}

export function computeBgmDuckingMultiplier(
  frame: number,
  fps: number,
  intervals: readonly SpeechInterval[],
  config: NonNullable<EnglishDramaProps['bgmDucking']>,
): number {
  if (!config.enabled || intervals.length === 0) return 1;

  const { duckedRatio, attackSec, releaseSec } = config;
  const attackFrames = attackSec * fps;
  const releaseFrames = releaseSec * fps;
  let multiplier = 1;

  for (const { startFrame, endFrame } of intervals) {
    if (frame >= startFrame && frame <= endFrame) return duckedRatio;

    const distance = frame < startFrame
      ? (startFrame - frame) / attackFrames
      : (frame - endFrame) / releaseFrames;
    if (distance >= 1) continue;

    const eased = distance * distance * (3 - 2 * distance);
    multiplier = Math.min(multiplier, duckedRatio + (1 - duckedRatio) * eased);
  }
  return multiplier;
}

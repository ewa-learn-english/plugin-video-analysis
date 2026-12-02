import { DEFAULT_MAX_FRAMES } from './constants.js';

const distributeUniformTimes = (fromSeconds, toSeconds, count) => {
  if (count <= 0) {
    return [];
  }

  if (count === 1) {
    return [fromSeconds];
  }

  const step = (toSeconds - fromSeconds) / (count - 1);
  return Array.from(
    { length: count },
    (_value, index) => (index === count - 1 ? toSeconds : fromSeconds + step * index),
  );
};

export const planUniformSampleTimes = ({
  coverRange = false,
  durationSeconds,
  fps,
  fromSeconds = 0,
  intervalSeconds,
  maxFrames = DEFAULT_MAX_FRAMES,
  toSeconds = durationSeconds,
}) => {
  if (maxFrames <= 0 || toSeconds === undefined || toSeconds <= fromSeconds) {
    return [];
  }

  if (intervalSeconds === undefined && fps === undefined) {
    const frameCount = coverRange
      ? maxFrames
      : Math.min(maxFrames, Math.max(2, Math.ceil(toSeconds - fromSeconds) + 1));
    return distributeUniformTimes(fromSeconds, toSeconds, frameCount);
  }

  const step = intervalSeconds ?? 1 / fps;
  if (!Number.isFinite(step) || step <= 0) {
    return [];
  }

  const plannedCount = Math.floor((toSeconds - fromSeconds + 1e-9) / step) + 1;
  if (coverRange && plannedCount > maxFrames) {
    return distributeUniformTimes(fromSeconds, toSeconds, maxFrames);
  }

  const count = Math.min(plannedCount, maxFrames);
  return Array.from(
    { length: count },
    (_value, index) => Math.min(toSeconds, fromSeconds + step * index),
  );
};

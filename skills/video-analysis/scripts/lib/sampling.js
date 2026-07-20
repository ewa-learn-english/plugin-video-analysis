import { DEFAULT_MAX_FRAMES } from './constants.js';

export const planUniformSampleTimes = ({
  durationSeconds,
  fps,
  fromSeconds = 0,
  intervalSeconds,
  maxFrames = DEFAULT_MAX_FRAMES,
  toSeconds = durationSeconds,
}) => {
  if (maxFrames <= 0 || toSeconds <= fromSeconds) {
    return [];
  }

  if (intervalSeconds === undefined && fps === undefined) {
    if (maxFrames === 1) {
      return [fromSeconds];
    }

    const frameCount = Math.min(
      maxFrames,
      Math.max(2, Math.ceil(toSeconds - fromSeconds) + 1),
    );
    const step = (toSeconds - fromSeconds) / (frameCount - 1);
    return Array.from({ length: frameCount }, (_value, index) => fromSeconds + step * index);
  }

  const step = intervalSeconds ?? 1 / (fps ?? 1);
  const times = [];
  for (let timeSeconds = fromSeconds; timeSeconds <= toSeconds + 1e-9; timeSeconds += step) {
    times.push(timeSeconds);
    if (times.length >= maxFrames) {
      break;
    }
  }

  return times;
};

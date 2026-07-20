import {
  DEFAULT_PIXEL_DIFF_THRESHOLD,
  DEFAULT_ROI,
  PERCENT_SCALE,
} from './constants.js';

const getRoiStartRow = (height, roi) => {
  const topPercent = PERCENT_SCALE - roi.percent;
  return Math.max(0, Math.min(height, Math.floor((height * topPercent) / PERCENT_SCALE)));
};

const toPercent = (count, total) => (total === 0 ? 0 : (count / total) * PERCENT_SCALE);

const countChangedPixels = (input) => {
  let changed = 0;
  let roiChanged = 0;
  let roiDelta = 0;
  let roiTotal = 0;
  let totalDelta = 0;

  for (let offset = 0; offset < input.current.length; offset += 1) {
    const delta = Math.abs((input.current[offset] ?? 0) - (input.previous[offset] ?? 0));
    const row = Math.floor(offset / input.width);
    changed += delta > input.threshold ? 1 : 0;
    totalDelta += delta;
    if (row >= input.roiStartRow && row < input.height) {
      roiChanged += delta > input.threshold ? 1 : 0;
      roiDelta += delta;
      roiTotal += 1;
    }
  }

  return {
    changed,
    roiChanged,
    roiDelta,
    roiTotal,
    total: input.current.length,
    totalDelta,
  };
};

export const computeVideoRawFrameDiff = ({
  current,
  height,
  previous,
  roi = DEFAULT_ROI,
  threshold = DEFAULT_PIXEL_DIFF_THRESHOLD,
  width,
}) => {
  const roiStartRow = getRoiStartRow(height, roi);
  const result = countChangedPixels({
    current,
    height,
    previous,
    roiStartRow,
    threshold,
    width,
  });
  const changedPct = toPercent(result.changed, result.total);
  const roiChangedPct = toPercent(result.roiChanged, result.roiTotal);

  return {
    changedPct,
    meanDelta: result.totalDelta / result.total,
    roiChangedPct,
    roiMeanDelta: result.roiTotal === 0 ? 0 : result.roiDelta / result.roiTotal,
    samePct: PERCENT_SCALE - changedPct,
  };
};

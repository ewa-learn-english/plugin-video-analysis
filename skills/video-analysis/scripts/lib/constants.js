export const TIME_DECIMAL_PLACES = 3;
export const MS_PER_SECOND = 1000;
export const SECONDS_PER_MINUTE = 60;
export const SECONDS_PER_HOUR = SECONDS_PER_MINUTE * SECONDS_PER_MINUTE;
export const PERCENT_SCALE = 100;

export const DEFAULT_WIDTH = 1024;
export const DEFAULT_MAX_FRAMES = 30;
export const DEFAULT_STRIP_COLUMNS = 5;
export const DEFAULT_STRIP_ROWS = 3;
export const DEFAULT_OVERVIEW_STRIP_COUNT = 3;
export const DEFAULT_PIXEL_DIFF_THRESHOLD = 8;
export const DEFAULT_CHANGED_THRESHOLD = 0.5;
export const DEFAULT_ROI_CHANGED_THRESHOLD = 0.75;
export const DEFAULT_BURST_NEIGHBORHOOD = 3;
export const DEFAULT_HEARTBEAT_SECONDS = 1;
export const DEFAULT_OVERVIEW_FPS = 8;
export const DEFAULT_MOTION_STRIP_FPS = 10;
export const DEFAULT_ROI_PERCENT = 55;
export const DEFAULT_DIFF_WIDTH = 160;
export const DEFAULT_FRAME_FPS = 1;
export const DEFAULT_TILE_WIDTH = 320;

export const DEFAULT_ROI = {
  kind: 'bottom-percent',
  percent: DEFAULT_ROI_PERCENT,
};

export const DEFAULT_DIFF_THRESHOLDS = {
  changedThreshold: DEFAULT_CHANGED_THRESHOLD,
  heartbeatSeconds: DEFAULT_HEARTBEAT_SECONDS,
  pixelDiffThreshold: DEFAULT_PIXEL_DIFF_THRESHOLD,
  roiChangedThreshold: DEFAULT_ROI_CHANGED_THRESHOLD,
};

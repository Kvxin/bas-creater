/** 音量范围（dB） */
export const VOLUME_DB_MIN = -60;
export const VOLUME_DB_MAX = 20;

/** 波形显示参数 */
export const BAR_WIDTH = 1;
export const BAR_GAP = 1;
export const BAR_STEP = BAR_WIDTH + BAR_GAP; // 2px
export const WAVEFORM_VIEWS = ["frequency", "classic", "spectrogram"] as const;
export type WaveformView = typeof WAVEFORM_VIEWS[number];
export function isWaveformView(value: unknown): value is WaveformView {
  return WAVEFORM_VIEWS.some(view => view === value);
}
export const WAVEFORM_BAR_EXPONENT = 1.5;
export const MIN_DISPLAY_DB = -40;

/** 音量线参数 */
export const VOLUME_STEP = 0.1; // dB 步进
export const SLIDER_CURVE_EXPONENT = 2;
export const HIT_AREA_HEIGHT_PX = 14;
export const TOOLTIP_OFFSET_PX = 10;

/** 波形缓存默认桶大小 */
export const DEFAULT_WAVEFORM_BUCKET_SIZE = 128;

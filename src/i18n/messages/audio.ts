/**
 * Namespace: audio
 * ---------------------------------------------------------------------------
 * Audio editing widgets: the waveform / volume line overlays of an audio clip
 * and any audio error text that reaches the user.
 *
 * Audit result (see the pre-migration scan):
 *   AudioVolumeLine.vue : '拖动调整片段音量' (title of the draggable hit area)
 *   AudioWaveform.vue   : code comments and dev `console.*` output only — the
 *                         decode failure path is swallowed silently, so there is
 *                         no user visible string to translate.
 *   utils/audio/*       : audio-engine.ts / waveform-cache.ts / audio-cover.ts
 *                         throw nothing that is displayed (audio-cover.ts even
 *                         absorbs its own failure) — nothing to translate.
 */
const zhCN = {
  /** Tooltip of the draggable volume line over an audio clip. */
  volumeDrag: '拖动调整片段音量',
  scrub: '音频擦洗试听 ({shortcut})',
  playAround: '播放头周边试播 ({shortcut})',
  timing: '时间轴对轨',
  start: '起点 (ms)',
  length: '时长 (ms)',
  offset: '源偏移 (ms)',
  reset: '重置裁剪',
  align: '对齐播放头',
  view: '波形视图：{mode}',
  frequency: '频谱着色',
  classic: '经典',
  spectrogram: '频谱图',
}

const en: typeof zhCN = {
  volumeDrag: 'Drag to adjust clip volume',
  scrub: 'Audio scrubbing ({shortcut})',
  playAround: 'Play around playhead ({shortcut})',
  timing: 'Clip timing',
  start: 'Start (ms)',
  length: 'Duration (ms)',
  offset: 'Source in (ms)',
  reset: 'Reset trim',
  align: 'To playhead',
  view: 'Waveform view: {mode}',
  frequency: 'Frequency bands',
  classic: 'Classic',
  spectrogram: 'Spectrogram',
}

const ja: typeof zhCN = {
  volumeDrag: 'ドラッグしてクリップの音量を調整',
  scrub: '音声スクラブ ({shortcut})',
  playAround: '再生ヘッドの前後を再生 ({shortcut})',
  timing: 'タイミング調整',
  start: '開始位置 (ms)',
  length: '長さ (ms)',
  offset: 'ソース開始 (ms)',
  reset: 'トリムをリセット',
  align: 'ヘッドに揃える',
  view: '波形表示：{mode}',
  frequency: '周波数帯別',
  classic: 'クラシック',
  spectrogram: 'スペクトログラム',
}

export default { 'zh-CN': zhCN, en, ja }

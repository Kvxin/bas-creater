export const DEFAULT_STEP_DELAY_MS = 600;
export const DEFAULT_END_HOLD_MS = 800;
export const DEFAULT_WEB_SLOW_MO_MS = 250;

export interface E2EPacingConfig {
  /** 关键步骤之间的展示停顿（ms），由 E2E_STEP_DELAY_MS 控制，默认 600ms，设为 0 可关闭全部默认停顿 */
  stepDelayMs: number;
  /** 用例结束关窗前的画面停留（ms），由 E2E_END_HOLD_MS 控制 */
  endHoldMs: number;
  /** Playwright 原子交互节拍（ms），由 E2E_SLOW_MO 控制 */
  webSlowMoMs: number;
}

function parseNonNegativeMs(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return Math.round(parsed);
}

/**
 * 解析 E2E 录像回放节拍配置（纯函数，Web / Tauri 双端共用）。
 * - 默认开启温和节奏（stepDelayMs=600, endHoldMs=800, webSlowMoMs=250），确保 CI 录像肉眼清晰可读；
 * - 设置 `E2E_STEP_DELAY_MS=0` 作为总开关，未单独指定其余项时一键切换为全速模式。
 */
export function resolveE2EPacing(env: NodeJS.ProcessEnv = process.env): E2EPacingConfig {
  const stepDelayMs = parseNonNegativeMs(env.E2E_STEP_DELAY_MS, DEFAULT_STEP_DELAY_MS);
  const defaultEndHold = stepDelayMs === 0 ? 0 : Math.max(DEFAULT_END_HOLD_MS, stepDelayMs);
  const defaultWebSlowMo = stepDelayMs === 0 ? 0 : Math.min(DEFAULT_WEB_SLOW_MO_MS, stepDelayMs);

  return {
    stepDelayMs,
    endHoldMs: parseNonNegativeMs(env.E2E_END_HOLD_MS, defaultEndHold),
    webSlowMoMs: parseNonNegativeMs(env.E2E_SLOW_MO, defaultWebSlowMo)
  };
}

/** 在关键界面状态间停顿，避免录像画面一闪而过。 */
export async function pauseForVideo(ms?: number, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const delay = ms ?? resolveE2EPacing(env).stepDelayMs;
  if (delay <= 0) return;
  await new Promise<void>((resolve) => setTimeout(resolve, delay));
}

/** 在用例结束关窗前保留最终画面。 */
export async function holdEndFrame(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const delay = resolveE2EPacing(env).endHoldMs;
  if (delay <= 0) return;
  await new Promise<void>((resolve) => setTimeout(resolve, delay));
}

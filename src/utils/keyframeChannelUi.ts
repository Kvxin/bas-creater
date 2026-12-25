import { resolveEasingBadge } from "@/core/easing";
import {
  getChannelLabelKeyForClip,
  getChannelLabelKeyForTrack,
  getKeyframeChannelSpec,
  type KeyframeChannelAccent
} from "@/core/keyframeChannels";
import type {
  KeyframeChannelId,
  KeyframeInterpolation,
  PropertyKeyframeChannelId,
  TimelineClip,
  TimelineTrack
} from "@/types/timeline";

const ACCENT_DOT_CLASSES: Record<KeyframeChannelAccent, string> = {
  sky: "bg-sky-400",
  emerald: "bg-emerald-400",
  amber: "bg-amber-400",
  violet: "bg-violet-400",
  pink: "bg-pink-400",
  primary: "bg-primary"
};

const ACCENT_DIAMOND_CLASSES: Record<KeyframeChannelAccent, string> = {
  sky: "border-sky-400 bg-sky-400",
  emerald: "border-emerald-400 bg-emerald-400",
  amber: "border-amber-400 bg-amber-400",
  violet: "border-violet-400 bg-violet-400",
  pink: "border-pink-400 bg-pink-400",
  primary: "border-primary bg-primary"
};

export const getChannelDotClass = (channel: KeyframeChannelId): string =>
  ACCENT_DOT_CLASSES[getKeyframeChannelSpec(channel).accent];

export const getChannelDiamondClass = (channel: PropertyKeyframeChannelId): string =>
  ACCENT_DIAMOND_CLASSES[getKeyframeChannelSpec(channel).accent];

/**
 * 将抽象通道注册表或适配器返回的 `labelKey` 翻译为本地化文案。
 * 使用静态 `t("...")` 字面量以确保 `tests/agent-guards.test.ts` 的静态 i18n 校验覆盖所有文案。
 */
export const translateChannelLabelKey = (labelKey: string, t: (key: string) => string): string => {
  switch (labelKey) {
    case "timeline.channels.position":
      return t("timeline.channels.position");
    case "timeline.channels.scale":
      return t("timeline.channels.scale");
    case "timeline.channels.cameraFov":
      return t("timeline.channels.cameraFov");
    case "timeline.channels.rotation":
      return t("timeline.channels.rotation");
    case "timeline.channels.opacity":
      return t("timeline.channels.opacity");
    case "timeline.channels.style":
      return t("timeline.channels.style");
    case "timeline.channels.effects":
      return t("timeline.channels.effects");
    default:
      return t("timeline.channels.position");
  }
};

export const getTrackChannelLabel = (
  track: TimelineTrack,
  channel: KeyframeChannelId,
  t: (key: string) => string
): string => translateChannelLabelKey(getChannelLabelKeyForTrack(track, channel), t);

export const getClipChannelLabel = (
  clip: TimelineClip,
  channel: KeyframeChannelId,
  t: (key: string) => string
): string => translateChannelLabelKey(getChannelLabelKeyForClip(clip, channel), t);

export const formatEasingBadge = (
  interpolation: KeyframeInterpolation | undefined,
  easing: string | undefined,
  t: (key: string) => string
): string => {
  const badge = resolveEasingBadge(interpolation, easing);
  switch (badge.kind) {
    case "none":
      return "";
    case "preset":
      return badge.label;
    case "step":
      return t("properties.animation.easingBadgeStep");
    case "steps":
      return t("properties.animation.easingBadgeSteps");
    case "custom":
      return t("properties.animation.easingBadgeCustom");
  }
};

import type { Component } from "vue";
import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignHorizontalSpaceBetween,
  AlignStartHorizontal,
  AlignStartVertical,
  AlignVerticalSpaceBetween
} from "lucide-vue-next";
import type { CanvasAlignAction, CanvasAlignTarget } from "@/core/canvasAlign";

export interface CanvasAlignButtonSpec {
  action: CanvasAlignAction;
  icon: Component;
  labelKey: string;
}

export const CANVAS_ALIGN_BUTTONS: readonly CanvasAlignButtonSpec[] = [
  { action: "align-left", icon: AlignStartVertical, labelKey: "properties.align.left" },
  { action: "align-center-x", icon: AlignCenterVertical, labelKey: "properties.align.centerX" },
  { action: "align-right", icon: AlignEndVertical, labelKey: "properties.align.right" },
  { action: "align-top", icon: AlignStartHorizontal, labelKey: "properties.align.top" },
  { action: "align-center-y", icon: AlignCenterHorizontal, labelKey: "properties.align.centerY" },
  { action: "align-bottom", icon: AlignEndHorizontal, labelKey: "properties.align.bottom" }
];

export const CANVAS_DISTRIBUTE_BUTTONS: readonly CanvasAlignButtonSpec[] = [
  { action: "distribute-x", icon: AlignHorizontalSpaceBetween, labelKey: "properties.align.distributeX" },
  { action: "distribute-y", icon: AlignVerticalSpaceBetween, labelKey: "properties.align.distributeY" }
];

export const CANVAS_ALIGN_TARGET_OPTIONS: ReadonlyArray<{ value: CanvasAlignTarget; labelKey: string }> = [
  { value: "selection", labelKey: "properties.align.targetSelection" },
  { value: "canvas", labelKey: "properties.align.targetCanvas" }
];

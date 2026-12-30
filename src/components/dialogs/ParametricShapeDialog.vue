<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref } from "vue";
import { useI18n } from "vue-i18n";
import { Blend, Shapes } from "lucide-vue-next";
import { Button } from "@/components/ui/button";
import ColorPicker from "@/components/ui/color-picker/ColorPicker.vue";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useParametricShapesStore } from "@/stores/parametricShapes";
import { useTimelineStore } from "@/stores/timeline";
import {
  buildParametricShapePath,
  buildScreenCutoutMaskPath,
  invertPathDanmuToCutoutMask,
  type ParametricShapeSpec,
  type MaskOptions
} from "@/core/parametricShapes";
import { compileDanmuDefinition } from "@/core/compiler";
import { normalizeColor } from "@/core/danmuDefaults";
import ShapeParameter from "./ShapeParameter.vue";

const { t } = useI18n();
const store = useParametricShapesStore();
const timeline = useTimelineStore();
const canvas = computed(() => timeline.projectCanvas);
const screenHeight = computed(() => (100 * canvas.value.height) / canvas.value.width);
const tab = ref(store.request?.invert ? "mask" : "shape");
const isMask = computed(() => tab.value === "mask");
const shapes = ["roundedRect", "polygonStar", "ringSector", "speechBubble", "parametricArrow", "cornerFrame"] as const;
const holes = ["circle", "ellipse", "roundedRect", "star", "letterbox", "margins"] as const;
const shape = ref<ParametricShapeSpec["kind"]>("roundedRect");
const hole = ref<MaskOptions["kind"] | "invert">(store.request?.invert ? "invert" : "circle");
const side = ref<"top" | "right" | "bottom" | "left">("bottom");
const pannable = ref(!store.request?.invert);
const ratios = { "2.35:1": 2.35, "2.39:1": 2.39, "4:3": 4 / 3, "1:1": 1 };
const ratio = ref<keyof typeof ratios>("2.35:1");
const individual = ref(false);
const star = ref(true);
const hollow = ref(true);
const bidirectional = ref(false);
const crosshair = ref(false);
const p = reactive({
  width: 120,
  height: 64,
  radius: 12,
  tl: 12,
  tr: 12,
  br: 12,
  bl: 12,
  sides: 5,
  innerRatio: 0.45,
  rotation: -90,
  ringRatio: 0.7,
  start: -90,
  sweep: 360,
  tailOffset: 0.4,
  tailWidth: 22,
  tailLength: 18,
  shaft: 0.4,
  head: 0.25,
  arm: 0.6,
  thickness: 4,
  cx: 50,
  cy: 50,
  holeWidth: 24,
  holeHeight: 42,
  maskRadius: 3,
  top: 10,
  right: 5,
  bottom: 10,
  left: 5
});
const shapeSpec = computed<ParametricShapeSpec>(() => {
  const kind = shape.value;
  const size = { width: p.width, height: p.height };
  switch (kind) {
    case "roundedRect":
      return { kind, ...size, rx: individual.value ? [p.tl, p.tr, p.br, p.bl] : p.radius };
    case "polygonStar":
      return { kind, sides: p.sides, innerRatio: star.value ? p.innerRatio : 1, rotationDeg: p.rotation };
    case "ringSector":
      return { kind, innerRatio: hollow.value ? p.ringRatio : 0, startAngleDeg: p.start, sweepAngleDeg: p.sweep };
    case "speechBubble":
      return {
        kind,
        ...size,
        cornerRadius: p.radius,
        tailSide: side.value,
        tailOffset: p.tailOffset,
        tailWidth: p.tailWidth,
        tailLength: p.tailLength
      };
    case "parametricArrow":
      return { kind, ...size, shaftRatio: p.shaft, headLengthRatio: p.head, bidirectional: bidirectional.value };
    case "cornerFrame":
      return { kind, ...size, armRatio: p.arm, thickness: p.thickness, crosshair: crosshair.value };
  }
});
const canDrag = computed(() => isMask.value && !["letterbox", "margins", "invert"].includes(hole.value));
const geometry = computed(() => {
  if (!isMask.value) return buildParametricShapePath(shapeSpec.value, canvas.value);
  const kind = hole.value;
  const options = { pannable: pannable.value };
  if (kind === "invert") return store.source && invertPathDanmuToCutoutMask(store.source, canvas.value, options);
  if (kind === "letterbox")
    return buildScreenCutoutMaskPath({ kind, ...options, ratio: ratios[ratio.value] }, canvas.value);
  if (kind === "margins")
    return buildScreenCutoutMaskPath(
      { kind, ...options, top: p.top, right: p.right, bottom: p.bottom, left: p.left, cornerRadius: p.maskRadius },
      canvas.value
    );
  return buildScreenCutoutMaskPath(
    {
      kind,
      ...options,
      cxPct: p.cx,
      cyPct: p.cy,
      widthPct: p.holeWidth,
      heightPct: p.holeHeight,
      sides: p.sides,
      innerRatio: p.innerRatio,
      cornerRadius: p.maskRadius
    },
    canvas.value
  );
});
const hex = (color: number) => `#${color.toString(16).padStart(6, "0")}`;
const source = store.source;
const shapeStyle = reactive({
  fill: hex(normalizeColor(source?.fillColor) ?? 0xffffff),
  alpha: source?.fillAlpha ?? 1,
  stroke: hex(normalizeColor(source?.borderColor) ?? 0),
  border: source?.borderWidth ?? 0,
  borderAlpha: source?.borderAlpha ?? 1
});
const maskStyle = reactive({ fill: hex(0), alpha: 0.75, stroke: hex(0), border: 0, borderAlpha: 1 });
const paint = computed(() => (isMask.value ? maskStyle : shapeStyle));
const result = computed(
  () =>
    geometry.value && {
      ...geometry.value,
      fillColor: parseInt(paint.value.fill.slice(1), 16),
      fillAlpha: paint.value.alpha,
      borderColor: parseInt(paint.value.stroke.slice(1), 16),
      borderWidth: paint.value.border,
      borderAlpha: paint.value.borderAlpha
    }
);
const characters = computed(() =>
  result.value
    ? compileDanmuDefinition(
        { ...result.value, id: "shape", type: "path" },
        "obj_clip_0000000",
        2000,
        0,
        "compact"
      ).trim().length
    : 0
);

const sizeFields = ["width", "height"] as const;
const corners = ["tl", "tr", "br", "bl"] as const;
const sides = ["top", "right", "bottom", "left"] as const;
const preview = ref<SVGSVGElement>();
let raf = 0;
function updateCenter(event: PointerEvent) {
  const rect = preview.value?.getBoundingClientRect();
  if (!rect?.width || !rect.height) return;
  const pct = (fraction: number) => Math.min(100, Math.max(0, Math.round(fraction * 1000) / 10));
  p.cx = pct((event.clientX - rect.left) / rect.width);
  p.cy = pct((event.clientY - rect.top) / rect.height);
}
function startDrag(event: PointerEvent) {
  if (!canDrag.value || event.button !== 0 || !event.isPrimary) return;
  preview.value?.setPointerCapture(event.pointerId);
  updateCenter(event);
}
function drag(event: PointerEvent) {
  if (!preview.value?.hasPointerCapture(event.pointerId)) return;
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(() => updateCenter(event));
}
function finish(event: PointerEvent) {
  cancelAnimationFrame(raf);
  if (event.type === "pointerup" && preview.value?.hasPointerCapture(event.pointerId)) updateCenter(event);
}
onBeforeUnmount(() => cancelAnimationFrame(raf));
const rejected = ref(false);
const apply = (replace: boolean) => {
  if (result.value) rejected.value = !store.apply(result.value, replace, isMask.value);
};
</script>

<template>
  <Dialog open @update:open="open => !open && store.close()">
    <DialogContent class="max-h-[92vh] overflow-y-auto sm:max-w-[820px]" :aria-describedby="undefined">
      <DialogHeader>
        <DialogTitle>{{ t("shapes.title") }}</DialogTitle>
      </DialogHeader>
      <Tabs v-model="tab">
        <TabsList class="grid w-full grid-cols-2">
          <TabsTrigger value="shape">
            <Shapes class="mr-1 size-4" />
            {{ t("shapes.shape") }}
          </TabsTrigger>
          <TabsTrigger data-ui="shape-mask-tab" value="mask">
            <Blend class="mr-1 size-4" />
            {{ t("shapes.mask") }}
          </TabsTrigger>
        </TabsList>
      </Tabs>
      <div class="grid min-w-0 gap-5 md:grid-cols-[1fr_20rem]">
        <div class="flex min-w-0 flex-col gap-3">
          <div
            class="flex min-h-44 flex-1 items-center justify-center rounded-md border border-border bg-workspace p-3"
          >
            <svg
              v-if="result"
              ref="preview"
              data-ui="shape-preview"
              class="shape-stage block touch-none select-none"
              :class="{ 'cursor-crosshair': canDrag }"
              :style="{
                width: `min(100%, ${30000 / screenHeight}px)`,
                aspectRatio: `${canvas.width}/${canvas.height}`
              }"
              :viewBox="`0 0 100 ${screenHeight}`"
              @pointerdown="startDrag"
              @pointermove="drag"
              @pointerup="finish"
              @pointercancel="finish"
            >
              <svg
                :viewBox="result.viewBox"
                :x="result.x"
                :y="result.y"
                :width="result.width"
                :height="
                  (parseFloat(String(result.width)) * Number(result.viewBox.split(' ')[3])) /
                  Number(result.viewBox.split(' ')[2])
                "
              >
                <path
                  :d="result.d"
                  :fill="paint.fill"
                  :fill-opacity="paint.alpha"
                  :stroke="paint.stroke"
                  :stroke-opacity="paint.borderAlpha"
                  :stroke-width="paint.border"
                />
              </svg>
            </svg>
            <p v-else role="alert" class="text-sm text-destructive">{{ t("shapes.invalid") }}</p>
          </div>
          <div class="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <div class="flex items-center gap-2">
              <ColorPicker v-model="paint.fill" :aria-label="t('shapes.fill')" />
              {{ t("shapes.fill") }}
              <ColorPicker v-if="!isMask" v-model="paint.stroke" :aria-label="t('shapes.stroke')" />
              <span v-if="!isMask">{{ t("shapes.stroke") }}</span>
            </div>
            <span class="font-mono tabular-nums">{{ t("shapes.characters", { n: characters }) }}</span>
          </div>
          <ShapeParameter v-model="paint.alpha" :label="t('shapes.alpha')" :min="0" :max="1" :step="0.01" />
          <ShapeParameter
            v-if="!isMask"
            v-model="paint.border"
            :label="t('shapes.border')"
            :min="0"
            :max="20"
            :step="0.1"
          />
          <ShapeParameter
            v-if="!isMask && paint.border"
            v-model="paint.borderAlpha"
            :label="t('shapes.borderAlpha')"
            :min="0"
            :max="1"
            :step="0.01"
          />
        </div>
        <div class="min-w-0 space-y-2 text-xs">
          <template v-if="!isMask">
            <Select v-model="shape">
              <SelectTrigger :aria-label="t('shapes.shape')"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem v-for="s in shapes" :key="s" :value="s">{{ t(`shapes.${s}`) }}</SelectItem>
              </SelectContent>
            </Select>
            <template v-if="'width' in shapeSpec">
              <ShapeParameter
                v-for="key in sizeFields"
                :key="key"
                v-model="p[key]"
                :label="t(`shapes.${key}`)"
                :min="1"
                :max="500"
              />
            </template>
            <template v-if="shape === 'roundedRect'">
              <label class="flex items-center justify-between">
                {{ t("shapes.individual") }}
                <Switch v-model="individual" />
              </label>
              <template v-if="individual">
                <ShapeParameter
                  v-for="key in corners"
                  :key="key"
                  v-model="p[key]"
                  :label="t(`shapes.${key}`)"
                  :min="0"
                  :max="250"
                />
              </template>
              <ShapeParameter v-else v-model="p.radius" :label="t('shapes.radius')" :min="0" :max="250" />
            </template>
            <template v-if="shape === 'polygonStar'">
              <label class="flex items-center justify-between">
                {{ t("shapes.star") }}
                <Switch v-model="star" />
              </label>
              <ShapeParameter v-model="p.rotation" :label="t('shapes.rotation')" :min="-180" :max="180" />
            </template>
            <template v-if="shape === 'ringSector'">
              <label class="flex items-center justify-between">
                {{ t("shapes.hollow") }}
                <Switch v-model="hollow" />
              </label>
              <ShapeParameter
                v-if="hollow"
                v-model="p.ringRatio"
                :label="t('shapes.inner')"
                :min="0.05"
                :max="0.95"
                :step="0.01"
              />
              <ShapeParameter v-model="p.start" :label="t('shapes.start')" :min="-180" :max="180" />
              <ShapeParameter v-model="p.sweep" :label="t('shapes.sweep')" :min="5" :max="360" />
            </template>
            <template v-if="shape === 'speechBubble'">
              <ShapeParameter v-model="p.radius" :label="t('shapes.radius')" :min="0" :max="250" />
              <Select v-model="side">
                <SelectTrigger :aria-label="t('shapes.tailSide')"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem v-for="s in sides" :key="s" :value="s">{{ t(`shapes.${s}`) }}</SelectItem>
                </SelectContent>
              </Select>
              <ShapeParameter
                v-model="p.tailOffset"
                :label="t('shapes.tailOffset')"
                :min="0.15"
                :max="0.85"
                :step="0.01"
              />
              <ShapeParameter v-model="p.tailWidth" :label="t('shapes.tailWidth')" :min="1" :max="200" />
              <ShapeParameter v-model="p.tailLength" :label="t('shapes.tailLength')" :min="1" :max="200" />
            </template>
            <template v-if="shape === 'parametricArrow'">
              <label class="flex items-center justify-between">
                {{ t("shapes.double") }}
                <Switch v-model="bidirectional" />
              </label>
              <ShapeParameter v-model="p.shaft" :label="t('shapes.shaft')" :min="0.05" :max="0.95" :step="0.01" />
              <ShapeParameter v-model="p.head" :label="t('shapes.head')" :min="0.05" :max="0.49" :step="0.01" />
            </template>
            <template v-if="shape === 'cornerFrame'">
              <label class="flex items-center justify-between">
                {{ t("shapes.crosshair") }}
                <Switch v-model="crosshair" />
              </label>
              <ShapeParameter v-model="p.arm" :label="t('shapes.arm')" :min="0.05" :max="1" :step="0.01" />
              <ShapeParameter v-model="p.thickness" :label="t('shapes.thickness')" :min="0.1" :max="50" :step="0.1" />
            </template>
          </template>
          <template v-else>
            <Select
              v-model="hole"
              @update:model-value="v => (pannable = v !== 'letterbox' && v !== 'margins' && v !== 'invert')"
            >
              <SelectTrigger :aria-label="t('shapes.mask')"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem v-for="s in holes" :key="s" :value="s">{{ t(`shapes.${s}`) }}</SelectItem>
                <SelectItem v-if="store.source" value="invert">{{ t("shapes.invert") }}</SelectItem>
              </SelectContent>
            </Select>
            <label class="flex items-center justify-between">
              {{ t("shapes.pannable") }}
              <Switch v-model="pannable" />
            </label>
            <Select v-if="hole === 'letterbox'" v-model="ratio">
              <SelectTrigger class="font-mono tabular-nums" :aria-label="t('shapes.letterbox')">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem v-for="(_, key) in ratios" :key="key" :value="key" class="font-mono tabular-nums">
                  {{ key }}
                </SelectItem>
              </SelectContent>
            </Select>
            <template v-if="hole === 'margins'">
              <ShapeParameter
                v-for="key in sides"
                :key="key"
                v-model="p[key]"
                :label="`${t(`shapes.${key}`)} (%)`"
                :min="0"
                :max="49"
                :step="0.1"
              />
            </template>
            <template v-if="canDrag">
              <ShapeParameter v-model="p.cx" :label="t('shapes.cx')" :min="0" :max="100" :step="0.1" />
              <ShapeParameter v-model="p.cy" :label="t('shapes.cy')" :min="0" :max="100" :step="0.1" />
              <ShapeParameter v-model="p.holeWidth" :label="t('shapes.holeWidth')" :min="1" :max="100" :step="0.1" />
              <ShapeParameter
                v-if="hole !== 'circle'"
                v-model="p.holeHeight"
                :label="t('shapes.holeHeight')"
                :min="1"
                :max="100"
                :step="0.1"
              />
            </template>
            <ShapeParameter
              v-if="hole === 'roundedRect' || hole === 'margins'"
              v-model="p.maskRadius"
              :label="t('shapes.radius')"
              :min="0"
              :max="50"
              :step="0.1"
            />
          </template>
          <template v-if="isMask ? hole === 'star' : shape === 'polygonStar'">
            <ShapeParameter v-model="p.sides" :label="t('shapes.sides')" :min="3" :max="24" />
            <ShapeParameter
              v-if="isMask || star"
              v-model="p.innerRatio"
              :label="t('shapes.inner')"
              :min="0.15"
              :max="0.95"
              :step="0.01"
            />
          </template>
        </div>
      </div>
      <DialogFooter>
        <span v-if="store.locked || rejected" role="alert" class="mr-auto text-xs text-destructive">
          {{ t("shapes.unavailable") }}
        </span>
        <Button variant="outline" @click="store.close()">{{ t("app.cancel") }}</Button>
        <Button
          data-ui="create-shape-clip"
          :variant="store.canReplace ? 'secondary' : 'default'"
          :disabled="!result || store.locked"
          @click="apply(false)"
        >
          {{ t("shapes.create") }}
        </Button>
        <Button v-if="store.canReplace" :disabled="!result" @click="apply(true)">{{ t("shapes.replace") }}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

<style scoped>
.shape-stage {
  background-color: var(--panel);
  background-image: conic-gradient(var(--border) 25%, transparent 0 50%, var(--border) 0 75%, transparent 0);
  background-size: 18px 18px;
}
</style>

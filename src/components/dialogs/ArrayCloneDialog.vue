<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ARRAY_DEFAULTS, MAX_ARRAY_CLONE_COUNT, arrayLayout, type ArrayCloneOptions } from "@/core/arrayCloner";
import { useArrayCloneStore } from "@/stores/arrayClone";
import { useTimelineStore } from "@/stores/timeline";

const { t } = useI18n();
const dialog = useArrayCloneStore();
const timeline = useTimelineStore();
const draft = reactive({ ...ARRAY_DEFAULTS });
const failed = ref(false);
const close = () => { dialog.clipId = null; };
watch(() => dialog.clipId, () => { Object.assign(draft, ARRAY_DEFAULTS); failed.value = false; });
watch(draft, () => { failed.value = false; });
const source = computed(() => dialog.clipId && timeline.getArraySource(dialog.clipId));
const rotatable = computed(() => source.value && source.value.resource.type !== "button");
const modes = ["linear", "radial", "grid"] as const;
const orders = ["row", "col", "diagonal", "centerOut"] as const;
type NumericKey = { [K in keyof ArrayCloneOptions]: ArrayCloneOptions[K] extends number ? K : never }[keyof ArrayCloneOptions];
const fields = computed(() => {
  const keys: NumericKey[] = draft.mode === "grid" ? ["rows", "cols", "spacingXPercent", "spacingYPercent"] : ["count"];
  if (draft.mode === "linear") {
    keys.push("dxPercent", "dyPercent");
    if (rotatable.value) keys.push("rotateZStep");
  }
  if (draft.mode === "radial") {
    keys.push("radiusPercent", "centerXPercent", "centerYPercent", "startAngleDeg", "sweepAngleDeg");
    if (rotatable.value && draft.orientation !== "none") keys.push("rotationOffsetDeg");
  }
  if (draft.mode !== "grid") keys.push("scaleStep");
  return [...keys, "dz", "opacityStep", "staggerMs"] as NumericKey[];
});
const integer = (key: NumericKey) => ["count", "rows", "cols"].includes(key);
const minimum = (key: NumericKey) => key === "count" ? 2 : integer(key) ? 1 :
  key === "radiusPercent" || key === "staggerMs" ? 0 : undefined;
const layout = computed(() => {
  const item = source.value;
  if (!item) return null;
  const options = { ...ARRAY_DEFAULTS, mode: draft.mode, centered: draft.centered, correctAspect: draft.correctAspect,
    orientation: draft.orientation, order: draft.order, keepSource: draft.keepSource, wrapInGroup: draft.wrapInGroup };
  for (const key of fields.value) {
    const n = draft[key];
    if (!Number.isFinite(n) || n < (minimum(key) ?? -Infinity) ||
        (integer(key) && (!Number.isInteger(n) || n > MAX_ARRAY_CLONE_COUNT))) return null;
    options[key] = n;
  }
  if (options.mode === "grid" && options.rows * options.cols > MAX_ARRAY_CLONE_COUNT) return null;
  return arrayLayout(item.clip, item.resource, options, timeline.projectCanvas);
});
const frame = computed(() => {
  const { width, height } = timeline.projectCanvas;
  const unit = Math.max(width, height) / 400;
  return { w: width / unit, h: height / unit };
});
function apply() {
  if (dialog.clipId && layout.value && timeline.cloneClipAsArray(dialog.clipId, layout.value.options)) close();
  else failed.value = true;
}
</script>

<template>
  <Dialog :open="!!dialog.clipId" @update:open="open => !open && close()">
    <DialogContent data-ui="array-dialog" class="max-h-[92vh] overflow-y-auto sm:max-w-[min(820px,calc(100%-2rem))]" :aria-describedby="undefined">
      <DialogHeader><DialogTitle>{{ t("arrayClone.title") }}</DialogTitle></DialogHeader>
      <Tabs v-model="draft.mode">
        <TabsList class="grid w-full grid-cols-3">
          <TabsTrigger v-for="mode in modes" :key="mode" :value="mode">{{ t(`arrayClone.${mode}`) }}</TabsTrigger>
        </TabsList>
      </Tabs>
      <div class="grid min-w-0 gap-4 sm:grid-cols-[minmax(280px,0.9fr)_1.1fr]">
        <div class="grid grid-cols-2 content-start gap-3 text-xs">
          <label v-for="key in fields" :key="key" class="grid min-w-0 gap-1 text-muted-foreground" :for="`array-${key}`">
            {{ t(`arrayClone.${key}`) }}
            <Input :id="`array-${key}`" v-model.number="draft[key]" type="number" :min="minimum(key)"
              :max="integer(key) ? MAX_ARRAY_CLONE_COUNT : undefined" :step="integer(key) ? 1 : 'any'"
              class="h-7 min-w-0 bg-input font-mono text-xs text-foreground tabular-nums" />
          </label>
          <template v-if="draft.mode === 'radial'">
            <Select v-if="rotatable" v-model="draft.orientation">
              <SelectTrigger size="sm" :aria-label="t('arrayClone.orientation')"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">{{ t("arrayClone.none") }}</SelectItem>
                <SelectItem value="radial">{{ t("arrayClone.outward") }}</SelectItem>
                <SelectItem value="tangent">{{ t("arrayClone.tangent") }}</SelectItem>
              </SelectContent>
            </Select>
            <label class="flex items-center gap-2">
              <Switch v-model="draft.correctAspect" :aria-label="t('arrayClone.correctAspect')" />{{ t("arrayClone.correctAspect") }}
            </label>
          </template>
          <template v-if="draft.mode === 'grid'">
            <Select v-model="draft.order">
              <SelectTrigger size="sm" :aria-label="t('arrayClone.order')"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem v-for="order in orders" :key="order" :value="order">{{ t(`arrayClone.${order}`) }}</SelectItem>
              </SelectContent>
            </Select>
            <label class="flex items-center gap-2">
              <Switch v-model="draft.centered" :aria-label="t('arrayClone.centered')" />{{ t("arrayClone.centered") }}
            </label>
          </template>
        </div>
        <div class="grid min-h-40 min-w-0 place-items-center rounded-md border bg-workspace p-2">
          <svg :viewBox="`-16 -16 ${frame.w + 32} ${frame.h + 32}`" role="img" :aria-label="t('arrayClone.preview')"
            class="h-full max-h-80 w-full font-mono tabular-nums">
            <rect :width="frame.w" :height="frame.h" class="fill-panel stroke-border" vector-effect="non-scaling-stroke" />
            <g v-for="(point, i) in layout?.points" :key="i" :data-copy="i + 1"
              :transform="`translate(${point.x * frame.w / 100} ${point.y * frame.h / 100}) scale(${Math.min(1.6, Math.max(0.7, point.multiplier))})`">
              <title>{{ t("arrayClone.point", { n: i + 1, z: +point.z.toFixed(3), ms: +(point.wave * draft.staggerMs).toFixed(1) }) }}</title>
              <circle r="8" class="fill-primary" :opacity="Math.max(0.3, point.opacity * (1 - point.wave * 0.55 / (layout?.points.length ?? 1)))" />
              <path v-if="rotatable" :transform="`rotate(${point.heading})`" d="M9 -3 L15 0 L9 3Z" class="fill-primary" />
              <text text-anchor="middle" y="3" class="fill-primary-foreground text-[9px]">{{ i + 1 }}</text>
            </g>
          </svg>
        </div>
      </div>
      <div class="flex flex-wrap items-center gap-4 text-xs">
        <label v-for="key in (['wrapInGroup', 'keepSource'] as const)" :key="key" class="flex items-center gap-2">
          <Switch v-model="draft[key]" :aria-label="t(`arrayClone.${key}`)" />{{ t(`arrayClone.${key}`) }}
        </label>
        <span v-if="layout" class="ml-auto font-mono text-muted-foreground tabular-nums">{{ t("arrayClone.total", { n: layout.points.length }) }}</span>
      </div>
      <p v-if="failed || !layout" role="alert" class="text-xs text-destructive">
        {{ t(failed || !source ? "arrayClone.failed" : "arrayClone.invalid") }}
      </p>
      <DialogFooter>
        <Button variant="outline" @click="close">{{ t("common.cancel") }}</Button>
        <Button data-ui="array-apply" :disabled="!layout" @click="apply">{{ t("arrayClone.apply") }}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

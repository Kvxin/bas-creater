<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Button } from "@/components/ui/button";
import ColorPicker from "@/components/ui/color-picker/ColorPicker.vue";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import FontFamilyPicker from "@/components/editor/properties/FontFamilyPicker.vue";
import { parseColorHexInput, toHtmlColor } from "@/components/editor/properties/propertyInputHelpers";
import { basNameForClip, compileTimelineToBas, computeBasCodeStats } from "@/core/compiler";
import { BAS_TEXT_DEFAULTS, resolveDanmuDefaults } from "@/core/danmuDefaults";
import { EASING_PRESETS } from "@/core/easing";
import { splitGraphemes } from "@/core/effects";
import { collectFollowSources } from "@/core/followPath";
import { collectProjectFontFamilies, normalizeBasFontFamily } from "@/core/fontFamily";
import { applyTransformToPathD } from "@/core/svgPath";
import {
  buildPathTextTracks, layoutTextOnPath, MAX_TEXT_ON_PATH_CHARS, samplePathArcLengthTable,
  type PathTextOptions, type PathTextSource
} from "@/core/textOnPath";
import { findClipLocation } from "@/core/timelineTracks";
import { useDanmuStore } from "@/stores/danmu";
import { useTimelineStore } from "@/stores/timeline";
import type { TextDanmu } from "@/types/danmu";
import { createTextMeasure } from "@/utils/textMeasure";
import PathTextPreview from "./PathTextPreview.vue";

const props = defineProps<{ clipId?: string; binId?: string | null }>();
const emit = defineEmits<{ close: [] }>();
const { t } = useI18n();
const timeline = useTimelineStore();
const resources = useDanmuStore();
const canvas = computed(() => timeline.projectCanvas);
const clip = props.clipId ? findClipLocation(timeline.tracks, props.clipId)?.clip : undefined;
const asset = resources.danmus.find(r => r.id === clip?.resourceId);
const seed = asset?.type === "text" ? resolveDanmuDefaults({ ...asset, ...clip?.overrides, type: "text" as const }) : undefined;
const text = ref(seed?.content ?? t("pathText.sample"));
const paths = computed(() => collectFollowSources(timeline.rootTracks, resources.danmus));
const presets = ["circle", "arc", "wave", "arch"] as const;
const source = ref(asset?.type === "path" ? `clip:${props.clipId}` : "circle");
const sources = computed(() => [
  ...presets.map(key => ({ id: key, label: t(`pathText.${key}`) })),
  ...paths.value.map(p => ({ id: `${p.clip ? 'clip' : 'asset'}:${p.id}`,
    label: t(p.clip ? "pathText.clip" : "pathText.asset", { name: p.name }) }))
]);
const selected = computed(() => paths.value.find(p => source.value === `${p.clip ? 'clip' : 'asset'}:${p.id}`));
const sourceIds = computed(() => [props.clipId, selected.value?.clip ? selected.value.id : undefined]
  .filter((id): id is string => !!id));
const subpath = ref<number>();
const shortSide = Math.min(canvas.value.width, canvas.value.height);
const shape = reactive({ radius: Math.round(shortSide / 3), start: -90, sweep: 180,
  width: Math.round(canvas.value.width * 0.8), rise: Math.round(shortSide / 3),
  amplitude: Math.round(shortSide / 7), cycles: 1 });
const dimensions = computed(() => {
  switch (source.value) {
    case "circle": return ["radius", "start"] as const;
    case "arc": return ["radius", "start", "sweep"] as const;
    case "wave": return ["width", "amplitude", "cycles"] as const;
    case "arch": return ["width", "rise"] as const;
    default: return [];
  }
});
const options = reactive<Required<PathTextOptions>>({
  align: source.value === "circle" ? "spread" : "center", alignToTangent: true, flipSide: false,
  keepUprightOnBottom: false, trackingPercent: 0, normalOffsetPercent: 0, startOffsetPercent: 0,
  mode: "static", order: "forward", reveal: "fade", staggerMs: 80, duration: 5000,
  travelPercent: 100, easing: "linear"
});
watch(source, key => {
  subpath.value = undefined;
  if (key === "arc") shape.start = 180;
  if (key === "circle") shape.start = -90;
});

// 带父级的路径坐标相对于父文本盒。直接读取当前 BAS 的 SVG 屏幕矩阵，消去预览缩放和平移。
function resolveSource(): PathTextSource | null {
  const kind = source.value;
  if (kind === "circle" || kind === "arc" || kind === "wave" || kind === "arch") return { kind, ...shape };
  const item = selected.value;
  if (!item) return null;
  let path = item.path;
  if (item.clip) {
    const stage = document.querySelector("#danmaku .bas-danmaku")?.getBoundingClientRect();
    const node = document.querySelector<SVGPathElement>(`#danmaku .bas-danmaku-item--${basNameForClip(item.id)} svg path`);
    const m = node?.getScreenCTM();
    if (stage?.width && stage.height && m && path.d) {
      const x = canvas.value.width / stage.width;
      const y = canvas.value.height / stage.height;
      const d = applyTransformToPathD(path.d, { a: m.a * x, b: m.b * y, c: m.c * x, d: m.d * y,
        e: (m.e - stage.left) * x, f: (m.f - stage.top) * y }, true);
      path = { type: "path", id: path.id, d, x: "0%", y: "0%" };
    } else if (item.parentClipId) return null;
  }
  return { kind: "path", path, subpathIndex: subpath.value };
}
const table = computed(() => {
  try {
    const target = resolveSource();
    return target ? samplePathArcLengthTable(target, canvas.value) : null;
  } catch { return null; }
});

const fonts = computed(() => collectProjectFontFamilies(resources.danmus, timeline.rootTracks));
const family = ref(seed?.fontFamily || BAS_TEXT_DEFAULTS.fontFamily);
const size = ref(seed ? createTextMeasure(seed, {
  referenceWidth: canvas.value.width
}).fontSizePx : Math.max(1, Math.round(shortSide / 13)));
const bold = ref(Boolean(seed?.bold ?? BAS_TEXT_DEFAULTS.bold));
const color = ref(toHtmlColor(seed?.color ?? BAS_TEXT_DEFAULTS.color));
const strokeColor = ref(toHtmlColor(seed?.strokeColor ?? 0x111111));
const strokeWidth = ref(seed?.strokeWidth ?? 0);
const master = computed<TextDanmu>(() => ({
  type: "text", id: "preview", content: text.value, anchorX: 0.5, anchorY: 0.5, fontSize: size.value,
  fontFamily: normalizeBasFontFamily(family.value) || BAS_TEXT_DEFAULTS.fontFamily, bold: Number(bold.value),
  color: parseColorHexInput(color.value) ?? BAS_TEXT_DEFAULTS.color, strokeWidth: strokeWidth.value,
  strokeColor: parseColorHexInput(strokeColor.value) ?? 0, opacity: seed?.opacity, textShadow: seed?.textShadow,
  scale: seed?.scale, zIndex: seed?.zIndex, durationMs: options.duration
}));
const font = computed(() => `${master.value.fontFamily!.split(",").map(name => `"${name}"`).join(", ")}, sans-serif`);
const layout = computed(() => {
  if (!table.value) return selected.value?.parentClipId ? "parent" : "invalid";
  if (!Number.isFinite(size.value) || size.value <= 0 || !Number.isFinite(strokeWidth.value) || strokeWidth.value < 0 ||
    dimensions.value.some(k => !Number.isFinite(shape[k]))) return "invalid";
  const chars = splitGraphemes(text.value);
  if (chars.length > MAX_TEXT_ON_PATH_CHARS) return "limit";
  const fontSize = Math.max(size.value, 12);
  const { measureText } = createTextMeasure({ ...master.value, fontFamily: font.value, fontSize }, {
    referenceWidth: canvas.value.width
  });
  const advances = chars.map(char => measureText(char) * size.value / fontSize * (master.value.scale ?? 1));
  return layoutTextOnPath(table.value, text.value, advances, {
    ...options,
    trackingPercent: options.align === "spread" ? 0 : options.trackingPercent,
    staggerMs: options.mode === "stagger" ? options.staggerMs : undefined,
    travelPercent: options.mode === "flow" ? options.travelPercent : undefined
  });
});
const failed = ref(false);
const count = ref<number>();
watch(layout, (plan, _, cleanup) => {
  failed.value = false;
  count.value = undefined;
  if (typeof plan === "string") return;
  // 避免连续调参时反复序列化整批关键帧，统计只编译本次新增的副本。
  const timer = setTimeout(() => {
    try {
      const tracks = buildPathTextTracks(plan, master.value);
      for (const track of tracks) track.clips[0]!.startTime += timeline.currentTime;
      count.value = computeBasCodeStats(compileTimelineToBas(tracks, [master.value], { reference: canvas.value })).charCount;
    } catch { failed.value = true; }
  }, 100);
  cleanup(() => clearTimeout(timer));
}, { immediate: true });
const error = computed(() => !timeline.canInsertPathText(sourceIds.value) ? "locked" :
  typeof layout.value === "string" ? layout.value : failed.value ? "failed" : "");
const choices = [
  { key: "mode", items: ["static", "stagger", "flow"] },
  { key: "align", items: ["start", "center", "end", "spread"] },
  { key: "order", items: ["forward", "reverse", "outward"] },
  { key: "reveal", items: ["fade", "pop"] },
  { key: "easing", items: EASING_PRESETS }
] as const;
const fields = computed(() => choices.filter(f => f.key === "mode" || f.key === "align" ||
  (f.key === "easing" ? options.mode === "flow" : options.mode === "stagger")));
const numbers = computed(() => (["duration", "trackingPercent", "normalOffsetPercent",
  "staggerMs", "travelPercent"] as const).filter(key => {
  if (key === "trackingPercent") return options.align !== "spread";
  if (key === "staggerMs") return options.mode === "stagger";
  if (key === "travelPercent") return options.mode === "flow";
  return true;
}));
const label = (value: string) => t(`pathText.${value === 'start' ? 'left' : value}`);
function submit() {
  if (error.value || typeof layout.value === "string") return;
  try {
    if (timeline.createTextOnPathGroup(layout.value, { name: text.value.trim(), style: master.value,
      sourceIds: sourceIds.value, binId: props.binId })) return emit("close");
  } catch { /* 保留可编辑的草稿 */ }
  failed.value = true;
}
</script>

<template>
  <Dialog open @update:open="!$event && emit('close')">
    <DialogContent class="max-h-[92vh] gap-3 overflow-y-auto text-xs sm:max-w-[1040px]" data-ui="path-text-dialog">
      <DialogHeader>
        <DialogTitle>{{ t('pathText.title') }}</DialogTitle>
        <DialogDescription class="sr-only">{{ t('pathText.preview') }}</DialogDescription>
      </DialogHeader>
      <div class="grid gap-4 md:grid-cols-[minmax(0,1.12fr)_minmax(0,1fr)]">
        <div class="min-w-0 space-y-3">
          <PathTextPreview v-if="table && typeof layout !== 'string'" :table="table" :plan="layout" :master="master" :font="font">
            <span v-if="count !== undefined" class="font-mono tabular-nums text-muted-foreground">
              {{ t('pathText.stats', { count: layout.glyphs.length, size: count }) }}
            </span>
          </PathTextPreview>
          <div v-else class="flex aspect-video items-center justify-center rounded-md border border-dashed border-border text-muted-foreground">
            {{ t('pathText.preview') }}
          </div>
          <div class="flex items-center gap-3">
            <Label for="path-offset" class="shrink-0 text-xs">{{ label('startOffsetPercent') }}</Label>
            <Slider :model-value="[options.startOffsetPercent]" :min="-100" :max="100" :step="0.1"
              :thumb-label="label('startOffsetPercent')" @update:model-value="options.startOffsetPercent = $event?.[0] ?? 0" />
            <Input id="path-offset" v-model.number="options.startOffsetPercent" type="number" step="0.1" class="w-20 font-mono tabular-nums" />
          </div>
        </div>
        <div class="min-w-0 space-y-3 md:max-h-[68vh] md:overflow-y-auto md:px-1 md:py-0.5">
          <Textarea v-model="text" class="min-h-14 resize-y" :aria-label="t('pathText.text')" :placeholder="t('pathText.text')" />
          <div class="flex items-center gap-2">
            <FontFamilyPicker v-model="family" :used-families="fonts" />
            <label class="flex shrink-0 items-center gap-1"><Switch v-model="bold" />{{ t('pathText.bold') }}</label>
          </div>
          <div class="grid grid-cols-2 gap-3">
            <div class="flex items-end gap-2">
              <label class="min-w-0 flex-1 space-y-1">{{ t('pathText.fontSize') }}
                <Input v-model.number="size" type="number" min="1" class="font-mono tabular-nums" />
              </label>
              <ColorPicker v-model="color" :aria-label="t('pathText.color')" />
            </div>
            <div class="flex items-end gap-2">
              <label class="min-w-0 flex-1 space-y-1">{{ t('pathText.strokeWidth') }}
                <Input v-model.number="strokeWidth" type="number" min="0" step="0.5" class="font-mono tabular-nums" />
              </label>
              <ColorPicker v-model="strokeColor" :aria-label="t('pathText.strokeColor')" />
            </div>
          </div>
          <div class="space-y-1">
            <span>{{ t('pathText.source') }}</span>
            <Select v-model="source">
              <SelectTrigger :aria-label="t('pathText.source')"><SelectValue>{{ sources.find(s => s.id === source)?.label }}</SelectValue></SelectTrigger>
              <SelectContent><SelectItem v-for="s in sources" :key="s.id" :value="s.id">{{ s.label }}</SelectItem></SelectContent>
            </Select>
          </div>
          <Select v-if="table && table.indices.length > 1" :model-value="String(table.index)" @update:model-value="subpath = Number($event)">
            <SelectTrigger :aria-label="t('pathText.subpath')"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem v-for="n in table.indices" :key="n" :value="String(n)">{{ t('pathText.subpath') }} {{ n + 1 }}</SelectItem></SelectContent>
          </Select>
          <div v-if="dimensions.length" class="grid grid-cols-3 gap-2">
            <label v-for="key in dimensions" :key="key" class="space-y-1">{{ t(`pathText.${key}`) }}
              <Input v-model.number="shape[key]" type="number" step="any" class="font-mono tabular-nums" />
            </label>
          </div>
          <div class="grid grid-cols-2 gap-2 border-t border-divider pt-3">
            <div v-for="f in fields" :key="f.key" class="min-w-0 space-y-1">
              <span>{{ label(f.key) }}</span>
              <Select v-model="options[f.key]">
                <SelectTrigger :aria-label="label(f.key)"><SelectValue>{{ label(options[f.key]) }}</SelectValue></SelectTrigger>
                <SelectContent><SelectItem v-for="v in f.items" :key="v" :value="v">{{ label(v) }}</SelectItem></SelectContent>
              </Select>
            </div>
            <label v-for="key in numbers" :key="key" class="space-y-1">{{ label(key) }}
              <Input v-model.number="options[key]" type="number" :step="key.endsWith('Percent') ? 0.1 : 10" class="font-mono tabular-nums" />
            </label>
          </div>
          <div class="flex flex-wrap gap-3 border-t border-divider pt-3">
            <label v-for="key in (['alignToTangent', 'flipSide', 'keepUprightOnBottom'] as const)" :key="key" class="flex items-center gap-1">
              <Switch v-model="options[key]" :disabled="key === 'keepUprightOnBottom' && !options.alignToTangent" />{{ label(key) }}
            </label>
          </div>
        </div>
      </div>
      <DialogFooter class="items-center">
        <span v-if="error" role="alert" class="mr-auto text-destructive">{{ t(`pathText.${error}`, { max: MAX_TEXT_ON_PATH_CHARS }) }}</span>
        <Button variant="outline" @click="emit('close')">{{ t('app.cancel') }}</Button>
        <Button data-ui="apply-path-text" :disabled="!!error || count === undefined" @click="submit">{{ t('pathText.apply') }}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

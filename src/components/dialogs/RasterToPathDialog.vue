<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ImagePlus, Minus, Plus } from "lucide-vue-next";
import { Button } from "@/components/ui/button";
import ColorPicker from "@/components/ui/color-picker/ColorPicker.vue";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { useRasterPreview } from "@/composables/useRasterPreview";
import { MAX_SVG_IMPORT_PATHS } from "@/core/svgPath";
import { useTimelineStore } from "@/stores/timeline";
import { isRasterImage } from "@/utils/rasterImage";

const props = defineProps<{ initialFile?: File; binId: string | null }>();
const emit = defineEmits<{ close: [] }>();
const { t } = useI18n();
const timeline = useTimelineStore();
const { original, source, fileName, name, options, result, error, pending, load, stats } = useRasterPreview();
const input = ref<HTMLInputElement>();
const modes = ["pixel", "alpha", "luma", "poster"] as const;
const views = ["original", "vector", "compare"] as const;
const view = ref<(typeof views)[number]>("vector");
const zoom = ref(1);
const ratio = computed(() => source.value ? source.value.width / source.value.height : 1);
const sliders = computed(() => {
  const pixel = options.mode === "pixel";
  return [
    ...(pixel ? [
      { key: "gridSize", min: 8, max: 64, step: 1 }, { key: "maxColors", min: 1, max: 16, step: 1 }
    ] as const : [{ key: "resolution", min: 64, max: 256, step: 1 }] as const),
    ...(options.mode === "poster" ? [{ key: "posterColors", min: 2, max: 8, step: 1 }] as const : []),
    { key: "alphaThreshold", min: 1, max: 255, step: 1 },
    ...(options.mode === "luma" ? [{ key: "lumaThreshold", min: 0, max: 255, step: 1 }] as const : []),
    ...(!pixel ? [
      { key: "speckleMinArea", min: 1, max: 64, step: 1 }, { key: "simplifyTolerance", min: 0, max: 5, step: 0.05 }
    ] as const : [])
  ] as const;
});
const hex = (color: number) => `#${color.toString(16).padStart(6, "0")}`;
const notice = computed(() => {
  if (timeline.effectScopeLocked) return t("resources.pathImportLocked");
  if (error.value) return t(`resources.raster.${error.value}`);
  if (pending.value) return t("resources.raster.busy");
  return "";
});

watch(original, canvas => {
  if (canvas && props.initialFile) void load(props.initialFile);
}, { once: true });
const selectFile = () => {
  const file = input.value?.files?.[0];
  if (file) void load(file);
  if (input.value) input.value.value = "";
};
const paste = (event: ClipboardEvent) => {
  const image = Array.from(event.clipboardData?.files ?? []).find(isRasterImage);
  if (!image) return;
  event.preventDefault();
  void load(image);
};
const drop = (event: DragEvent) => {
  const files = Array.from(event.dataTransfer?.files ?? []);
  const file = files.find(isRasterImage) ?? files[0];
  if (file) void load(file);
};
const submit = () => {
  if (!result.value?.paths.length || pending.value || timeline.effectScopeLocked) return;
  const baseName = name.value.trim() || t("resources.raster.title");
  const paths = result.value.paths.map(({ resource }, i) => {
    const label = result.value!.paths.length === 1 ? baseName : `${baseName}_${i + 1}`;
    return { name: label, resource: { ...resource, name: label } };
  });
  try {
    timeline.importSvgPaths(paths, { name: baseName, binId: props.binId });
    emit("close");
  } catch {
    error.value = "failed";
  }
};
</script>

<template>
  <Dialog :open="true" @update:open="open => { if (!open) emit('close'); }">
    <DialogContent
      class="flex h-[min(680px,94vh)] flex-col gap-3 sm:max-w-4xl"
      data-ui="raster-dialog"
      @dragover.prevent
      @drop.prevent.stop="drop"
      @paste.stop="paste"
      @keydown="(event: KeyboardEvent) => { if (event.key !== 'Escape') event.stopPropagation(); }"
    >
      <DialogHeader>
        <DialogTitle>{{ t("resources.raster.title") }}</DialogTitle>
        <DialogDescription>{{ t("resources.raster.hint") }}</DialogDescription>
      </DialogHeader>
      <div class="flex min-h-0 flex-1 flex-col gap-4 overflow-auto sm:flex-row">
        <div class="flex min-h-60 min-w-0 flex-1 flex-col gap-2">
          <div class="flex flex-wrap items-center justify-between gap-1">
            <div class="flex rounded-md bg-background p-0.5">
              <Button v-for="item in views" :key="item" size="sm" :variant="view === item ? 'secondary' : 'ghost'"
                :aria-pressed="view === item" @click="view = item">{{ t(`resources.raster.${item}`) }}</Button>
            </div>
            <div class="flex items-center gap-1">
              <Button size="icon" variant="ghost" :disabled="zoom <= 1" @click="zoom /= 2"
                :title="t('resources.raster.zoomOut')" :aria-label="t('resources.raster.zoomOut')"><Minus /></Button>
              <span class="w-10 text-center font-mono text-xs tabular-nums">{{ zoom * 100 }}%</span>
              <Button size="icon" variant="ghost" :disabled="zoom >= 8" @click="zoom *= 2"
                :title="t('resources.raster.zoomIn')" :aria-label="t('resources.raster.zoomIn')"><Plus /></Button>
            </div>
          </div>
          <div class="raster-stage grid min-h-28 flex-1 overflow-auto rounded-md border border-border">
            <div v-show="source" class="relative m-auto" :style="{
              width: `min(${100 * zoom}cqw, ${100 * zoom * ratio}cqh)`, aspectRatio: String(ratio)
            }">
              <canvas ref="original" v-show="view !== 'vector'" class="absolute inset-0 size-full"
                :style="{ clipPath: view === 'compare' ? 'inset(0 50% 0 0)' : '', imageRendering: 'pixelated' }" />
              <svg v-if="result?.paths.length" v-show="view !== 'original'" class="absolute inset-0 size-full"
                data-ui="raster-preview" :viewBox="result.paths[0]!.resource.viewBox"
                :style="{ clipPath: view === 'compare' ? 'inset(0 0 0 50%)' : '' }">
                <path v-for="path in result.paths" :key="path.name" :d="path.resource.d"
                  :fill="hex(path.resource.fillColor!)" />
              </svg>
              <div v-if="view === 'compare'" class="absolute inset-y-0 left-1/2 w-px bg-primary" />
            </div>
            <Button v-if="!source" variant="secondary" class="m-auto" @click="input?.click()">
              <ImagePlus />{{ t("resources.raster.choose") }}
            </Button>
          </div>
          <div class="flex items-center gap-2 text-xs">
            <input ref="input" type="file" class="hidden" accept=".png,.webp,.jpg,.jpeg,.gif" @change="selectFile" />
            <Button v-if="source" variant="outline" @click="input?.click()">
              <ImagePlus />{{ t("resources.raster.choose") }}
            </Button>
            <span class="truncate text-muted-foreground" :title="fileName">{{ fileName }}</span>
            <span v-if="result" class="ml-auto font-mono tabular-nums">{{ result.width }}×{{ result.height }}</span>
          </div>
        </div>
        <div class="flex shrink-0 flex-col gap-3 text-xs sm:w-64 sm:overflow-auto sm:pr-2">
          <label class="grid gap-1">{{ t("resources.raster.name") }}<Input v-model="name" /></label>
          <Select v-model="options.mode">
            <SelectTrigger class="w-full" :aria-label="t('resources.raster.mode')"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem v-for="mode in modes" :key="mode" :value="mode">{{ t(`resources.raster.${mode}`) }}</SelectItem>
            </SelectContent>
          </Select>
          <div v-for="{ key, min, max, step } in sliders" :key="key" class="grid gap-2" :data-param="key">
            <div class="flex justify-between gap-2">
              <span>{{ t(`resources.raster.${key}`) }}</span>
              <span class="font-mono tabular-nums">{{ options[key] }}</span>
            </div>
            <Slider :model-value="[options[key]]" :min="min" :max="max" :step="step" :aria-label="t(`resources.raster.${key}`)"
              @update:model-value="v => { if (v?.length) options[key] = v[0]!; }" />
          </div>
          <label v-if="options.mode === 'luma'" class="flex items-center justify-between">
            {{ t("resources.raster.invert") }}<Switch v-model="options.invert" :aria-label="t('resources.raster.invert')" />
          </label>
          <div v-if="options.mode === 'alpha' || options.mode === 'luma'" class="flex items-center justify-between">
            {{ t("resources.raster.fill") }}<ColorPicker v-model="options.fillColor" :aria-label="t('resources.raster.fill')" />
          </div>
          <template v-if="options.mode !== 'pixel'">
            <label class="flex items-center justify-between">
              {{ t("resources.raster.smooth") }}<Switch v-model="options.smooth" :aria-label="t('resources.raster.smooth')" />
            </label>
            <label class="flex items-center justify-between">
              {{ t("resources.raster.precision") }}
              <Switch :model-value="options.precision === 1" :aria-label="t('resources.raster.precision')"
                @update:model-value="value => options.precision = value ? 1 : 0" />
            </label>
          </template>
          <div v-if="result?.palette.length" class="flex flex-wrap gap-1.5">
            <span v-for="{ color, area } in result.palette" :key="color" class="size-5 rounded-sm border border-border"
              :style="{ backgroundColor: hex(color) }" :title="t('resources.raster.area', { color: hex(color), area })" />
          </div>
        </div>
      </div>
      <div class="border-t border-divider pt-3 text-xs" aria-live="polite">
        <p v-if="notice" class="mb-2" :class="pending ? 'text-muted-foreground' : 'text-destructive'"
          :role="pending ? 'status' : 'alert'">{{ notice }}</p>
        <p v-else-if="stats.charCount > 12 * 1024" class="mb-2" data-ui="raster-warning"
          :class="stats.charCount > 20 * 1024 ? 'text-destructive' : 'text-caution'">{{ t("resources.raster.warning") }}</p>
        <div class="flex flex-wrap items-center gap-3">
          <span class="font-mono tabular-nums">{{ t("resources.raster.paths", { n: stats.objectCount, max: MAX_SVG_IMPORT_PATHS }) }}</span>
          <span class="font-mono tabular-nums">{{ t("resources.raster.nodes", { n: result?.nodes ?? 0 }) }}</span>
          <span>{{ t("resources.raster.chars") }} <span data-ui="raster-chars" class="font-mono tabular-nums">{{ stats.charCount }}</span></span>
          <Button variant="outline" class="ml-auto" @click="emit('close')">{{ t("app.cancel") }}</Button>
          <Button data-ui="raster-submit" :disabled="!result?.paths.length || pending || timeline.effectScopeLocked" @click="submit">
            {{ t("resources.raster.submit") }}
          </Button>
        </div>
      </div>
    </DialogContent>
  </Dialog>
</template>

<style scoped>
.raster-stage {
  container-type: size;
  background-color: color-mix(in oklab, var(--muted-foreground) 38%, var(--background));
  background-image: conic-gradient(
    color-mix(in oklab, var(--muted-foreground) 52%, var(--background)) 90deg,
    transparent 90deg 180deg,
    color-mix(in oklab, var(--muted-foreground) 52%, var(--background)) 180deg 270deg,
    transparent 270deg
  );
  background-size: 16px 16px;
}
</style>

<script setup lang="ts">
import { computed, ref, shallowRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  parseBilibiliXml,
  prepareXmlImport,
  XML_MODES,
  type XmlImportBatch,
  type XmlImportOptions,
  type XmlMode
} from "@/core/bilibiliXmlImport";
import type { SubtitleEncoding } from "@/core/subtitleImport";
import { useTimelineStore } from "@/stores/timeline";
import { parseBasDSL } from "@/utils/bas";

const props = defineProps<{ file: File; binId: string | null }>();
const emit = defineEmits<{ close: [] }>();
const { t } = useI18n();
const timeline = useTimelineStore();
const bytes = shallowRef<Uint8Array>();
const encodings = ["utf-8", "gbk", "shift_jis", "utf-16le", "utf-16be"] as const;
const encoding = ref<SubtitleEncoding>("auto");
const selected = ref<Record<XmlMode, boolean>>({ bas: false, advanced: false, scroll: false, fixed: false });
const start = ref<string | number>(0);
const end = ref<string | number>("");
const duration = ref<string | number>(4);
const stage = ref<XmlImportOptions["stage"]>("560");
const units = ref<XmlImportOptions["units"]>("auto");
const responsive = ref(false);
const group = ref(true);
const rebase = ref(false);
const failed = ref(false);
const batch = shallowRef<XmlImportBatch>();

watch(
  () => props.file,
  async (file, _, onCleanup) => {
    let stale = false;
    onCleanup(() => {
      stale = true;
    });
    failed.value = false;
    bytes.value = undefined;
    try {
      const data = await file.arrayBuffer();
      if (!stale) bytes.value = new Uint8Array(data);
    } catch {
      if (!stale) failed.value = true;
    }
  },
  { immediate: true }
);

const archive = computed(() => bytes.value && parseBilibiliXml(bytes.value, encoding.value));
const autoEncodingLabel = computed(() =>
  encoding.value === "auto" && archive.value
    ? t("dialogs.subtitleImport.encodingAuto", { detected: archive.value.detectedEncoding.toUpperCase() })
    : t("xmlImport.auto")
);
const breakdown = (key: XmlMode) => {
  if (key !== "scroll" && key !== "fixed") return undefined;
  return (key === "scroll" ? [1, 6] : [4, 5])
    .map(mode => `${mode}: ${archive.value?.modeCounts[mode] ?? 0}`)
    .join(" · ");
};
watch(archive, data => {
  for (const key of XML_MODES) selected.value[key] = data?.defaultModes.includes(key) ?? false;
});
const regular = computed(() => selected.value.scroll || selected.value.fixed);
const options = computed((): XmlImportOptions | null => {
  const startSec = Number(start.value);
  const endSec = end.value === "" ? undefined : Number(end.value);
  const durationMs = regular.value ? Number(duration.value) * 1000 : 4000;
  if (
    !(startSec >= 0) ||
    (endSec !== undefined && !(endSec >= startSec)) ||
    !(durationMs >= 1) ||
    !Number.isSafeInteger(Math.round(Math.max(startSec, endSec ?? 0, durationMs / 1000) * 10000))
  )
    return null;
  return {
    startSec,
    endSec,
    durationMs,
    modes: XML_MODES.filter(key => selected.value[key]),
    units: units.value,
    stage: stage.value,
    responsive: responsive.value,
    canvas: { ...timeline.projectCanvas }
  };
});

watch([archive, options], async ([data, config], _, onCleanup) => {
  batch.value = undefined;
  if (!data || !config) return;
  failed.value = false;
  let stale = false;
  onCleanup(() => {
    stale = true;
  });
  try {
    const plan = await prepareXmlImport(data, config, parseBasDSL);
    if (!stale) batch.value = plan;
  } catch {
    if (!stale) failed.value = true;
  }
});

const count = computed(() => batch.value?.items.length ?? 0);
const clips = computed(() => batch.value?.items.reduce((total, item) => total + item.objects.length, 0));
const canImport = computed(() => count.value > 0 && !timeline.effectScopeLocked && !!options.value);
const preview = computed(() =>
  batch.value?.items.slice(0, 3).map(item => {
    const object = item.objects[0]!;
    const label = object.resource.type === "text" ? object.resource.content : object.name;
    return { time: item.stimeMs / 1000, mode: item.mode, label: label || object.name };
  })
);

function confirmImport() {
  if (!canImport.value || !batch.value) return;
  try {
    timeline.importBilibiliXml(batch.value, {
      name: props.file.name.replace(/\.xml$/i, "").trim() || t("xmlImport.title"),
      group: group.value,
      binId: props.binId,
      cursorMs: rebase.value ? timeline.currentTime : undefined
    });
    emit("close");
  } catch {
    failed.value = true;
  }
}
</script>

<template>
  <Dialog open @update:open="open => !open && emit('close')">
    <DialogContent class="max-h-[90vh] overflow-y-auto sm:max-w-[560px]" data-ui="xml-import-dialog">
      <DialogHeader class="min-w-0 pr-6">
        <DialogTitle>{{ t("xmlImport.title") }}</DialogTitle>
        <DialogDescription class="truncate" :title="file.name">{{ file.name }}</DialogDescription>
      </DialogHeader>
      <div class="grid min-w-0 grid-cols-2 gap-2">
        <Label
          v-for="mode in XML_MODES"
          :key="mode"
          :for="`xml-${mode}`"
          :title="breakdown(mode)"
          class="flex min-w-0 items-center gap-2 rounded-sm border border-border px-2.5 py-2 text-xs"
        >
          <Checkbox :id="`xml-${mode}`" v-model="selected[mode]" :disabled="!archive?.counts[mode]" />
          <span class="min-w-0 flex-1 truncate"
            >{{ t(`xmlImport.modes.${mode}`) }}<span class="sr-only">{{ breakdown(mode) }}</span></span
          >
          <span :data-ui="`xml-count-${mode}`" class="font-mono tabular-nums text-muted-foreground">{{
            archive?.counts[mode] ?? 0
          }}</span>
        </Label>
      </div>
      <div class="grid min-w-0 grid-cols-3 gap-3 text-xs">
        <div class="space-y-1">
          <Label for="xml-start">{{ t("xmlImport.start") }}</Label>
          <Input id="xml-start" v-model="start" type="number" min="0" step="any" class="font-mono tabular-nums" />
        </div>
        <div class="space-y-1">
          <Label for="xml-end">{{ t("xmlImport.end") }}</Label>
          <Input
            id="xml-end"
            v-model="end"
            type="number"
            min="0"
            step="any"
            :placeholder="t('xmlImport.noEnd')"
            class="font-mono tabular-nums"
          />
        </div>
        <div class="space-y-1">
          <Label for="xml-duration">{{ t("xmlImport.duration") }}</Label>
          <Input
            id="xml-duration"
            v-model="duration"
            type="number"
            min="0.001"
            step="any"
            :disabled="!regular"
            class="font-mono tabular-nums"
          />
        </div>
        <div class="min-w-0 space-y-1">
          <Label for="xml-encoding">{{ t("dialogs.subtitleImport.encoding") }}</Label>
          <Select v-model="encoding">
            <SelectTrigger id="xml-encoding" class="w-full text-xs">
              <SelectValue>{{ encoding === "auto" ? autoEncodingLabel : encoding.toUpperCase() }}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="auto">{{ autoEncodingLabel }}</SelectItem>
              <SelectItem v-for="key in encodings" :key="key" :value="key">{{ key.toUpperCase() }}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div class="min-w-0 space-y-1">
          <Label for="xml-units">{{ t("xmlImport.units") }}</Label>
          <Select v-model="units" :disabled="!selected.advanced">
            <SelectTrigger id="xml-units" class="w-full text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem v-for="key in ['auto', 'ratio', 'pixels']" :key="key" :value="key">{{
                t(`xmlImport.${key}`)
              }}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div class="min-w-0 space-y-1">
          <Label for="xml-stage">{{ t("xmlImport.stage") }}</Label>
          <Select v-model="stage" :disabled="!selected.advanced && !regular">
            <SelectTrigger id="xml-stage" class="w-full font-mono text-xs tabular-nums"><SelectValue /></SelectTrigger>
            <SelectContent class="font-mono tabular-nums">
              <SelectItem value="560">560 × 420</SelectItem>
              <SelectItem value="672">672 × 438</SelectItem>
              <SelectItem value="project">{{
                t("xmlImport.canvas", { size: `${timeline.projectCanvas.width} × ${timeline.projectCanvas.height}` })
              }}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
      <div class="flex min-w-0 flex-wrap gap-x-4 gap-y-2">
        <Label for="xml-responsive" class="flex items-center gap-2 text-xs">
          <Switch id="xml-responsive" v-model="responsive" :disabled="!selected.advanced && !regular" />{{
            t("xmlImport.responsive")
          }}
        </Label>
        <Label for="xml-rebase" class="flex items-center gap-2 text-xs">
          <Switch id="xml-rebase" v-model="rebase" />{{ t("xmlImport.rebase") }}
        </Label>
        <Label for="xml-group" class="flex items-center gap-2 text-xs">
          <Switch id="xml-group" v-model="group" />{{ t("xmlImport.group") }}
        </Label>
      </div>
      <div class="min-w-0 space-y-1 rounded-sm border border-border bg-panel p-3 text-xs" aria-live="polite">
        <p v-if="failed" role="alert" class="text-destructive">{{ t("xmlImport.failed") }}</p>
        <p v-else-if="!options" class="text-destructive">{{ t("xmlImport.invalid") }}</p>
        <p v-else-if="!batch">{{ t("xmlImport.loading") }}</p>
        <p v-else-if="!count">{{ t("xmlImport.empty") }}</p>
        <p v-else class="font-mono tabular-nums" data-ui="xml-summary">
          {{ t("xmlImport.summary", { count, clips }) }}
        </p>
        <div v-for="(row, i) in preview" :key="i" class="flex gap-3">
          <span class="min-w-20 font-mono tabular-nums text-muted-foreground">{{ row.time }}s · {{ row.mode }}</span>
          <span class="truncate">{{ row.label }}</span>
        </div>
        <ul data-ui="xml-warnings" class="space-y-0.5 text-caution">
          <li v-if="timeline.effectScopeLocked">{{ t("xmlImport.locked") }}</li>
          <li v-if="archive?.usedFallback">{{ t("dialogs.subtitleImport.warnings.encodingFallback") }}</li>
          <li v-for="(amount, key) in batch?.warnings" :key="key">
            {{ t(`xmlImport.warnings.${key}`, { count: amount }) }}
          </li>
        </ul>
      </div>
      <DialogFooter>
        <Button variant="outline" @click="emit('close')">{{ t("app.cancel") }}</Button>
        <Button data-ui="xml-import-confirm" :disabled="!canImport" @click="confirmImport">{{
          t("dialogs.basImport.import")
        }}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

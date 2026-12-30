<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import { SlidersHorizontal, Ungroup } from "lucide-vue-next";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Slider } from "@/components/ui/slider";
import { basNameForClip } from "@/core/compiler";
import { visitTimelineClips } from "@/core/timelineGroups";
import { hasMultiplePathContours, parseViewBox, simplifySvgPath } from "@/core/svgPath";
import { useTimelineStore } from "@/stores/timeline";
import { confirmPathEdit } from "@/utils/pathActions";

const props = defineProps<{
  resourceId: string;
  clipId: string | null;
  d: string;
  viewBox?: string;
  locked?: boolean;
}>();
const { t } = useI18n();
const timeline = useTimelineStore();
const locked = computed(() => props.locked || (!!props.clipId && timeline.effectScopeLocked));
const compound = computed(() => props.clipId && hasMultiplePathContours(props.d));
const open = ref(false);
const tolerance = ref([0.25]);
const precision = ref(2);
const localTolerance = computed(() => {
  const box = parseViewBox(props.viewBox);
  return tolerance.value[0]! * (box ? Math.hypot(box[2], box[3]) / 100 : 1);
});
const draft = shallowRef<ReturnType<typeof simplifySvgPath>>(null);
const originals = new Map<SVGPathElement, string>();
let frame = 0;
let observer: MutationObserver | undefined;

// 母版预览只覆盖使用母版 d 的实例；同一资源的独立覆盖保持不变。
const selectors = computed(() => {
  const ids: string[] = [];
  if (props.clipId) ids.push(props.clipId);
  else {
    visitTimelineClips(timeline.tracks, clip => {
      if (clip.kind === "resource" && clip.resourceId === props.resourceId && !("d" in (clip.overrides ?? {}))) {
        ids.push(clip.id);
      }
    });
  }
  return ids.map(id => `.bas-danmaku-item--${basNameForClip(id)} svg path`).join(",");
});

function restore() {
  for (const [node, d] of originals) {
    if (node.isConnected) node.setAttribute("d", d);
  }
  originals.clear();
}

function paint() {
  const stage = document.getElementById("danmaku");
  if (!draft.value || !stage || !selectors.value) return restore();
  for (const node of originals.keys()) if (!node.isConnected) originals.delete(node);
  for (const node of stage.querySelectorAll<SVGPathElement>(selectors.value)) {
    if (!originals.has(node)) originals.set(node, node.getAttribute("d") ?? "");
    node.setAttribute("d", draft.value.d);
  }
}

function refresh() {
  frame = 0;
  draft.value = simplifySvgPath(props.d, props.viewBox, localTolerance.value, precision.value);
  paint();
}

function clear() {
  if (frame) cancelAnimationFrame(frame);
  frame = 0;
  observer?.disconnect();
  observer = undefined;
  restore();
  draft.value = null;
}

watch(open, visible => {
  if (!visible) return clear();
  tolerance.value = [0.25];
  precision.value = 2;
  const stage = document.getElementById("danmaku");
  if (stage) {
    observer = new MutationObserver(paint);
    observer.observe(stage, { childList: true, subtree: true });
  }
  refresh();
});
watch([localTolerance, precision], () => {
  if (open.value && !frame) frame = requestAnimationFrame(refresh);
});
watch([() => props.d, () => props.viewBox, () => props.clipId, () => props.resourceId, locked], () => {
  open.value = false;
});
onScopeDispose(clear);

function apply() {
  if (locked.value) return;
  if (frame) {
    cancelAnimationFrame(frame);
    refresh();
  }
  if (!draft.value) return;
  open.value = false;
  clear();
  timeline.simplifyPath(props.resourceId, props.clipId, localTolerance.value, precision.value);
}
</script>

<template>
  <Popover v-model:open="open">
    <PopoverTrigger as-child>
      <Button
        variant="outline"
        size="icon"
        data-ui="simplify-path"
        :disabled="locked || !d"
        :title="t('properties.identity.simplifyPath')"
        :aria-label="t('properties.identity.simplifyPath')"
      >
        <SlidersHorizontal />
      </Button>
    </PopoverTrigger>
    <PopoverContent align="end" class="w-64 space-y-3 p-3 text-xs" data-ui="simplify-panel">
      <div class="flex justify-between items-center">
        <span>{{ t("properties.identity.tolerance") }}</span>
        <span class="font-mono tabular-nums">{{ tolerance[0] }}{{ viewBox ? "%" : "" }}</span>
      </div>
      <Slider
        v-model="tolerance"
        :min="0"
        :max="5"
        :step="0.05"
        data-ui="simplify-tolerance"
        :aria-label="t('properties.identity.tolerance')"
      />
      <div class="flex items-center justify-between gap-1">
        <span class="min-w-0 truncate">{{ t("properties.identity.precision") }}</span>
        <div class="inline-flex gap-0.5 rounded-sm bg-muted p-0.5">
          <Button
            v-for="digit in [0, 1, 2, 3]"
            :key="digit"
            :data-ui="`simplify-precision-${digit}`"
            class="font-mono tabular-nums"
            size="icon-xs"
            :variant="digit === precision ? 'default' : 'ghost'"
            :aria-pressed="digit === precision"
            @click="precision = digit"
            >{{ digit }}</Button
          >
        </div>
      </div>
      <dl v-if="draft" data-ui="simplify-stats" class="grid grid-cols-[auto_1fr] gap-x-1 gap-y-1 text-muted-foreground">
        <dt>{{ t("properties.identity.nodes") }}</dt>
        <dd class="text-right font-mono tabular-nums">{{ draft.beforeNodes }} → {{ draft.afterNodes }}</dd>
        <dt>{{ t("properties.identity.characters") }}</dt>
        <dd class="text-right font-mono tabular-nums">{{ draft.beforeChars }} → {{ draft.afterChars }}</dd>
      </dl>
      <p v-else class="text-caution">{{ t("properties.identity.invalidSimplification") }}</p>
      <div class="flex justify-end gap-2">
        <Button size="sm" variant="ghost" @click="open = false">{{ t("app.cancel") }}</Button>
        <Button size="sm" data-ui="simplify-apply" :disabled="!draft || draft.d === d || locked" @click="apply">
          {{ t("properties.identity.applySimplification") }}
        </Button>
      </div>
    </PopoverContent>
  </Popover>
  <Button
    v-if="compound && clipId"
    variant="outline"
    size="icon"
    data-ui="split-subpaths"
    :disabled="locked"
    :title="t('menus.splitPaths')"
    :aria-label="t('menus.splitPaths')"
    @click="confirmPathEdit([clipId])"
  >
    <Ungroup />
  </Button>
</template>

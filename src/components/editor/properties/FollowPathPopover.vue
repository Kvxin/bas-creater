<script setup lang="ts">
import { computed, onScopeDispose, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Route } from "lucide-vue-next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ANIMATABLE_KEYS_BY_TYPE } from "@/core/danmuProperties";
import { EASING_PRESETS, type EasingPreset } from "@/core/easing";
import {
  collectFollowSources, FOLLOW_PRESETS, planFollowPath, vectorArcTables, type FollowPathOptions, type FollowPreset
} from "@/core/followPath";
import { clampKeyframeTime } from "@/core/keyframes";
import { useTimelineStore } from "@/stores/timeline";
import { useDanmuStore } from "@/stores/danmu";
import type { AnyDanmu } from "@/types/danmu";
import type { TimelineResourceClip } from "@/types/timeline";

const props = defineProps<{ clip: TimelineResourceClip; resource: AnyDanmu }>();
const timeline = useTimelineStore();
const danmus = useDanmuStore();
const { t } = useI18n();
const label = (key: string) => t(`properties.animation.follow.${key}`);
const open = ref(false);
const locked = computed(() => timeline.effectScopeLocked || timeline.isTrackLocked(props.clip.trackId));
const supportsRotation = computed(() => ANIMATABLE_KEYS_BY_TYPE[props.resource.type].includes("rotateZ"));
const reference = computed(() => props.clip.parentClipId ? timeline.parentReferenceSizes[props.clip.parentClipId] : timeline.projectCanvas);
const tab = ref("preset");
const preset = ref<FollowPreset["kind"]>("orbit");
const anchor = ref<FollowPreset["anchor"]>("center");
const sourceIndex = ref(0);
const subpath = ref<number>();
const easing = ref<EasingPreset>("linear");
const easingNames = ["linear", "ease", "easeIn", "easeOut", "easeInOut"];
const sampling = ref("adaptive");
const reverse = ref(false);
const orient = ref(false);
const size = () => reference.value ? Math.max(1, Math.round(Math.min(reference.value.width, reference.value.height) / 2)) : 1;
const fields = reactive({ width: size(), height: size(), rotation: 0, turns: 1, startMs: 0, endMs: props.clip.duration,
  startProgress: 0, endProgress: 100, tolerance: 1, segments: 24, offset: 0 });
const full = () => { fields.startMs = 0; fields.endMs = props.clip.duration; };
const fromPlayhead = () => {
  fields.startMs = clampKeyframeTime(timeline.currentTime - props.clip.startTime, props.clip.duration);
};
const sources = computed(() => open.value && tab.value === "path" ? collectFollowSources(timeline.rootTracks, danmus.danmus) : []);
const selected = computed(() => sources.value[sourceIndex.value]);
const subpaths = computed(() => selected.value && reference.value ? vectorArcTables(selected.value.path, reference.value) : []);
watch(subpaths, paths => { subpath.value = paths[0]?.index; });
const options = computed<FollowPathOptions | null>(() => {
  if (!open.value || locked.value || (tab.value === "path" && !selected.value)) return null;
  const { width, height, rotation, turns, startMs, endMs, startProgress, endProgress, offset, tolerance, segments } = fields;
  return {
    source: tab.value === "path" ? { ...selected.value!, subpathIndex: subpath.value }
      : { kind: preset.value, width, height, rotation, turns: preset.value === "arc" ? 1 : turns, anchor: anchor.value },
    startMs, endMs, startProgress, endProgress, reverse: reverse.value, easing: easing.value,
    autoOrient: supportsRotation.value && orient.value, offset: orient.value ? offset : 0,
    ...(sampling.value === "fixed" ? { segments } : { tolerance })
  };
});
const plan = computed(() => {
  if (locked.value) return "locked";
  if (props.clip.parentClipId && tab.value === "path") return "parent";
  if (!reference.value) return "unmeasured";
  return options.value ? planFollowPath(props.clip, props.resource, reference.value, options.value) : "empty";
});
const clearPreview = () => {
  if (timeline.followPreview?.clipId === props.clip.id) timeline.followPreview = null;
};
watch(plan, next => {
  if (typeof next === "string") clearPreview();
  else timeline.followPreview = next;
});
watch(locked, value => { if (value) open.value = false; });
watch(reference, (next, previous) => {
  if (next && !previous) fields.width = fields.height = size();
});
watch(() => props.clip.duration, full);
watch(() => timeline.navigationRevision, () => { open.value = false; });
onScopeDispose(clearPreview);
const apply = () => {
  if (options.value && typeof plan.value !== "string" && timeline.applyFollowPath(props.clip.id, options.value)) {
    open.value = false;
  }
};
const inputClass = "h-7 min-w-0 text-xs font-mono tabular-nums";
</script>

<template>
  <Popover v-model:open="open">
    <PopoverTrigger as-child>
      <Button type="button" variant="outline" size="icon-xs" class="disabled:pointer-events-auto disabled:cursor-not-allowed" data-ui="follow-path"
        :disabled="locked" :title="label(locked ? 'locked' : 'title')" :aria-label="label('title')">
        <Route class="size-3.5" />
      </Button>
    </PopoverTrigger>
    <PopoverContent side="left" :side-offset="-250" align="center" class="w-80 max-h-[calc(100vh-24px)] overflow-auto p-3 space-y-2 text-xs"
      data-ui="follow-panel" :aria-label="label('title')">
      <Tabs v-model="tab">
        <TabsList class="grid h-7 w-full grid-cols-2">
          <TabsTrigger v-for="key in ['path', 'preset']" :key="key" :value="key" class="text-xs" :data-ui="`follow-${key}-tab`">
            {{ label(key) }}
          </TabsTrigger>
        </TabsList>
      </Tabs>
      <template v-if="tab === 'path'">
        <Select v-if="sources.length" v-model="sourceIndex">
          <SelectTrigger class="h-7 w-full text-xs" data-ui="follow-source" :aria-label="label('path')"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem v-for="(s, i) in sources" :key="`${s.clip}-${s.id}`" :value="i">
              <span class="block max-w-64 truncate">{{ label(s.clip ? 'clip' : 'asset') }} {{ i + 1 }} · {{ s.name }}</span>
            </SelectItem>
          </SelectContent>
        </Select>
        <Select v-if="subpaths.length > 1" v-model="subpath">
          <SelectTrigger class="h-7 w-full text-xs" data-ui="follow-subpath" :aria-label="t('properties.animation.follow.subpath', { index: (subpath ?? 0) + 1 })"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem v-for="s in subpaths" :key="s.index" :value="s.index">
              {{ t('properties.animation.follow.subpath', { index: s.index + 1 }) }}
            </SelectItem>
          </SelectContent>
        </Select>
      </template>
      <template v-else>
        <div class="grid grid-cols-2 gap-2">
          <Select v-model="preset">
            <SelectTrigger class="h-7 text-xs" data-ui="follow-curve" :aria-label="label('preset')"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem v-for="kind in FOLLOW_PRESETS" :key="kind" :value="kind">{{ label(kind) }}</SelectItem></SelectContent>
          </Select>
          <Select v-model="anchor">
            <SelectTrigger class="h-7 text-xs" data-ui="follow-anchor" :aria-label="label('anchor')"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="center">{{ label(clip.parentClipId ? 'localCenter' : 'center') }}</SelectItem>
              <SelectItem value="current">{{ label('current') }}</SelectItem>
            </SelectContent>
          </Select>
          <label v-for="key in ['width', 'height', 'rotation', 'turns'] as const" :key="key" class="space-y-1 text-muted-foreground">
            <span>{{ label(key) }}</span>
            <Input v-model.number="fields[key]" type="number" :data-ui="`follow-${key}`" :class="inputClass"
              :min="key === 'rotation' ? undefined : 0.01" :max="key === 'turns' ? 20 : undefined"
              :disabled="key === 'turns' && preset === 'arc'" />
          </label>
        </div>
        <p v-if="clip.parentClipId" class="text-muted-foreground">{{ label('local') }}</p>
      </template>
      <div class="grid grid-cols-2 gap-2 border-t border-divider pt-2">
        <label v-for="key in ['startMs', 'endMs', 'startProgress', 'endProgress'] as const" :key="key" class="space-y-1 text-muted-foreground">
          <span>{{ label(key) }}</span>
          <Input v-model.number="fields[key]" type="number" :min="0" :max="key.endsWith('Ms') ? clip.duration : 100"
            :data-ui="`follow-${key}`" :class="inputClass" />
        </label>
        <Button type="button" size="sm" class="h-6 text-xs" variant="outline" data-ui="follow-playhead" @click="fromPlayhead">{{ label('playhead') }}</Button>
        <Button type="button" size="sm" class="h-6 text-xs" variant="outline" data-ui="follow-full" @click="full">{{ label('full') }}</Button>
      </div>
      <div class="grid grid-cols-2 items-center gap-2">
        <Select v-model="easing">
          <SelectTrigger class="h-7 text-xs" data-ui="follow-easing" :aria-label="label('easing')" :title="easing"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem v-for="(key, i) in EASING_PRESETS" :key="key" :value="key">
            {{ t(`properties.animation.easingPresets.${easingNames[i]}`) }}
          </SelectItem></SelectContent>
        </Select>
        <label class="inline-flex items-center gap-2"><Switch v-model="reverse" data-ui="follow-reverse" />{{ label('reverse') }}</label>
        <Select v-model="sampling">
          <SelectTrigger class="h-7 text-xs" data-ui="follow-sampling" :aria-label="label('sampling')"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem v-for="key in ['adaptive', 'fixed']" :key="key" :value="key">{{ label(key) }}</SelectItem></SelectContent>
        </Select>
        <label v-for="key in [sampling === 'adaptive' ? 'tolerance' : 'segments'] as const" :key="key" class="space-y-1 text-muted-foreground">
          <span>{{ label(key) }}</span>
          <Input v-model.number="fields[key]" type="number" :min="key === 'segments' ? 4 : 0.05" :max="key === 'segments' ? 60 : undefined"
            :step="key === 'segments' ? 1 : 0.1" :class="inputClass" :data-ui="`follow-${key}`" />
        </label>
        <template v-if="supportsRotation">
          <label class="inline-flex items-center gap-2"><Switch v-model="orient" data-ui="follow-orient" />{{ label('orient') }}</label>
          <label class="space-y-1 text-muted-foreground">
            <span>{{ label('offset') }}</span>
            <Input v-model.number="fields.offset" type="number" step="90" :disabled="!orient" data-ui="follow-offset" :class="inputClass" />
          </label>
        </template>
      </div>
      <div class="flex items-center justify-between gap-2 border-t border-divider pt-2">
        <span v-if="typeof plan === 'string'" class="text-caution" role="alert">{{ label(plan) }}</span>
        <span v-else class="font-mono tabular-nums text-muted-foreground">{{ t('properties.animation.follow.count', { count: plan.points.length - 1 }) }}</span>
        <Button type="button" size="sm" class="h-7 text-xs" data-ui="follow-apply" :disabled="typeof plan === 'string'" @click="apply">
          {{ t('properties.animation.repeatApply') }}
        </Button>
      </div>
    </PopoverContent>
  </Popover>
</template>

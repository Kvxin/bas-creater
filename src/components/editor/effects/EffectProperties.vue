<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ChevronUp, ChevronDown, Copy, Power, Trash2 } from "lucide-vue-next";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import ColorPicker from "@/components/ui/color-picker/ColorPicker.vue";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { effectCatalog } from "@/effects/registry";
import {
  effectText,
  isDynamicEffect,
  isEffectEnabled,
  matchesEffect,
  type EffectInstance,
  type EffectParams
} from "@/core/effects";
import { useTimelineStore } from "@/stores/timeline";

const props = defineProps<{ clipId: string; effect: EffectInstance; first: boolean; last: boolean; locked: boolean }>();
const { t, locale } = useI18n();
const timeline = useTimelineStore();
const plugin = computed(() => effectCatalog.value?.plugins.find(item => matchesEffect(item, props.effect)));
const title = computed(() => (plugin.value ? effectText(plugin.value.title, locale.value) : props.effect.pluginId));
const supportsSpan = computed(() => isDynamicEffect(props.effect));
const isActive = computed(() => timeline.isClipEffectActive(props.clipId, props.effect.id));
const isEnabled = computed(() => isEffectEnabled(props.effect));
const params = ref<EffectParams>({});
const committedParams = ref<EffectParams>({});
const errorMessage = ref("");
const spanStart = ref(props.effect.span[0]);
const spanDuration = ref(props.effect.span[1] - props.effect.span[0]);
const committedSpanStart = ref(props.effect.span[0]);
const committedSpanDuration = ref(props.effect.span[1] - props.effect.span[0]);
watch(
  () => props.effect,
  effect => {
    params.value = { ...effect.params };
    committedParams.value = { ...effect.params };
    spanStart.value = effect.span[0];
    spanDuration.value = effect.span[1] - effect.span[0];
    committedSpanStart.value = effect.span[0];
    committedSpanDuration.value = effect.span[1] - effect.span[0];
    errorMessage.value = "";
  },
  { immediate: true }
);
function applySpan() {
  const start = Number(spanStart.value);
  const duration = Number(spanDuration.value);
  if (!Number.isFinite(start) || !Number.isFinite(duration)) {
    errorMessage.value = t("effects.invalidSpan");
    spanStart.value = props.effect.span[0];
    spanDuration.value = props.effect.span[1] - props.effect.span[0];
    return;
  }
  try {
    timeline.updateEffectSpan(props.clipId, props.effect.id, [start, start + duration]);
    committedSpanStart.value = start;
    committedSpanDuration.value = duration;
    errorMessage.value = "";
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : String(error);
    spanStart.value = props.effect.span[0];
    spanDuration.value = props.effect.span[1] - props.effect.span[0];
  }
}

function apply() {
  if (!plugin.value) return;
  try {
    timeline.updateEffect(props.clipId, props.effect.id, plugin.value, params.value);
    committedParams.value = { ...params.value };
    errorMessage.value = "";
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : String(error);
  }
}

function updateParam(key: string, value: string | number) {
  params.value[key] = value;
  apply();
}

function rollbackDraft() {
  params.value = { ...committedParams.value };
  spanStart.value = committedSpanStart.value;
  spanDuration.value = committedSpanDuration.value;
  errorMessage.value = "";
}
</script>

<template>
  <li
    class="space-y-2 rounded-sm px-2 -mx-2 py-2 transition-colors"
    :class="[isActive ? 'bg-primary/[0.06]' : 'cursor-pointer hover:bg-accent/30', !isEnabled ? 'opacity-60' : '']"
    :data-effect-enabled="isEnabled ? 'true' : 'false'"
    :data-effect-instance="effect.id"
    :data-effect-active="isActive ? 'true' : 'false'"
    @click="timeline.selectClipEffect(clipId, effect.id)"
    @focusin="timeline.selectClipEffect(clipId, effect.id)"
  >
    <div class="flex items-center gap-1.5">
      <span
        class="size-1.5 shrink-0 rounded-full transition-colors"
        :class="isEnabled ? (isActive ? 'bg-primary' : 'bg-muted-foreground/35') : 'bg-muted-foreground/20'"
        aria-hidden="true"
      ></span>
      <span class="min-w-0 flex-1 truncate font-medium" :class="!isEnabled && 'text-muted-foreground'" :title="title">{{ title }}</span>
      <button
        type="button"
        class="ui-icon-button"
        :disabled="locked"
        :title="isEnabled ? t('effects.bypass') : t('effects.enable')"
        :aria-label="isEnabled ? t('effects.bypass') : t('effects.enable')"
        :aria-pressed="isEnabled"
        @click.stop="timeline.toggleEffectEnabled(clipId, effect.id)"
      >
        <Power />
      </button>
      <button
        type="button"
        class="ui-icon-button"
        :disabled="locked"
        :title="t('effects.duplicate')"
        :aria-label="t('effects.duplicate')"
        @click.stop="timeline.duplicateEffect(clipId, effect.id)"
      >
        <Copy />
      </button>
      <button
        type="button"
        class="ui-icon-button"
        :disabled="locked || first"
        :title="t('effects.up')"
        :aria-label="t('effects.up')"
        @click.stop="timeline.moveEffect(clipId, effect.id, -1)"
      >
        <ChevronUp />
      </button>
      <button
        type="button"
        class="ui-icon-button"
        :disabled="locked || last"
        :title="t('effects.down')"
        :aria-label="t('effects.down')"
        @click.stop="timeline.moveEffect(clipId, effect.id, 1)"
      >
        <ChevronDown />
      </button>
      <button
        type="button"
        class="ui-icon-button"
        :disabled="locked"
        :title="t('effects.remove')"
        :aria-label="t('effects.removeNamed', { name: title })"
        @click.stop="timeline.removeEffect(clipId, effect.id)"
      >
        <Trash2 />
      </button>
    </div>
    <form v-if="supportsSpan" class="space-y-2" @submit.prevent="applySpan">
      <div class="grid grid-cols-[minmax(0,1fr)_minmax(64px,0.9fr)] items-center gap-2">
        <Label :for="effect.id + '-start'" class="text-xs text-muted-foreground">{{ t("effects.start") }}</Label>
        <Input
          :id="effect.id + '-start'"
          v-model.number="spanStart"
          type="number"
          min="0"
          step="1"
          class="h-7 tabular-nums"
          :disabled="locked"
          @change="applySpan"
          @keydown.esc.prevent="rollbackDraft"
        />
      </div>
      <div class="grid grid-cols-[minmax(0,1fr)_minmax(64px,0.9fr)] items-center gap-2">
        <Label :for="effect.id + '-duration'" class="text-xs text-muted-foreground">{{ t("effects.duration") }}</Label>
        <Input
          :id="effect.id + '-duration'"
          v-model.number="spanDuration"
          type="number"
          min="1"
          step="1"
          class="h-7 tabular-nums"
          :disabled="locked"
          @change="applySpan"
          @keydown.esc.prevent="rollbackDraft"
        />
      </div>
    </form>
    <p v-else class="text-xs text-muted-foreground">{{ t("effects.staticFullClip") }}</p>
    <form v-if="plugin && Object.keys(plugin.params).length" @submit.prevent="apply">
      <fieldset :disabled="locked" class="space-y-2">
        <div
          v-for="(field, key) in plugin.params"
          :key="key"
          class="grid grid-cols-[minmax(0,1fr)_minmax(64px,0.9fr)] items-center gap-2"
        >
          <Label :for="effect.id + '-' + key" class="text-xs text-muted-foreground">{{
            effectText(field.label, locale)
          }}</Label>
          <Select
            v-if="field.type === 'select'"
            :model-value="String(params[key] ?? field.default)"
            :disabled="locked"
            @update:model-value="value => value != null && updateParam(String(key), String(value))"
          >
            <SelectTrigger :id="effect.id + '-' + key" size="sm" class="h-7 w-full text-xs" :data-effect-param="key">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-for="option in field.options" :key="option.value" :value="option.value">
                {{ effectText(option.label, locale) }}
              </SelectItem>
            </SelectContent>
          </Select>
          <Input
            v-else-if="field.type === 'number'"
            :id="effect.id + '-' + key"
            type="number"
            required
            class="h-7 tabular-nums"
            :data-effect-param="key"
            :step="field.step"
            :min="field.min"
            :max="field.max"
            :model-value="params[key]"
            @update:model-value="value => (params[key] = value === '' ? '' : Number(value))"
            @change="apply"
            @keydown.esc.prevent="rollbackDraft"
          />
          <ColorPicker
            v-else-if="field.type === 'color'"
            :model-value="String(params[key] ?? field.default)"
            :disabled="locked"
            :aria-label="effectText(field.label, locale)"
            @update:model-value="value => updateParam(String(key), value)"
          />
          <Input
            v-else
            :id="effect.id + '-' + key"
            type="text"
            class="h-7"
            :data-effect-param="key"
            :placeholder="field.type === 'string' && field.placeholder ? effectText(field.placeholder, locale) : undefined"
            :model-value="params[key]"
            @update:model-value="value => (params[key] = String(value))"
            @change="apply"
            @keydown.esc.prevent="rollbackDraft"
          />
        </div>
      </fieldset>
    </form>
    <p v-else-if="effectCatalog && !plugin" role="status" class="text-xs text-muted-foreground">
      {{ t("effects.unavailable", { version: effect.pluginVersion }) }}
    </p>
    <p v-if="errorMessage" role="alert" class="text-xs break-words text-destructive">{{ errorMessage }}</p>
  </li>
</template>

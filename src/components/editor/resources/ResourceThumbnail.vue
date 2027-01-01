<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { AudioLines, Pause, Play } from "lucide-vue-next";
import { Button } from "@/components/ui/button";
import { resolveButtonThumbnailStyle, resolvePathThumbnailProps, resolveTextThumbnailStyle } from "@/core/resourcePreview";
import { getItemName } from "@/utils/resourceUtils";
import type { AnyDanmu } from "@/types/danmu";
import type { AudioResource } from "@/types/resource";

const props = defineProps<{
  item: AnyDanmu | AudioResource;
  compact?: boolean;
  disabled: boolean;
  playing: boolean;
}>();
defineEmits<{ listen: [item: AudioResource] }>();
const { t } = useI18n();
const action = computed(() => t(props.playing ? "resources.pauseListening" : "resources.listen"));
const path = computed(() => props.item.type === "path" ? resolvePathThumbnailProps(props.item, props.compact ? 20 : 80) : null);
const label = computed(() => {
  if (props.item.type === "text") return resolveTextThumbnailStyle(props.item);
  if (props.item.type === "button") return resolveButtonThumbnailStyle(props.item);
  return null;
});
</script>

<template>
  <div data-ui="resource-thumbnail" class="stage relative flex shrink-0 items-center justify-center overflow-hidden rounded-sm"
    :class="compact ? 'size-5 text-[9px]' : 'mb-1 h-20 w-full text-sm'">
    <svg v-if="path" class="size-full" :viewBox="path.viewBox" aria-hidden="true">
      <path :d="path.d" :opacity="path.opacity" :fill="path.fill" :fill-opacity="path.fillOpacity"
        :stroke="path.stroke" :stroke-width="path.strokeWidth" :stroke-opacity="path.strokeOpacity" />
    </svg>
    <span v-else-if="label" aria-hidden="true" class="line-clamp-2 max-w-full whitespace-pre-wrap break-all text-center leading-tight"
      :class="{ 'rounded-sm px-1': item.type === 'button', 'py-0.5': item.type === 'button' && !compact }"
      :style="label.style">{{ label.label }}</span>
    <template v-else-if="item.type === 'audio-file'">
      <img v-if="item.coverUrl" :src="item.coverUrl" :alt="t('resources.coverAlt', { name: getItemName(item) })"
        draggable="false" class="size-full object-cover" />
      <AudioLines v-else :class="compact ? 'size-3.5' : 'size-7'" />
      <Button type="button" variant="secondary" :disabled="disabled" :title="action" :aria-label="action"
        class="absolute p-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100"
        :class="[compact ? 'inset-0 size-5' : 'bottom-1 left-1 size-7', playing ? 'bg-primary text-primary-foreground' : 'opacity-0']"
        @click.stop="$emit('listen', item)">
        <component :is="playing ? Pause : Play" class="size-3 fill-current" />
      </Button>
    </template>
  </div>
</template>

<style scoped>
.stage {
  color: var(--thumbnail-ink);
  background: repeating-conic-gradient(var(--thumbnail-check) 0% 25%, var(--thumbnail-stage) 0% 50%) 0 0 / 12px 12px;
}
</style>

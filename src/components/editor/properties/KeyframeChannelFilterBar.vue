<script setup lang="ts">
import { useI18n } from "vue-i18n";
import { getChannelDotClass } from "@/utils/keyframeChannelUi";
import type { PropertyKeyframeChannelId } from "@/types/timeline";

const props = defineProps<{
  channels: readonly PropertyKeyframeChannelId[];
  activeChannel: PropertyKeyframeChannelId | null;
  getChannelLabel: (channel: PropertyKeyframeChannelId) => string;
}>();

const emit = defineEmits<{
  (e: "select", channel: PropertyKeyframeChannelId | null): void;
}>();

const { t } = useI18n();
</script>

<template>
  <div v-if="props.channels.length > 0" class="flex flex-wrap gap-1" data-ui="animation-channel-filter">
    <button
      type="button"
      class="h-6 rounded-sm border px-2 text-[11px] font-medium transition-colors"
      :class="
        props.activeChannel === null
          ? 'border-primary/60 bg-primary/15 text-primary'
          : 'border-border bg-accent/40 text-muted-foreground hover:bg-accent hover:text-foreground'
      "
      data-channel-pill="all"
      @click="emit('select', null)"
    >
      {{ t("properties.animation.channelAll") }}
    </button>
    <button
      v-for="channel in props.channels"
      :key="channel"
      type="button"
      class="h-6 inline-flex items-center gap-1.5 rounded-sm border px-2 text-[11px] font-medium transition-colors"
      :class="
        props.activeChannel === channel
          ? 'border-primary/60 bg-primary/15 text-primary'
          : 'border-border bg-accent/40 text-muted-foreground hover:bg-accent hover:text-foreground'
      "
      :data-channel-pill="channel"
      @click="emit('select', channel)"
    >
      <span class="size-1.5 rounded-full shrink-0" :class="getChannelDotClass(channel)" aria-hidden="true"></span>
      <span>{{ props.getChannelLabel(channel) }}</span>
    </button>
  </div>
</template>

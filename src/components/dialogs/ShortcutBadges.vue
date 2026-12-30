<script setup lang="ts">
defineProps<{ badges: string[][] }>();
</script>

<template>
  <span class="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
    <template v-for="(combo, index) in badges" :key="index">
      <span v-if="index" aria-hidden="true">/</span>
      <kbd v-for="key in combo" :key="key" class="rounded-sm border border-border bg-surface px-1 font-mono tabular-nums text-foreground">{{ key }}</kbd>
    </template>
  </span>
</template>

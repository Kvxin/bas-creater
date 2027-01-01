<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Switch } from "@/components/ui/switch";
import { parseStartTimeInput } from "@/core/basImport";
import type { InsertBlankOptions } from "@/core/timelineTimeRipple";

const emit = defineEmits<{ close: []; insert: [deltaMs: number, options: InsertBlankOptions] }>();
const { t } = useI18n();
const duration = ref("2s");
const mode = ref<"keep" | "split">("keep");
const shiftMarkers = ref(true);
const deltaMs = computed(() => {
  const ms = parseStartTimeInput(duration.value);
  return ms && ms > 0 && Number.isSafeInteger(ms * 10) ? ms : null;
});
function submit() {
  if (!deltaMs.value) return;
  emit("insert", deltaMs.value, { mode: mode.value, shiftMarkers: shiftMarkers.value });
  emit("close");
}
</script>

<template>
  <Dialog :open="true" @update:open="!$event && emit('close')">
    <DialogContent class="sm:max-w-sm" data-ui="timeline-insert-dialog">
      <DialogHeader>
        <DialogTitle>{{ t("timeline.ripple.insert") }}</DialogTitle>
        <DialogDescription class="sr-only">{{ t("timeline.ripple.crossing") }}</DialogDescription>
      </DialogHeader>
      <form class="grid gap-4" @submit.prevent="submit">
        <div class="grid gap-1.5">
          <Label for="blank-duration">{{ t("timeline.ripple.duration") }}</Label>
          <Input id="blank-duration" v-model="duration" class="font-mono tabular-nums" autocomplete="off"
            :placeholder="t('timeline.ripple.example')" :aria-invalid="!deltaMs" />
          <p v-if="!deltaMs" role="alert" class="text-xs text-destructive">{{ t("timeline.ripple.invalidTime") }}</p>
        </div>
        <RadioGroup v-model="mode" :aria-label="t('timeline.ripple.crossing')">
          <Label v-for="value in ['keep', 'split']" :key="value" class="flex items-center gap-2">
            <RadioGroupItem :value="value" :data-ui="`blank-${value}`" />
            {{ t(`timeline.ripple.${value}`) }}
          </Label>
        </RadioGroup>
        <Label class="flex items-center gap-2">
          <Switch v-model="shiftMarkers" data-ui="blank-markers" />{{ t("timeline.ripple.markers") }}
        </Label>
        <DialogFooter>
          <Button type="button" variant="outline" @click="emit('close')">{{ t("app.cancel") }}</Button>
          <Button type="submit" data-ui="blank-submit" :disabled="!deltaMs">{{ t("timeline.ripple.confirm") }}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
</template>

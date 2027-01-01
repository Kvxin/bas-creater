import { defineStore } from "pinia";
import { ref } from "vue";
import { useTimelineStore } from "./timeline";

export const usePathTextDialog = defineStore("pathTextDialog", () => {
  const request = ref<{ clipId?: string; binId?: string | null } | null>(null);
  function open(target: NonNullable<typeof request.value>) {
    if (useTimelineStore().canInsertPathText(target.clipId ? [target.clipId] : [])) request.value = target;
  }
  return { request, open, close: () => { request.value = null; } };
});

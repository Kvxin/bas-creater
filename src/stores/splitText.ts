import { defineStore } from "pinia";
import { ref } from "vue";

export const useSplitTextStore = defineStore("splitText", () => {
  const visible = ref(false);
  const clipId = ref<string | null>(null);

  const open = (id: string) => {
    clipId.value = id;
    visible.value = true;
  };
  const close = () => {
    visible.value = false;
    clipId.value = null;
  };
  return { visible, clipId, open, close };
});

import { defineStore } from "pinia";
import { ref } from "vue";

export const useArrayCloneStore = defineStore("arrayClone", () => {
  const clipId = ref<string | null>(null);
  return { clipId };
});

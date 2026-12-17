import { defineStore } from "pinia";
import { ref, shallowRef } from "vue";

export const useSubtitleImportStore = defineStore("subtitleImport", () => {
  const visible = ref(false);
  const fileName = ref("");
  const bytes = shallowRef<Uint8Array | null>(null);
  const binId = ref<string | null>(null);

  const open = (payload: { fileName: string; bytes: Uint8Array; binId?: string | null }) => {
    fileName.value = payload.fileName;
    bytes.value = payload.bytes;
    binId.value = payload.binId ?? null;
    visible.value = true;
  };

  const close = () => {
    visible.value = false;
    bytes.value = null;
  };

  return {
    visible,
    fileName,
    bytes,
    binId,
    open,
    close
  };
});

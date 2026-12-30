<script setup lang="ts">
import { ref } from "vue";
import { useI18n } from "vue-i18n";
import {
  Search,
  MessageSquareText,
  SquareMousePointer,
  Waypoints,
  AudioLines,
  FileCode2,
  FileInput,
  Captions
} from "lucide-vue-next";
import { Button } from "@/components/ui/button";
import type { DanmuType } from "@/types/danmu";
import { pickDesktopAudio } from "@/services/storage/desktopProjectFile";

const props = defineProps<{
  searchQuery?: string;
  useDesktopReferences?: boolean;
}>();

const emit = defineEmits<{
  (e: "update:searchQuery", value: string): void;
  (e: "add-danmu", type: DanmuType): void;
  (e: "upload-audio", file: File, path?: string): void;
  (e: "import-svg", file: File): void;
  (e: "import-subtitle", file: File): void;
  (e: "import-xml", file: File): void;
}>();

const audioInputRef = ref<HTMLInputElement | null>(null);
const svgInputRef = ref<HTMLInputElement | null>(null);
const subtitleInputRef = ref<HTMLInputElement | null>(null);
const xmlInputRef = ref<HTMLInputElement | null>(null);

const handleXmlUpload = () => {
  const input = xmlInputRef.value;
  if (!input?.files?.[0]) return;
  emit("import-xml", input.files[0]);
  input.value = "";
};

const { t } = useI18n();

const triggerAudioUpload = async () => {
  if (props.useDesktopReferences) {
    try {
      const selected = await pickDesktopAudio();
      if (selected) emit("upload-audio", selected.file, selected.path);
    } catch (error) {
      console.error("Failed to select audio", error);
    }
    return;
  }
  audioInputRef.value?.click();
};

const handleAudioUpload = async (event: Event) => {
  const input = event.target as HTMLInputElement;
  if (input.files && input.files[0]) {
    const file = input.files[0];
    emit("upload-audio", file);

    // 重置 input 以便重复上传同一文件
    input.value = "";
  }
};

const triggerSvgImport = () => {
  svgInputRef.value?.click();
};

const handleSvgUpload = (event: Event) => {
  const input = event.target as HTMLInputElement;
  if (input.files && input.files[0]) {
    emit("import-svg", input.files[0]);
    input.value = "";
  }
};

const triggerSubtitleImport = () => {
  subtitleInputRef.value?.click();
};

const handleSubtitleUpload = (event: Event) => {
  const input = event.target as HTMLInputElement;
  if (input.files && input.files[0]) {
    emit("import-subtitle", input.files[0]);
    input.value = "";
  }
};
</script>

<template>
  <div class="flex flex-col bg-background shrink-0" data-ui="resources-header">
    <div class="panel-heading flex items-center justify-between gap-2 pl-3 pr-2">
      <span class="truncate">{{ t("resources.title") }}</span>
      <!-- 快捷添加按钮 -->
      <div class="flex gap-0.5">
        <button
          @click="emit('add-danmu', 'text')"
          class="size-7 rounded-sm inline-flex items-center justify-center hover:bg-accent text-muted-foreground hover:text-foreground transition-colors"
          :title="t('resources.addText')"
        >
          <MessageSquareText class="size-3.5" />
        </button>
        <button
          @click="emit('add-danmu', 'button')"
          class="size-7 rounded-sm inline-flex items-center justify-center hover:bg-accent text-muted-foreground hover:text-foreground transition-colors"
          :title="t('resources.addButton')"
        >
          <SquareMousePointer class="size-3.5" />
        </button>
        <button
          @click="emit('add-danmu', 'path')"
          class="size-7 rounded-sm inline-flex items-center justify-center hover:bg-accent text-muted-foreground hover:text-foreground transition-colors"
          :title="t('resources.addPath')"
        >
          <Waypoints class="size-3.5" />
        </button>
        <button
          @click="triggerSvgImport"
          data-ui="import-svg-btn"
          class="size-7 rounded-sm inline-flex items-center justify-center hover:bg-accent text-muted-foreground hover:text-foreground transition-colors"
          :title="t('resources.importSvg')"
          :aria-label="t('resources.importSvg')"
        >
          <FileCode2 class="size-3.5" />
        </button>
        <button
          @click="triggerSubtitleImport"
          data-ui="import-subtitle-btn"
          class="size-7 rounded-sm inline-flex items-center justify-center hover:bg-accent text-muted-foreground hover:text-foreground transition-colors"
          :title="t('resources.importSubtitle')"
          :aria-label="t('resources.importSubtitle')"
        >
          <Captions class="size-3.5" />
        </button>
        <button
          @click="triggerAudioUpload"
          class="size-7 rounded-sm inline-flex items-center justify-center hover:bg-accent text-muted-foreground hover:text-foreground transition-colors"
          :title="t('resources.uploadAudio')"
        >
          <AudioLines class="size-3.5" />
        </button>
        <!-- 隐藏的音频与 SVG 文件输入框 -->
        <input type="file" ref="audioInputRef" accept="audio/*,.opus" class="hidden" @change="handleAudioUpload" />
        <input
          type="file"
          ref="svgInputRef"
          accept=".svg,image/svg+xml"
          data-ui="import-svg-input"
          class="hidden"
          @change="handleSvgUpload"
        />
        <input
          type="file"
          ref="subtitleInputRef"
          accept=".srt,.lrc,.ass,.ssa"
          data-ui="import-subtitle-input"
          class="hidden"
          @change="handleSubtitleUpload"
        />
      </div>
    </div>
    <div class="relative mx-2 my-1.5 flex items-center gap-1">
      <Search class="size-3.5 absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground" />
      <input
        :value="searchQuery"
        @input="emit('update:searchQuery', ($event.target as HTMLInputElement).value)"
        type="text"
        :aria-label="t('resources.search')"
        :placeholder="t('resources.search')"
        class="h-7 min-w-0 flex-1 bg-input border border-border rounded-sm pl-7 pr-2 text-xs outline-none focus:border-primary"
      />
      <Button
        variant="ghost" size="icon" data-ui="import-xml-btn" class="text-muted-foreground"
        :title="t('xmlImport.title')" :aria-label="t('xmlImport.title')" @click="xmlInputRef?.click()"
      >
        <FileInput />
      </Button>
      <input type="file" ref="xmlInputRef" accept=".xml" data-ui="import-xml-input" class="hidden" @change="handleXmlUpload" />
    </div>
  </div>
</template>

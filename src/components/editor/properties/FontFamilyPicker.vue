<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { Check, LaptopMinimal, LoaderCircle } from "lucide-vue-next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  BAS_FONT_PRESETS,
  matchesFontFamilySearchQuery,
  normalizeBasFontFamily,
  type ProjectFontFamily
} from "@/core/fontFamily";
import {
  isLocalFontAccessSupported,
  loadLocalFonts,
  type LocalFontData,
  type LocalFontLoadStatus
} from "@/utils/localFonts";

const props = withDefaults(
  defineProps<{
    modelValue?: string;
    usedFamilies?: readonly ProjectFontFamily[];
    mixed?: boolean;
    disabled?: boolean;
    dataUi?: string;
  }>(),
  {
    modelValue: "",
    usedFamilies: () => [],
    mixed: false,
    disabled: false,
    dataUi: "font-family-picker"
  }
);

const emit = defineEmits<{
  (event: "update:modelValue", value: string): void;
}>();

const { t } = useI18n();
const isOpen = ref(false);
const search = ref("");
const localFonts = ref<LocalFontData[]>([]);
const isLoadingLocalFonts = ref(false);
const localFontStatus = ref<LocalFontLoadStatus | "idle">(
  isLocalFontAccessSupported() ? "idle" : "unsupported"
);
const hasLocalFontFailure = computed(
  () =>
    localFontStatus.value === "unsupported" ||
    localFontStatus.value === "permission-denied" ||
    localFontStatus.value === "error"
);

const normalizedValue = computed(() => normalizeBasFontFamily(props.modelValue) ?? "");
const visibleValue = computed(() =>
  props.mixed ? t("properties.style.fontPicker.mixed") : normalizedValue.value || "SimHei"
);
const matchesQuery = (value: string, displayLabel?: string) =>
  matchesFontFamilySearchQuery(value, search.value, displayLabel);

const projectFamilies = computed(() => props.usedFamilies.filter((family) => matchesQuery(family.value)));
const presetFamilies = computed(() =>
  BAS_FONT_PRESETS.filter(
    (preset) =>
      matchesQuery(preset.value, t(preset.labelKey)) &&
      !props.usedFamilies.some((family) => family.value === preset.value)
  )
);
const localFamilyValues = computed(() =>
  localFonts.value.filter((font) => matchesQuery(font.family) && !props.usedFamilies.some((family) => family.value === font.family))
);
const hasResults = computed(
  () => projectFamilies.value.length > 0 || presetFamilies.value.length > 0 || localFamilyValues.value.length > 0
);

const selectFamily = (raw: string) => {
  const normalized = normalizeBasFontFamily(raw);
  if (!normalized) return;
  emit("update:modelValue", normalized);
  isOpen.value = false;
  search.value = "";
};

const applyCustomFamily = () => {
  selectFamily(search.value);
};

const handleOpenChange = (open: boolean) => {
  isOpen.value = open;
  if (!open) search.value = "";
};

const requestLocalFonts = async () => {
  if (isLoadingLocalFonts.value) return;
  isLoadingLocalFonts.value = true;
  try {
    const result = await loadLocalFonts();
    localFonts.value = result.fonts;
    localFontStatus.value = result.status;
  } finally {
    isLoadingLocalFonts.value = false;
  }
};
</script>

<template>
  <Popover :open="isOpen" @update:open="handleOpenChange">
    <PopoverTrigger as-child>
      <Button
        :data-ui="props.dataUi"
        type="button"
        variant="outline"
        size="sm"
        class="h-7 min-w-0 flex-1 justify-start truncate px-2 text-xs font-normal"
        :disabled="props.disabled"
        :aria-label="t('properties.style.fontPicker.label')"
      >
        <span class="truncate" :style="{ fontFamily: normalizedValue || 'SimHei' }">{{ visibleValue }}</span>
      </Button>
    </PopoverTrigger>
    <PopoverContent align="start" class="w-80 p-2" data-ui="font-family-picker-popover">
      <div class="space-y-2">
        <Input
          v-model="search"
          :placeholder="t('properties.style.fontPicker.search')"
          class="h-7 text-xs"
          data-ui="font-family-picker-search"
          @keydown.enter.prevent="applyCustomFamily"
        />

        <div class="max-h-64 space-y-2 overflow-y-auto pr-1">
          <section v-if="projectFamilies.length > 0" class="space-y-1">
            <p class="px-1 text-[11px] text-muted-foreground">{{ t("properties.style.fontPicker.used") }}</p>
            <Button
              v-for="family in projectFamilies"
              :key="`project-${family.value}`"
              type="button"
              variant="ghost"
              size="sm"
              class="h-auto w-full justify-start gap-2 rounded-sm px-2 py-1.5 text-left text-xs font-normal"
              :style="{ fontFamily: family.value }"
              @click="selectFamily(family.value)"
            >
              <Check v-if="family.value === normalizedValue" class="size-3 shrink-0" />
              <span v-else class="size-3 shrink-0" />
              <span class="min-w-0 flex-1 truncate">{{ family.value }}</span>
              <span class="font-mono tabular-nums text-[10px] text-muted-foreground">{{ family.count }}</span>
            </Button>
          </section>

          <section v-if="presetFamilies.length > 0" class="space-y-1">
            <p class="px-1 text-[11px] text-muted-foreground">{{ t("properties.style.fontPicker.presets") }}</p>
            <Button
              v-for="family in presetFamilies"
              :key="`preset-${family.value}`"
              type="button"
              variant="ghost"
              size="sm"
              class="h-auto w-full justify-start gap-2 rounded-sm px-2 py-1.5 text-left text-xs font-normal"
              :style="{ fontFamily: family.value }"
              @click="selectFamily(family.value)"
            >
              <Check v-if="family.value === normalizedValue" class="size-3 shrink-0" />
              <span v-else class="size-3 shrink-0" />
              <span class="min-w-0 flex-1 truncate">{{ t(family.labelKey) }}</span>
              <span class="max-w-36 truncate text-[10px] text-muted-foreground">{{ family.value }}</span>
            </Button>
          </section>

          <section v-if="localFamilyValues.length > 0" class="space-y-1">
            <p class="px-1 text-[11px] text-muted-foreground">{{ t("properties.style.fontPicker.local") }}</p>
            <Button
              v-for="font in localFamilyValues"
              :key="`local-${font.family}`"
              type="button"
              variant="ghost"
              size="sm"
              class="h-auto w-full justify-start gap-2 rounded-sm px-2 py-1.5 text-left text-xs font-normal"
              :style="{ fontFamily: font.family }"
              @click="selectFamily(font.family)"
            >
              <Check v-if="font.family === normalizedValue" class="size-3 shrink-0" />
              <span v-else class="size-3 shrink-0" />
              <span class="min-w-0 flex-1 truncate">{{ font.family }}</span>
            </Button>
          </section>

          <p v-if="!hasResults && !hasLocalFontFailure" class="px-1 py-2 text-xs text-muted-foreground">
            {{ t("properties.style.fontPicker.noResults") }}
          </p>
          <p
            v-if="localFontStatus === 'unsupported'"
            class="px-1 py-2 text-xs text-muted-foreground"
            role="status"
            data-ui="font-family-picker-local-unavailable"
          >
            {{ t("properties.style.fontPicker.localUnavailable") }}
          </p>
          <p
            v-else-if="localFontStatus === 'permission-denied'"
            class="px-1 py-2 text-xs text-caution"
            role="status"
            data-ui="font-family-picker-local-permission-denied"
          >
            {{ t("properties.style.fontPicker.localPermissionDenied") }}
          </p>
          <p
            v-else-if="localFontStatus === 'error'"
            class="px-1 py-2 text-xs text-caution"
            role="status"
            data-ui="font-family-picker-local-error"
          >
            {{ t("properties.style.fontPicker.localError") }}
          </p>
        </div>

        <div class="flex items-center gap-1.5 border-t border-border/70 pt-2">
          <Button
            v-if="isLocalFontAccessSupported()"
            type="button"
            variant="ghost"
            size="sm"
            class="h-7 min-w-0 flex-1 justify-start px-2 text-xs"
            :disabled="isLoadingLocalFonts"
            @click="requestLocalFonts"
          >
            <LoaderCircle v-if="isLoadingLocalFonts" class="mr-1.5 size-3 animate-spin" />
            <LaptopMinimal v-else class="mr-1.5 size-3" />
            {{ isLoadingLocalFonts ? t("properties.style.fontPicker.loadingLocal") : t("properties.style.fontPicker.loadLocal") }}
          </Button>
          <Button type="button" variant="ghost" size="sm" class="h-7 px-2 text-xs" @click="selectFamily('SimHei')">
            {{ t("properties.style.fontPicker.reset") }}
          </Button>
        </div>
      </div>
    </PopoverContent>
  </Popover>
</template>

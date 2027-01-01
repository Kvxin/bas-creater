<script setup lang="ts">
import { computed, nextTick, onScopeDispose, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  AudioLines, Box, Camera, ChevronRight, CircleAlert, Contrast, Eye, EyeOff, Folder, GripVertical,
  Link2, ListTree, LockKeyhole, MessageSquareText, Pause, Search, SquareMousePointer, TriangleAlert, Waypoints
} from "lucide-vue-next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useSceneLayerDrag } from "@/composables/useSceneLayerDrag";
import { isClipActiveAtPlayhead } from "@/core/canvasZOrder";
import { buildActiveLayerStack, buildSceneHierarchyTree, buildSceneRelationsView,
  type SceneLayer, type SceneNode } from "@/core/sceneOutliner";
import { roundTimelineMs } from "@/core/timeline";
import { findClipLocation, findTrackLocation } from "@/core/timelineTracks";
import { useAudioStore } from "@/stores/audio";
import { useContextMenuStore } from "@/stores/contextMenu";
import { useDanmuStore } from "@/stores/danmu";
import { useTimelineStore } from "@/stores/timeline";

const { t, locale } = useI18n();
const timeline = useTimelineStore();
const danmu = useDanmuStore();
const audio = useAudioStore();
const menu = useContextMenuStore();
const views = ["layers", "outline", "relations"] as const;
const mode = ref<typeof views[number]>("layers");
const filters = { threeD: Box, linked: Link2, warnings: TriangleAlert };
const enabled = ref({ threeD: false, linked: false, warnings: false });
const search = ref("");
const collapsed = ref(new Set<string>());
const list = ref<HTMLElement | null>(null);
const tree = computed(() => buildSceneHierarchyTree(timeline.rootTracks, danmu.danmus));
const relations = computed(() => buildSceneRelationsView(tree.value));
const audioNames = computed(() => new Map(audio.audioResources.map(item => [item.id, item.name])));
const selected = computed(() => new Set(timeline.selectedClipIds));
const isSelected = (node: SceneNode) => node.clip ? selected.value.has(node.clip.id) : timeline.selectedTrackId === node.track.id;
const time = ref(0);
// 播放时解除对每帧时钟的订阅，显式 seek、切组或暂停时重新取根时刻。
watch([() => timeline.isPlaying, () => timeline.isPlaying ? timeline.playbackSeekRevision : timeline.currentTime,
  () => timeline.activeGroupOffsetMs], () => {
  time.value = roundTimelineMs(timeline.activeGroupOffsetMs + timeline.currentTime);
}, { immediate: true });
const layers = computed(() => mode.value === "layers"
  ? buildActiveLayerStack(tree.value, time.value, timeline.projectCanvas, timeline.cameraPreviewEnabled) : []);
const { start, insertion, blocked, cancel } = useSceneLayerDrag(list, layers);
function active(node: SceneNode): boolean {
  if (node.clip) return node.visible && isClipActiveAtPlayhead(node, time.value);
  return node.children.some(active);
}
watch([mode, search, enabled], () => {
  cancel();
  if (list.value) list.value.scrollTop = 0;
}, { deep: true });

const label = (node: SceneNode) => node.clip?.kind === "resource" && !node.clip.name
  ? audioNames.value.get(node.clip.resourceId) ?? node.name : node.name;
const icon = (node: SceneNode) => {
  if (node.clip?.kind === "camera" || node.track.kind === "camera") return Camera;
  if (node.clip?.kind === "group") return Folder;
  if (node.track.type === "audio") return AudioLines;
  if (node.resource) return { text: MessageSquareText, button: SquareMousePointer, path: Waypoints }[node.resource.type];
  return ListTree;
};
const warning = (node: SceneNode) => node.diagnosis?.issues.map(code => t(`properties.parentWarnings.${code}`)).join("\n");
const scope = (node: SceneNode) => node.clip?.kind === "camera" ? t(`camera.scope.${node.clip.scope ?? "track"}`) : "";
const range = (node: SceneNode) => `${node.startTime}–${roundTimelineMs(node.startTime + node.duration)} ms`;
const description = (node: SceneNode) => [node.groupLabel, node.track.name, node.clip && label(node), scope(node), range(node)]
  .filter(Boolean).join(" · ");
const matches = (node: SceneNode) => {
  if (enabled.value.threeD && !node.clip?.threeD && node.clip?.kind !== "camera" && node.clip?.cameraPassthrough !== false) return false;
  if (enabled.value.linked && !node.linked) return false;
  if (enabled.value.warnings && !node.diagnosis?.issues.length) return false;
  const query = search.value.trim().toLowerCase();
  return !query || [label(node), node.groupLabel, node.track.name, node.clip?.id, node.resource?.name,
    node.resource?.type === "text" ? node.resource.content : node.resource?.type === "button" ? node.resource.text : ""]
    .some(value => value?.toLowerCase().includes(query));
};

interface Row {
  key: string;
  node: SceneNode;
  depth: number;
  layer?: SceneLayer;
  camera?: string;
  expandable?: boolean;
}

const sections = computed(() => {
  if (mode.value === "layers") {
    const rows: Row[] = layers.value.filter(item => matches(item.node)).map(layer => ({
      key: layer.clipId, node: layer.node, layer, depth: layer.depth
    }));
    return [{ title: "", rows }];
  }
  const filtering = search.value.trim() || Object.values(enabled.value).some(Boolean);
  function flatten(nodes: SceneNode[], prefix: string, depth = 0, camera?: string): Row[] {
    const result: Row[] = [];
    for (const node of nodes) {
      const key = `${prefix}/${node.clip?.id ?? node.track.id}`;
      const children = flatten(node.children, key, depth + 1, node.clip?.kind === "camera" ? node.clip.id : undefined);
      if (filtering && !children.length && !matches(node)) continue;
      result.push({ key, node, depth, camera, expandable: children.length > 0 });
      if (!collapsed.value.has(key)) result.push(...children);
    }
    return result;
  }
  if (mode.value === "outline") return [{ title: "", rows: flatten(tree.value.roots, "outline") }];
  const view = relations.value;
  return [
    { title: t("outliner.linked"), rows: flatten(view.parents, "parents") },
    { title: t("outliner.cameras"), rows: flatten(view.cameras, "cameras") },
    { title: t("outliner.isolated"), rows: flatten(view.isolated, "isolated") }
  ].filter(section => section.rows.length);
});
watch([search, enabled], () => collapsed.value.clear(), { deep: true });

// 时间轴导航会在 nextTick 复原每个分组的滚动位置。之后再揭示选区，避免改动工程里的子轨展开态。
let revealFrame = 0;
onScopeDispose(() => cancelAnimationFrame(revealFrame));
function reveal(node: SceneNode) {
  cancelAnimationFrame(revealFrame);
  revealFrame = requestAnimationFrame(() => {
    const parent = findTrackLocation(timeline.tracks, node.track.id)?.parentTrack;
    const lane = document.getElementById(`timeline-track-row-${node.track.id}`) ??
      (parent && document.getElementById(`timeline-track-row-${parent.id}`));
    const clip = node.clip && lane?.querySelector(`[data-clip-id="${CSS.escape(node.clip.id)}"]`);
    (clip ?? lane)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  });
}

function choose(node: SceneNode, additive = false) {
  const rootTime = roundTimelineMs(timeline.activeGroupOffsetMs + timeline.currentTime);
  if (node.clip) {
    if (additive && findClipLocation(timeline.tracks, node.clip.id)) {
      timeline.toggleClipSelection(node.clip.id);
      reveal(node);
      return;
    }
    if (!timeline.locateAndSelectClip(node.clip.id)) return;
  } else {
    timeline.switchGroupView(node.groupPath);
    timeline.selectTrack(node.track.id);
  }
  const target = node.clip && !isClipActiveAtPlayhead(node, rootTime) ? node.startTime : rootTime;
  timeline.setCurrentTime(roundTimelineMs(target - timeline.activeGroupOffsetMs));
  reveal(node);
}

function enter(node: SceneNode) {
  if (node.clip?.kind !== "group") return;
  choose(node);
  timeline.enterGroup(node.clip.id);
}

const renaming = ref("");
const draft = ref("");
function finishRename() {
  if (renaming.value && draft.value.trim()) timeline.updateClip(renaming.value, { name: draft.value.trim() });
  renaming.value = "";
}
async function context(event: MouseEvent, node: SceneNode) {
  const clip = node.clip;
  if (!clip || !selected.value.has(clip.id)) choose(node);
  // 切换分组时，时间轴会收起旧作用域的菜单。等导航处理完再打开新菜单。
  await nextTick();
  if (!list.value) return;
  if (!clip) {
    menu.show(event, node.track.kind ? "subtrack-header" : "track-header", { id: node.track.id });
    return;
  }
  const menuId = clip.kind === "group" ? "timeline-group-clip" : clip.kind === "camera" ? "timeline-camera-clip"
    : node.track.type === "audio" ? "timeline-audio-clip" : "timeline-clip";
  menu.show(event, menuId, clip, { "group.rename": () => {
    if (node.locked) return;
    draft.value = clip.name ?? "";
    renaming.value = clip.id;
    nextTick(() => list.value?.querySelector<HTMLInputElement>("[data-ui='scene-rename']")?.select());
  } });
}
</script>

<template>
  <div data-ui="scene-outliner" :data-frame="time" class="relative flex min-w-0 flex-1 flex-col bg-background text-xs"
    @pointerdown.capture="blocked = false">
    <div class="space-y-1.5 border-b border-divider p-2">
      <div class="flex rounded-md bg-surface p-0.5">
        <Button v-for="view in views" :key="view" size="sm" class="min-w-0 flex-1 px-1 transition-colors"
          :variant="mode === view ? 'secondary' : 'ghost'" :aria-pressed="mode === view" :data-view="view"
          :title="t(`outliner.${view}`)" @click="mode = view">
          <span class="truncate">{{ t(`outliner.${view}`) }}</span>
        </Button>
      </div>
      <div class="flex items-center gap-0.5">
        <div class="relative min-w-0 flex-1">
          <Search class="pointer-events-none absolute top-1.5 left-2 size-3.5 text-muted-foreground" />
          <Input v-model="search" class="h-7 bg-input pl-7 text-xs" data-ui="scene-search" type="search"
            :placeholder="t('outliner.search')" :aria-label="t('outliner.search')" />
        </div>
        <Button v-for="(symbol, key) in filters" :key="key" size="icon-xs" variant="ghost" :data-filter="key"
          class="transition-colors" :class="enabled[key] ? 'bg-accent text-primary' : 'text-muted-foreground'"
          :title="t(`outliner.${key}`)" :aria-label="t(`outliner.${key}`)" :aria-pressed="enabled[key]"
          @click="enabled[key] = !enabled[key]">
          <component :is="symbol" />
        </Button>
        <span v-if="timeline.isPlaying" :title="t('outliner.frozen')">
          <Pause class="size-3 shrink-0 text-muted-foreground" :aria-label="t('outliner.frozen')" />
        </span>
      </div>
    </div>
    <div ref="list" class="min-h-0 flex-1 overflow-x-hidden overflow-y-auto py-1" data-ui="scene-list">
      <p v-if="!sections.some(section => section.rows.length)" class="p-4 text-center text-muted-foreground">
        {{ mode === 'layers' && !layers.length ? t('outliner.noLayers') : t('outliner.empty') }}
      </p>
      <div v-for="section in sections" :key="section.title">
        <div v-if="section.title" class="flex h-7 items-center gap-1 px-2 font-medium text-muted-foreground">
          <span class="truncate">{{ section.title }}</span>
          <span v-if="section.title === t('outliner.linked') && relations.issues.length"
            :title="t('outliner.issues', { count: relations.issues.length })" class="font-mono text-caution tabular-nums">
            {{ relations.issues.length }}
          </span>
        </div>
        <!-- 游标拖动时只更新活跃、透明度或显示状态变化的行。 -->
        <div v-for="{ key, node, depth, layer, camera, expandable } in section.rows" :key="key"
          v-memo="[node, locale, label(node), depth, node.clip?.threeD, expandable, collapsed.has(key), renaming,
            isSelected(node), !layer && active(node), layer?.zIndex, layer?.transparent && layer.effectiveOpacity,
            node.track.solo, node.track.visible, node.clip?.scope, timeline.isPlaying,
            insertion?.id === node.clip?.id ? insertion : null, blocked, draft]"
          :data-scene-clip="node.clip?.id" :data-scene-track="!node.clip ? node.track.id : undefined"
          :data-active="!!layer || active(node)"
          :data-camera-target="camera" :data-depth="depth" :title="description(node)"
          class="relative mx-1 flex h-7 items-center gap-0.5 rounded-sm pr-1 hover:bg-accent"
          :class="[isSelected(node) && (node.clip ? 'bg-primary/15' : 'bg-secondary'),
            !node.visible && 'text-muted-foreground', blocked && insertion?.id === node.clip?.id && 'bg-destructive/15']"
          :style="{ paddingLeft: `${Math.min(depth, 7) * 9}px` }"
          @contextmenu.prevent.stop="context($event, node)"
          @click.self="choose(node, $event.ctrlKey || $event.metaKey)">
          <span v-if="insertion && insertion.id === node.clip?.id && !blocked" data-ui="layer-insertion"
            class="pointer-events-none absolute inset-x-0 h-px bg-primary" :class="insertion.before ? 'top-0' : 'bottom-0'" />
          <Button v-if="layer" size="icon-xs" variant="ghost" data-ui="layer-grip"
            class="w-4 touch-none cursor-grab text-muted-foreground transition-none active:cursor-grabbing"
            :disabled="node.locked || timeline.isPlaying" :title="t('outliner.move')" :aria-label="t('outliner.move')"
            @pointerdown="start($event, layer)"><GripVertical /></Button>
          <Button v-else-if="expandable" variant="ghost" size="icon-xs" class="w-4 transition-colors"
            :aria-expanded="!collapsed.has(key)" :title="collapsed.has(key) ? t('outliner.expand') : t('outliner.collapse')"
            :aria-label="collapsed.has(key) ? t('outliner.expand') : t('outliner.collapse')"
            @click="collapsed.has(key) ? collapsed.delete(key) : collapsed.add(key)">
            <ChevronRight :class="!collapsed.has(key) && 'rotate-90'" />
          </Button>
          <span v-else class="w-4 shrink-0" />
          <Input v-if="node.clip && renaming === node.clip.id" v-model="draft" data-ui="scene-rename"
            class="h-6 min-w-0 flex-1" :aria-label="t('common.rename')" @blur="finishRename"
            @keydown.enter.prevent="finishRename" @keydown.esc.stop="renaming = ''" />
          <Button v-else data-ui="scene-select" size="sm" variant="ghost" class="min-w-0 flex-1 justify-start gap-1 px-0.5 transition-none"
            :aria-label="label(node)" :aria-pressed="isSelected(node)" :title="description(node)"
            @click="choose(node, $event.ctrlKey || $event.metaKey)"
            @dblclick="enter(node)">
            <component :is="icon(node)" class="shrink-0" :class="!layer && active(node) ? 'text-primary' : 'text-muted-foreground'"
              :aria-label="!layer && active(node) ? t('outliner.active') : undefined" />
            <span class="truncate">{{ label(node) }}</span>
          </Button>
          <span v-if="node.clip?.kind === 'camera'" class="max-w-16 truncate text-muted-foreground">{{ scope(node) }}</span>
          <span v-if="node.inherited" class="max-w-14 truncate text-primary" :title="t('outliner.inherited')">{{ t('outliner.inherited') }}</span>
          <span v-if="node.clip?.threeD" class="font-mono text-primary tabular-nums">{{ t('outliner.threeD') }}</span>
          <span v-if="!node.clip && node.track.solo" class="text-constructive">{{ t('outliner.solo') }}</span>
          <span v-if="layer?.transparent" :title="t('outliner.opacity', { value: +(layer.effectiveOpacity * 100).toFixed(2) })">
            <Contrast class="size-3 text-muted-foreground" />
          </span>
          <Button v-if="node.diagnosis?.issues.length" variant="ghost" size="icon-xs" data-ui="scene-warning"
            :class="node.diagnosis.status === 'error' ? 'text-destructive' : 'text-caution'" class="w-4 transition-colors"
            :title="warning(node)" :aria-label="warning(node)" @click="choose(node)">
            <CircleAlert v-if="node.diagnosis.status === 'error'" /><TriangleAlert v-else />
          </Button>
          <span v-if="node.locked" :title="t('outliner.locked')"><LockKeyhole class="size-3 text-muted-foreground" /></span>
          <span v-if="layer" class="max-w-14 min-w-5 truncate text-right font-mono tabular-nums" :title="String(layer.zIndex)"
            @click="choose(node, $event.ctrlKey || $event.metaKey)">{{ layer.zIndex }}</span>
          <Button v-if="layer || (!node.clip && node.track.type !== 'audio')" size="icon-xs" variant="ghost"
            class="w-5 text-muted-foreground transition-colors" data-ui="scene-visibility" :aria-pressed="node.track.visible"
            :title="node.track.visible ? t('timeline.track.hide') : t('timeline.track.show')"
            :aria-label="node.track.visible ? t('timeline.track.hide') : t('timeline.track.show')"
            @click="timeline.toggleTrackVisibility(node.track.id, node.groupPath)">
            <Eye v-if="node.track.visible" /><EyeOff v-else />
          </Button>
          <span v-else-if="!node.visible" :title="t('outliner.hidden')"><EyeOff class="size-3" /></span>
        </div>
      </div>
    </div>
    <div v-if="blocked" role="status" class="pointer-events-none absolute inset-x-1 bottom-1 rounded bg-popover p-2 text-destructive">
      {{ t('outliner.blocked') }}
    </div>
  </div>
</template>

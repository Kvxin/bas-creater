import { computed, inject, provide, shallowRef, type InjectionKey } from "vue";
import { previewNumericClip, projectInspectorTracks, type NumericEditTarget } from "@/core/inspectorPreview";
import { getKeyframeToleranceMs } from "@/core/timeline";
import { useDanmuStore } from "@/stores/danmu";
import { useTimelineStore } from "@/stores/timeline";
import type { AnyDanmu } from "@/types/danmu";
import type { TimelineClip } from "@/types/timeline";

interface InspectorDraft {
  clips: Map<string, TimelineClip>;
  resource?: AnyDanmu;
}

const key: InjectionKey<ReturnType<typeof createInspectorPreview>> = Symbol("inspectorPreview");

function createInspectorPreview() {
  const timeline = useTimelineStore();
  const assets = useDanmuStore();
  const draft = shallowRef<InspectorDraft>();
  const rootTracks = computed(() => draft.value
    ? projectInspectorTracks(timeline.rootTracks, draft.value.clips, timeline.activeGroupPath)
    : timeline.rootTracks);
  const tracks = computed(() => timeline.activeGroupPath.length && draft.value
    ? projectInspectorTracks(timeline.tracks, draft.value.clips)
    : timeline.activeGroupPath.length ? timeline.tracks : rootTracks.value);
  const danmus = computed(() => {
    const resource = draft.value?.resource;
    return resource ? assets.danmus.map(item => item.id === resource.id ? resource : item) : assets.danmus;
  });
  return { draft, tracks, rootTracks, danmus };
}

export function provideInspectorPreview() {
  provide(key, createInspectorPreview());
}

export function useInspectorPreview() {
  const preview = inject(key);
  if (!preview) throw new Error("Missing inspector preview context");
  return preview;
}

export function useNumericPreview(targets: () => readonly NumericEditTarget[]) {
  const { draft } = useInspectorPreview();
  const timeline = useTimelineStore();
  return (field: string, value: number | null, percent = false) => {
    if (value === null) {
      draft.value = undefined;
      return;
    }
    const next: InspectorDraft = { clips: new Map() };
    const formatted = percent ? `${value}%` : value;
    const tolerance = getKeyframeToleranceMs(timeline.fps);
    for (const target of targets()) {
      if (!target.clip && target.resource) {
        next.resource = { ...target.resource, [field]: formatted };
      } else if (target.clip && !timeline.effectScopeLocked && !timeline.isTrackLocked(target.clip.trackId)) {
        const clip = previewNumericClip(target, field, formatted, timeline.currentTime, tolerance, timeline.autoKeyframe);
        if (clip) next.clips.set(clip.id, clip);
      }
    }
    draft.value = next;
  };
}

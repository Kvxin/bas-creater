import type { AnyDanmu } from "@/types/danmu";
import type { TimelineClip, TimelineResourceClip, TimelineTrack } from "@/types/timeline";

export type TimelineSearchScope = "project" | "currentGroup";
export type TimelineSearchField = "content" | "text" | "keyframeContent" | "keyframeText" | "clipName" | "resourceName";

export interface TimelineSearchOptions {
  caseSensitive?: boolean;
  wholeWord?: boolean;
  scope?: TimelineSearchScope;
  currentGroupPath?: readonly string[];
}

export interface TimelineSearchMatch {
  clipId: string;
  resourceId?: string;
  groupPath: string[];
  globalStartTimeMs: number;
  localTimeMs?: number;
  field: TimelineSearchField;
  keyframeId?: string;
  previewText: string;
  occurrenceCount: number;
  locked: boolean;
  replaceable: boolean;
  value: string;
}

export interface TimelineTextReplaceResult {
  changed: boolean;
  nextValue: string;
  replacementCount: number;
}

type SearchableResource = { id: string; name?: string; content?: unknown; text?: unknown };

const getEffectiveText = (clip: TimelineResourceClip, resource: SearchableResource, field: "content" | "text") => {
  const resourceValue = field === "content" ? resource.content : resource.text;
  const overrideValue = (clip.overrides as Record<string, unknown> | undefined)?.[field];
  const value = overrideValue ?? resourceValue;
  return typeof value === "string" ? value : null;
};

const normalize = (value: string, caseSensitive: boolean) => (caseSensitive ? value : value.toLocaleLowerCase());

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const wordCharacterPattern = /[\p{L}\p{N}_]/u;

const isWordCharacter = (value: string | undefined) => Boolean(value && wordCharacterPattern.test(value));

const findWholeWordRanges = (value: string, query: string, caseSensitive: boolean): Array<[number, number]> => {
  if (!query) return [];
  const pattern = new RegExp(escapeRegExp(query), caseSensitive ? "gu" : "giu");
  const ranges: Array<[number, number]> = [];
  for (const match of value.matchAll(pattern)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    const startsWithWord = isWordCharacter(query[0]);
    const endsWithWord = isWordCharacter(query[query.length - 1]);
    if (startsWithWord && isWordCharacter(value[start - 1])) continue;
    if (endsWithWord && isWordCharacter(value[end])) continue;
    ranges.push([start, end]);
  }
  return ranges;
};

const buildMatcher = (query: string, options: TimelineSearchOptions) => {
  const normalizedQuery = normalize(query, Boolean(options.caseSensitive));
  if (!options.wholeWord) {
    return {
      count(value: string) {
        const haystack = normalize(value, Boolean(options.caseSensitive));
        let count = 0;
        let from = 0;
        while (from <= haystack.length - normalizedQuery.length) {
          const index = haystack.indexOf(normalizedQuery, from);
          if (index < 0) break;
          count += 1;
          from = index + Math.max(1, normalizedQuery.length);
        }
        return count;
      },
      replace(value: string, replacement: string) {
        return value.split(options.caseSensitive ? query : new RegExp(escapeRegExp(query), "gi")).join(replacement);
      }
    };
  }

  return {
    count(value: string) {
      return findWholeWordRanges(value, query, Boolean(options.caseSensitive)).length;
    },
    replace(value: string, replacement: string) {
      const ranges = findWholeWordRanges(value, query, Boolean(options.caseSensitive));
      let nextValue = value;
      for (let index = ranges.length - 1; index >= 0; index -= 1) {
        const [start, end] = ranges[index]!;
        nextValue = `${nextValue.slice(0, start)}${replacement}${nextValue.slice(end)}`;
      }
      return nextValue;
    }
  };
};

const isSamePath = (left: readonly string[], right: readonly string[]) =>
  left.length === right.length && left.every((id, index) => id === right[index]);

const createMatch = (
  query: string,
  value: string,
  base: Omit<TimelineSearchMatch, "previewText" | "occurrenceCount" | "value">,
  options: TimelineSearchOptions
): TimelineSearchMatch | null => {
  if (!query || !value) return null;
  const matcher = buildMatcher(query, options);
  const occurrenceCount = matcher.count(value);
  if (occurrenceCount === 0) return null;
  const previewStart = Math.max(
    0,
    normalize(value, Boolean(options.caseSensitive)).indexOf(normalize(query, Boolean(options.caseSensitive))) - 24
  );
  const previewText = value.slice(previewStart, Math.min(value.length, previewStart + Math.max(80, query.length + 48)));
  return { ...base, previewText, occurrenceCount, value };
};

const visitSearchEntries = (
  tracks: readonly TimelineTrack[],
  visit: (clip: TimelineClip, track: TimelineTrack, groupPath: string[], offsetMs: number, locked: boolean) => void,
  groupPath: string[] = [],
  offsetMs = 0,
  ancestorLocked = false
) => {
  for (const parentTrack of tracks) {
    for (const track of [parentTrack, ...(parentTrack.subTracks ?? [])]) {
      const locked = ancestorLocked || Boolean(track.locked || (track !== parentTrack && parentTrack.locked));
      for (const clip of track.clips) {
        visit(clip, track, groupPath, offsetMs, locked);
        if (clip.kind === "group") {
          visitSearchEntries(clip.tracks, visit, [...groupPath, clip.id], offsetMs + clip.startTime, locked);
        }
      }
    }
  }
};

const fieldOrder: Record<TimelineSearchField, number> = {
  content: 0,
  text: 0,
  keyframeContent: 1,
  keyframeText: 1,
  clipName: 2,
  resourceName: 3
};

/** Search user-visible text and names across all timeline scopes without mutating the project tree. */
export const searchTimelineMatches = (
  rootTracks: readonly TimelineTrack[],
  resources: readonly AnyDanmu[],
  query: string,
  options: TimelineSearchOptions = {}
): TimelineSearchMatch[] => {
  const trimmedQuery = query.trim();
  if (!trimmedQuery) return [];
  const resourceById = new Map(resources.map(resource => [resource.id, resource] as const));
  const matches: TimelineSearchMatch[] = [];
  const clipVisitOrder = new Map<string, number>();
  let nextClipVisitOrder = 0;
  const scope = options.scope ?? "project";
  const currentGroupPath = options.currentGroupPath ?? [];
  visitSearchEntries(rootTracks, (clip, _track, groupPath, offset, locked) => {
    if (scope === "currentGroup" && !isSamePath(groupPath, currentGroupPath)) return;
    if (!clipVisitOrder.has(clip.id)) clipVisitOrder.set(clip.id, nextClipVisitOrder++);

    const globalStartTimeMs = offset + clip.startTime;
    if (clip.kind === "group") {
      const match = createMatch(
        trimmedQuery,
        clip.name ?? "",
        {
          clipId: clip.id,
          groupPath: [...groupPath],
          globalStartTimeMs,
          field: "clipName",
          locked,
          replaceable: false
        },
        options
      );
      if (match) matches.push(match);
      return;
    }
    if (clip.kind === "camera") {
      const match = createMatch(
        trimmedQuery,
        clip.name ?? "",
        {
          clipId: clip.id,
          groupPath: [...groupPath],
          globalStartTimeMs,
          field: "clipName",
          locked,
          replaceable: false
        },
        options
      );
      if (match) matches.push(match);
      return;
    }

    const resource = resourceById.get(clip.resourceId);
    if (!resource) return;
    const clipName = clip.name?.trim();
    const resourceName = resource.name?.trim();
    if (clipName) {
      const match = createMatch(
        trimmedQuery,
        clipName,
        {
          clipId: clip.id,
          resourceId: clip.resourceId,
          groupPath: [...groupPath],
          globalStartTimeMs,
          field: "clipName",
          locked,
          replaceable: false
        },
        options
      );
      if (match) matches.push(match);
    }
    if (resourceName && resourceName !== clipName) {
      const match = createMatch(
        trimmedQuery,
        resourceName,
        {
          clipId: clip.id,
          resourceId: clip.resourceId,
          groupPath: [...groupPath],
          globalStartTimeMs,
          field: "resourceName",
          locked,
          replaceable: false
        },
        options
      );
      if (match) matches.push(match);
    }

    for (const field of ["content", "text"] as const) {
      const value = getEffectiveText(clip, resource, field);
      if (!value) continue;
      const match = createMatch(
        trimmedQuery,
        value,
        {
          clipId: clip.id,
          resourceId: clip.resourceId,
          groupPath: [...groupPath],
          globalStartTimeMs,
          field,
          locked,
          replaceable: true
        },
        options
      );
      if (match) matches.push(match);
    }

    for (const keyframe of clip.keyframes ?? []) {
      for (const field of ["content", "text"] as const) {
        const value = keyframe.properties[field];
        if (typeof value !== "string") continue;
        const match = createMatch(
          trimmedQuery,
          value,
          {
            clipId: clip.id,
            resourceId: clip.resourceId,
            groupPath: [...groupPath],
            globalStartTimeMs: globalStartTimeMs + keyframe.timeMs,
            localTimeMs: keyframe.timeMs,
            field: field === "content" ? "keyframeContent" : "keyframeText",
            keyframeId: keyframe.id,
            locked,
            replaceable: true
          },
          options
        );
        if (match) matches.push(match);
      }
    }
  });

  return matches
    .map((match, index) => ({ match, index }))
    .sort(
      (left, right) =>
        left.match.globalStartTimeMs - right.match.globalStartTimeMs ||
        (clipVisitOrder.get(left.match.clipId) ?? Number.MAX_SAFE_INTEGER) -
          (clipVisitOrder.get(right.match.clipId) ?? Number.MAX_SAFE_INTEGER) ||
        fieldOrder[left.match.field] - fieldOrder[right.match.field] ||
        left.index - right.index
    )
    .map(({ match }) => match);
};

/** Compute one replacement without mutating the source value. */
export const computeTimelineTextReplace = (
  match: TimelineSearchMatch,
  query: string,
  replacement: string,
  options: TimelineSearchOptions = {}
): TimelineTextReplaceResult => {
  if (!match.replaceable) return { changed: false, nextValue: match.value, replacementCount: 0 };
  return replaceTimelineTextValue(match.value, query, replacement, options);
};

/** Replace occurrences in a raw field. Kept separate so store code can recompute a stale match safely. */
export const replaceTimelineTextValue = (
  value: string,
  query: string,
  replacement: string,
  options: TimelineSearchOptions = {}
): TimelineTextReplaceResult => {
  const normalizedQuery = query.trim();
  if (!normalizedQuery) return { changed: false, nextValue: value, replacementCount: 0 };
  const matcher = buildMatcher(normalizedQuery, options);
  const replacementCount = matcher.count(value);
  if (replacementCount === 0) return { changed: false, nextValue: value, replacementCount: 0 };
  const nextValue = matcher.replace(value, replacement);
  return { changed: nextValue !== value, nextValue, replacementCount };
};

/** Type guard used by store mutation code to narrow a match to a text-bearing field. */
export const isTimelineTextMatch = (
  match: TimelineSearchMatch
): match is TimelineSearchMatch & { field: "content" | "text" | "keyframeContent" | "keyframeText" } =>
  match.replaceable;

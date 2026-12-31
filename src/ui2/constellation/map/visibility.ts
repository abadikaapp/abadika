import type { CuratedKind, CuratedRel } from "../types.js";
import type { MapLayout } from "./layout.js";

export type FocusDepth = 1 | 2;

export interface FocusTarget {
  key: string;
  depth: FocusDepth;
}

export interface VisibilityFilter {
  search: string;
  topicSlug: string | null;
  /** True when the backend already loaded only `topicSlug` (notes were truncated). */
  topicIsServerFiltered: boolean;
  kind: CuratedKind | null;
  focus: FocusTarget | null;
  selectedKey: string | null;
  hoveredKey: string | null;
}

export interface FocusNeighborInfo {
  depth: FocusDepth;
  rels: Array<{ rel: CuratedRel; outgoing: boolean }>;
}

export interface VisibilityState {
  /** 1 = completely hidden on the map (kind filter or outside Focus). */
  mapHidden: Uint8Array;
  /** 1 = dimmed on the map (other topics, non-matching search, hover fade). */
  mapDimmed: Uint8Array;
  /** 1 = emphasized on the map (search matches, hovered/selected + direct neighbors). */
  mapHighlighted: Uint8Array;
  /** Node indices matching the search query (degree DESC, key ASC). */
  searchMatches: number[];
  /** Topic slugs whose name or slug matches the search query. */
  matchedTopicSlugs: Set<string>;
  /** Focused root node index, or -1 if Focus is off or root is absent. */
  focusRootIndex: number;
  /** Neighbors within focus depth 1 or 2, with direct relation info for depth-1 items. */
  focusNeighbors: Map<number, FocusNeighborInfo>;
  /** Node indices visible in List view under all active filters (topic, kind, search, focus). */
  listMatchedIndices: number[];
  /** Node index whose incident links display arrows and relation labels (-1 if none). */
  activeEdgeNodeIndex: number;
  /** Direct neighbors of `activeEdgeNodeIndex` (including itself). */
  activeNeighborSet: Set<number>;
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Pure filter, search, hover, selection and Focus calculation for both Map and List.
 * Never mutates layout coordinates.
 */
export function computeVisibility(
  layout: MapLayout,
  filter: VisibilityFilter,
): VisibilityState {
  const n = layout.nodes.length;
  const mapHidden = new Uint8Array(n);
  const mapDimmed = new Uint8Array(n);
  const mapHighlighted = new Uint8Array(n);
  const needle = filter.search.trim().toLowerCase();
  const matchedTopicSlugs = new Set<string>();

  if (needle) {
    for (const topic of layout.topics) {
      if (
        topic.name.toLowerCase().includes(needle) ||
        topic.slug.toLowerCase().includes(needle)
      ) {
        matchedTopicSlugs.add(topic.slug);
      }
    }
  }

  // 1. Focus BFS (depth 1 or 2).
  let focusRootIndex = -1;
  const focusNeighbors = new Map<number, FocusNeighborInfo>();
  let focusAllowed: Set<number> | null = null;
  if (filter.focus) {
    const root = layout.nodeByKey.get(filter.focus.key);
    if (root) {
      focusRootIndex = root.index;
      focusAllowed = new Set<number>([root.index]);
      const depth1: number[] = [];

      for (const edgeIdx of layout.edgesByNode[root.index]) {
        const edge = layout.edges[edgeIdx];
        const outgoing = edge.fromIndex === root.index;
        const other = outgoing ? edge.toIndex : edge.fromIndex;
        if (other === root.index) continue;
        focusAllowed.add(other);
        let info = focusNeighbors.get(other);
        if (!info) {
          info = { depth: 1, rels: [] };
          focusNeighbors.set(other, info);
          depth1.push(other);
        }
        info.rels.push({ rel: edge.rel, outgoing });
      }

      if (filter.focus.depth === 2) {
        for (const mid of depth1) {
          for (const edgeIdx of layout.edgesByNode[mid]) {
            const edge = layout.edges[edgeIdx];
            const outgoing = edge.fromIndex === mid;
            const other = outgoing ? edge.toIndex : edge.fromIndex;
            if (focusAllowed.has(other)) continue;
            focusAllowed.add(other);
            focusNeighbors.set(other, {
              depth: 2,
              rels: [{ rel: edge.rel, outgoing }],
            });
          }
        }
      }
    }
  }

  // 2. Hidden mask on Map: kind filter + Focus neighborhood.
  for (let i = 0; i < n; i += 1) {
    const node = layout.nodes[i];
    if (focusAllowed && !focusAllowed.has(i)) {
      mapHidden[i] = 1;
      continue;
    }
    if (filter.kind && node.kind !== filter.kind && i !== focusRootIndex) {
      mapHidden[i] = 1;
    }
  }

  // 3. Search matches (matching titles OR topic names among non-hidden nodes).
  const searchMatches: number[] = [];
  const searchMatchSet = new Set<number>();
  if (needle) {
    for (let i = 0; i < n; i += 1) {
      if (mapHidden[i]) continue;
      const node = layout.nodes[i];
      if (
        node.title.toLowerCase().includes(needle) ||
        node.topicName.toLowerCase().includes(needle) ||
        node.topicSlug.toLowerCase().includes(needle)
      ) {
        searchMatches.push(i);
        searchMatchSet.add(i);
      }
    }
    searchMatches.sort(
      (a, b) =>
        layout.nodes[b].degree - layout.nodes[a].degree ||
        compareCodeUnits(layout.nodes[a].key, layout.nodes[b].key),
    );
  }

  // 4. Hover and selection neighborhood.
  const hoveredNode =
    filter.hoveredKey !== null ? layout.nodeByKey.get(filter.hoveredKey) : undefined;
  const selectedNode =
    filter.selectedKey !== null ? layout.nodeByKey.get(filter.selectedKey) : undefined;
  const hoveredIdx = hoveredNode && !mapHidden[hoveredNode.index] ? hoveredNode.index : -1;
  const selectedIdx = selectedNode && !mapHidden[selectedNode.index] ? selectedNode.index : -1;
  const activeEdgeNodeIndex = hoveredIdx >= 0 ? hoveredIdx : selectedIdx;

  const activeNeighborSet = new Set<number>();
  if (activeEdgeNodeIndex >= 0) {
    activeNeighborSet.add(activeEdgeNodeIndex);
    for (const edgeIdx of layout.edgesByNode[activeEdgeNodeIndex]) {
      const edge = layout.edges[edgeIdx];
      const other =
        edge.fromIndex === activeEdgeNodeIndex ? edge.toIndex : edge.fromIndex;
      if (!mapHidden[other]) activeNeighborSet.add(other);
    }
  }

  const hoverNeighborSet = new Set<number>();
  if (hoveredIdx >= 0) {
    hoverNeighborSet.add(hoveredIdx);
    for (const edgeIdx of layout.edgesByNode[hoveredIdx]) {
      const edge = layout.edges[edgeIdx];
      const other = edge.fromIndex === hoveredIdx ? edge.toIndex : edge.fromIndex;
      if (!mapHidden[other]) hoverNeighborSet.add(other);
    }
  }

  // 5. Dimmed & highlighted masks on Map.
  const dimOtherTopics = Boolean(filter.topicSlug && !filter.topicIsServerFiltered);
  for (let i = 0; i < n; i += 1) {
    if (mapHidden[i]) continue;
    const node = layout.nodes[i];
    if (hoveredIdx >= 0) {
      if (hoverNeighborSet.has(i)) mapHighlighted[i] = 1;
      else mapDimmed[i] = 1;
      continue;
    }
    if (needle) {
      if (searchMatchSet.has(i)) mapHighlighted[i] = 1;
      else mapDimmed[i] = 1;
      continue;
    }
    if (dimOtherTopics && node.topicSlug !== filter.topicSlug) {
      mapDimmed[i] = 1;
    }
    if (i === selectedIdx || (selectedIdx >= 0 && activeNeighborSet.has(i))) {
      mapHighlighted[i] = 1;
      mapDimmed[i] = 0;
    }
  }

  // 6. List view matched indices: honors topic, kind, search, and Focus.
  const listMatchedIndices: number[] = [];
  for (let i = 0; i < n; i += 1) {
    if (mapHidden[i]) continue;
    const node = layout.nodes[i];
    if (filter.topicSlug && node.topicSlug !== filter.topicSlug) continue;
    if (needle && !searchMatchSet.has(i)) continue;
    listMatchedIndices.push(i);
  }
  listMatchedIndices.sort((a, b) => {
    const na = layout.nodes[a];
    const nb = layout.nodes[b];
    const aActive = na.status === "active" ? 1 : 0;
    const bActive = nb.status === "active" ? 1 : 0;
    return (
      bActive - aActive ||
      nb.degree - na.degree ||
      compareCodeUnits(na.key, nb.key)
    );
  });

  return {
    mapHidden,
    mapDimmed,
    mapHighlighted,
    searchMatches,
    matchedTopicSlugs,
    focusRootIndex,
    focusNeighbors,
    listMatchedIndices,
    activeEdgeNodeIndex,
    activeNeighborSet,
  };
}

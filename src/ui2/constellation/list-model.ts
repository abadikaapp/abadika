/**
 * MP-R1-WP07 and MP-WP44: what the List view of the Constellation knows about
 * the accepted notes. Pure data and filtering; the map does not use it.
 */
import type { ConstellationGraph, CuratedKind, CuratedRel, CuratedStatus } from "./types.js";

export interface ListNode {
  index: number;
  key: string;
  topicSlug: string;
  topicName: string;
  kind: CuratedKind;
  title: string;
  status: CuratedStatus;
  degree: number;
}

export interface ListEdge {
  fromIndex: number;
  toIndex: number;
  rel: CuratedRel;
}

export interface ListModel {
  nodes: ListNode[];
  nodeByKey: Map<string, ListNode>;
  edges: ListEdge[];
  /** Incident edge indices per node index. */
  edgesByNode: number[][];
}

export type FocusDepth = 1 | 2;

export interface FocusTarget {
  key: string;
  depth: FocusDepth;
}

export interface ListFilter {
  search: string;
  topicSlug: string | null;
  kind: CuratedKind | null;
  focus: FocusTarget | null;
}

export interface FocusNeighborInfo {
  depth: FocusDepth;
  rels: Array<{ rel: CuratedRel; outgoing: boolean }>;
}

export interface ListSelection {
  /** Focused root node index, or -1 if Focus is off or root is absent. */
  focusRootIndex: number;
  /** Neighbors within focus depth 1 or 2, with direct relation info for depth-1 items. */
  focusNeighbors: Map<number, FocusNeighborInfo>;
  /** Node indices under all filters: what applies first, then by links. */
  listMatchedIndices: number[];
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function buildListModel(graph: ConstellationGraph): ListModel {
  const nodes = graph.nodes
    .slice()
    .sort((a, b) => compareCodeUnits(a.key, b.key))
    .map((node, index): ListNode => ({
      index,
      key: node.key,
      topicSlug: node.topic_slug,
      topicName: node.topic_name,
      kind: node.kind,
      title: node.title,
      status: node.status,
      degree: node.degree,
    }));
  const nodeByKey = new Map(nodes.map((node) => [node.key, node]));
  const edges: ListEdge[] = [];
  const edgesByNode: number[][] = nodes.map(() => []);
  const sorted = graph.edges.slice().sort((a, b) =>
    compareCodeUnits(a.from_key, b.from_key) || compareCodeUnits(a.rel, b.rel) || compareCodeUnits(a.to_key, b.to_key));
  for (const edge of sorted) {
    const from = nodeByKey.get(edge.from_key);
    const to = nodeByKey.get(edge.to_key);
    if (!from || !to) continue;
    edgesByNode[from.index]!.push(edges.length);
    if (to !== from) edgesByNode[to.index]!.push(edges.length);
    edges.push({ fromIndex: from.index, toIndex: to.index, rel: edge.rel });
  }
  return { nodes, nodeByKey, edges, edgesByNode };
}

export function selectList(model: ListModel, filter: ListFilter): ListSelection {
  const needle = filter.search.trim().toLowerCase();
  let focusRootIndex = -1;
  const focusNeighbors = new Map<number, FocusNeighborInfo>();
  let allowed: Set<number> | null = null;
  const root = filter.focus ? model.nodeByKey.get(filter.focus.key) : undefined;
  if (root) {
    focusRootIndex = root.index;
    allowed = new Set([root.index]);
    const first: number[] = [];
    for (const edgeIndex of model.edgesByNode[root.index]!) {
      const edge = model.edges[edgeIndex]!;
      const outgoing = edge.fromIndex === root.index;
      const other = outgoing ? edge.toIndex : edge.fromIndex;
      if (other === root.index) continue;
      allowed.add(other);
      let info = focusNeighbors.get(other);
      if (!info) {
        info = { depth: 1, rels: [] };
        focusNeighbors.set(other, info);
        first.push(other);
      }
      info.rels.push({ rel: edge.rel, outgoing });
    }
    if (filter.focus!.depth === 2) {
      for (const middle of first) {
        for (const edgeIndex of model.edgesByNode[middle]!) {
          const edge = model.edges[edgeIndex]!;
          const outgoing = edge.fromIndex === middle;
          const other = outgoing ? edge.toIndex : edge.fromIndex;
          if (allowed.has(other)) continue;
          allowed.add(other);
          focusNeighbors.set(other, { depth: 2, rels: [{ rel: edge.rel, outgoing }] });
        }
      }
    }
  }

  const listMatchedIndices = model.nodes
    .filter((node) =>
      (!allowed || allowed.has(node.index)) &&
      (!filter.kind || node.kind === filter.kind || node.index === focusRootIndex) &&
      (!filter.topicSlug || node.topicSlug === filter.topicSlug) &&
      (!needle || [node.title, node.topicName, node.topicSlug].some((text) => text.toLowerCase().includes(needle))))
    .sort((a, b) =>
      Number(b.status === "active") - Number(a.status === "active") ||
      b.degree - a.degree ||
      compareCodeUnits(a.key, b.key))
    .map((node) => node.index);

  return { focusRootIndex, focusNeighbors, listMatchedIndices };
}

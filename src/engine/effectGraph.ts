import type { EffectGraphState, GraphEdge, GraphNode, GraphNodeKind, GraphPort } from './types.ts';

export function createDefaultEffectGraph(): EffectGraphState {
  const nodes: GraphNode[] = [
    {
      id: 'n-bg',
      kind: 'layerSource',
      title: 'Plasma BG',
      x: 20,
      y: 26,
      params: { layerId: 'bg-plasma' },
    },
    {
      id: 'n-prism',
      kind: 'layerSource',
      title: 'Neon Prism',
      x: 20,
      y: 122,
      params: { layerId: 'shape-prism' },
    },
    {
      id: 'n-mask',
      kind: 'sdfMask',
      title: 'SDF Mask',
      x: 185,
      y: 122,
      params: { shape: 'circle', featherPx: 14, radiusNorm: 0.72, invert: false },
    },
    {
      id: 'n-merge-1',
      kind: 'blendMerge',
      title: 'Blend Screen',
      x: 350,
      y: 66,
      params: { blendMode: 'screen' },
    },
    {
      id: 'n-text',
      kind: 'layerSource',
      title: 'KINETIC FX',
      x: 185,
      y: 220,
      params: { layerId: 'txt-kinetic' },
    },
    {
      id: 'n-merge-2',
      kind: 'blendMerge',
      title: 'Blend Text',
      x: 350,
      y: 192,
      params: { blendMode: 'normal' },
    },
    {
      id: 'n-grade',
      kind: 'colorGrade',
      title: 'Color Grade',
      x: 515,
      y: 96,
      params: { brightness: 0.02, contrast: 1.08, saturation: 1.15, temperature: 0.04 },
    },
    {
      id: 'n-post',
      kind: 'chromaticBlur',
      title: 'Chroma + Glow',
      x: 515,
      y: 196,
      params: { chromaPx: 4, glow: 0.45, vignette: 0.35, grain: 0.08 },
    },
    {
      id: 'n-out',
      kind: 'compOutput',
      title: 'Comp Output',
      x: 685,
      y: 146,
      params: {},
    },
  ];

  const edges: GraphEdge[] = [
    { id: 'e1', fromNodeId: 'n-bg', toNodeId: 'n-merge-1', toPort: 'inA' },
    { id: 'e2', fromNodeId: 'n-prism', toNodeId: 'n-mask', toPort: 'inA' },
    { id: 'e3', fromNodeId: 'n-mask', toNodeId: 'n-merge-1', toPort: 'inB' },
    { id: 'e4', fromNodeId: 'n-merge-1', toNodeId: 'n-merge-2', toPort: 'inA' },
    { id: 'e5', fromNodeId: 'n-text', toNodeId: 'n-merge-2', toPort: 'inB' },
    { id: 'e6', fromNodeId: 'n-merge-2', toNodeId: 'n-grade', toPort: 'inA' },
    { id: 'e7', fromNodeId: 'n-grade', toNodeId: 'n-post', toPort: 'inA' },
    { id: 'e8', fromNodeId: 'n-post', toNodeId: 'n-out', toPort: 'inA' },
  ];

  return {
    enabled: false,
    nodes,
    edges,
  };
}

export function wouldCreateCycle(
  graph: EffectGraphState,
  fromNodeId: string,
  toNodeId: string
): boolean {
  if (fromNodeId === toNodeId) return true;
  // Walk outgoing edges starting from toNodeId; if we reach fromNodeId, adding from->to closes a cycle.
  const adj = new Map<string, string[]>();
  for (const e of graph.edges) {
    const list = adj.get(e.fromNodeId) ?? [];
    list.push(e.toNodeId);
    adj.set(e.fromNodeId, list);
  }
  const visited = new Set<string>();
  const stack = [toNodeId];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur === fromNodeId) return true;
    if (visited.has(cur)) continue;
    visited.add(cur);
    const next = adj.get(cur);
    if (next) stack.push(...next);
  }
  return false;
}

export function connectGraphNodes(
  graph: EffectGraphState,
  fromNodeId: string,
  toNodeId: string,
  toPort: GraphPort
): boolean {
  if (wouldCreateCycle(graph, fromNodeId, toNodeId)) {
    return false;
  }
  // Replace any existing edge entering the same target port
  graph.edges = graph.edges.filter(
    (e) => !(e.toNodeId === toNodeId && e.toPort === toPort)
  );
  graph.edges.push({
    id: `edge-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    fromNodeId,
    toNodeId,
    toPort,
  });
  return true;
}

export function disconnectPort(
  graph: EffectGraphState,
  toNodeId: string,
  toPort: GraphPort
): void {
  graph.edges = graph.edges.filter(
    (e) => !(e.toNodeId === toNodeId && e.toPort === toPort)
  );
}

export function topologicalSortGraph(graph: EffectGraphState): GraphNode[] {
  const nodeMap = new Map<string, GraphNode>();
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();

  for (const node of graph.nodes) {
    nodeMap.set(node.id, node);
    inDegree.set(node.id, 0);
    adj.set(node.id, []);
  }

  for (const edge of graph.edges) {
    if (!nodeMap.has(edge.fromNodeId) || !nodeMap.has(edge.toNodeId)) continue;
    adj.get(edge.fromNodeId)!.push(edge.toNodeId);
    inDegree.set(edge.toNodeId, (inDegree.get(edge.toNodeId) ?? 0) + 1);
  }

  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id);
  }

  const ordered: GraphNode[] = [];
  while (queue.length > 0) {
    const id = queue.shift()!;
    const node = nodeMap.get(id);
    if (node) ordered.push(node);
    for (const nextId of adj.get(id) ?? []) {
      const nextDeg = (inDegree.get(nextId) ?? 1) - 1;
      inDegree.set(nextId, nextDeg);
      if (nextDeg === 0) queue.push(nextId);
    }
  }

  return ordered;
}

export function createEffectNode(kind: GraphNodeKind, title: string, x: number, y: number): GraphNode {
  const id = `n-${kind}-${Date.now().toString(36).slice(-4)}-${Math.random().toString(36).slice(2, 5)}`;
  const defaults: Record<GraphNodeKind, Record<string, number | string | boolean>> = {
    layerSource: { layerId: 'shape-prism' },
    sdfMask: { shape: 'diamond', featherPx: 12, radiusNorm: 0.72, invert: false },
    colorGrade: { brightness: 0.0, contrast: 1.12, saturation: 1.25, temperature: 0.05 },
    chromaticBlur: { chromaPx: 5, glow: 0.5, vignette: 0.3, grain: 0.06 },
    blendMerge: { blendMode: 'screen' },
    compOutput: {},
  };
  return {
    id,
    kind,
    title,
    x,
    y,
    params: { ...defaults[kind] },
  };
}

/**
 * Inserts a newly imported media layer into the effect graph just before the final Color Grade / Comp Output chain.
 */
export function wireLayerIntoGraph(graph: EffectGraphState, layerId: string, label: string): void {
  const srcNode: GraphNode = {
    id: `n-src-${layerId}`,
    kind: 'layerSource',
    title: label.slice(0, 14),
    x: 20,
    y: 310 + (graph.nodes.filter((n) => n.kind === 'layerSource').length % 3) * 40,
    params: { layerId },
  };
  const mergeNode: GraphNode = {
    id: `n-merge-${layerId}`,
    kind: 'blendMerge',
    title: `Mix ${label.slice(0, 8)}`,
    x: 420,
    y: 280,
    params: { blendMode: 'normal' },
  };

  const outTarget = graph.nodes.find((n) => n.kind === 'colorGrade')
    ?? graph.nodes.find((n) => n.kind === 'compOutput');

  graph.nodes.push(srcNode, mergeNode);

  if (outTarget) {
    const incoming = graph.edges.find((e) => e.toNodeId === outTarget.id && e.toPort === 'inA');
    if (incoming) {
      connectGraphNodes(graph, incoming.fromNodeId, mergeNode.id, 'inA');
    }
    connectGraphNodes(graph, srcNode.id, mergeNode.id, 'inB');
    connectGraphNodes(graph, mergeNode.id, outTarget.id, 'inA');
  }
}

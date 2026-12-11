import {
  connectGraphNodes,
  createEffectNode,
  disconnectPort,
} from '../engine/effectGraph.ts';
import type {
  BlendMode,
  CompositionState,
  GraphNode,
  GraphNodeKind,
  GraphPort,
  MaskShape,
} from '../engine/types.ts';

const NODE_WIDTH = 132;
const NODE_HEIGHT = 76;

export class NodeGraphView {
  private stageEl: HTMLElement;
  private svgEl: SVGSVGElement;
  private nodesLayerEl: HTMLElement;
  private inspectorEl: HTMLElement;
  private statusEl: HTMLElement;

  private getComp: () => CompositionState;
  private onChanged: () => void;

  private selectedNodeId: string | null = 'n-grade';
  private pendingFromNodeId: string | null = null;

  constructor(opts: {
    stageEl: HTMLElement;
    svgEl: SVGSVGElement;
    nodesLayerEl: HTMLElement;
    inspectorEl: HTMLElement;
    statusEl: HTMLElement;
    getComp: () => CompositionState;
    onChanged: () => void;
  }) {
    this.stageEl = opts.stageEl;
    this.svgEl = opts.svgEl;
    this.nodesLayerEl = opts.nodesLayerEl;
    this.inspectorEl = opts.inspectorEl;
    this.statusEl = opts.statusEl;
    this.getComp = opts.getComp;
    this.onChanged = opts.onChanged;
  }

  public addNode(kind: GraphNodeKind, label: string): void {
    const graph = this.getComp().effectGraph;
    const count = graph.nodes.length;
    const node = createEffectNode(kind, label, 220 + (count % 4) * 45, 50 + (count % 3) * 80);
    graph.nodes.push(node);
    this.selectedNodeId = node.id;
    this.render();
    this.onChanged();
  }

  private getPortCoords(node: GraphNode, kind: 'out' | GraphPort): { x: number; y: number } {
    if (kind === 'out') {
      return { x: node.x + NODE_WIDTH, y: node.y + NODE_HEIGHT * 0.5 };
    }
    if (kind === 'inA') {
      return { x: node.x, y: node.y + (node.kind === 'blendMerge' ? 28 : NODE_HEIGHT * 0.5) };
    }
    return { x: node.x, y: node.y + 54 };
  }

  private renderEdges(): void {
    const graph = this.getComp().effectGraph;
    const nodeMap = new Map<string, GraphNode>();
    for (const n of graph.nodes) nodeMap.set(n.id, n);

    let paths = '';
    for (const edge of graph.edges) {
      const from = nodeMap.get(edge.fromNodeId);
      const to = nodeMap.get(edge.toNodeId);
      if (!from || !to) continue;
      const p1 = this.getPortCoords(from, 'out');
      const p2 = this.getPortCoords(to, edge.toPort);
      const dx = Math.max(36, Math.abs(p2.x - p1.x) * 0.5);
      const stroke = edge.toPort === 'inB' ? '#f472b6' : '#38bdf8';
      paths += `<path d="M ${p1.x} ${p1.y} C ${p1.x + dx} ${p1.y}, ${p2.x - dx} ${p2.y}, ${p2.x} ${p2.y}" fill="none" stroke="${stroke}" stroke-width="2.5" stroke-linecap="round" />`;
    }
    this.svgEl.innerHTML = paths;
  }

  private makePortButton(
    label: string,
    role: 'out' | GraphPort,
    node: GraphNode
  ): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `ng-port ${role === 'out' ? 'ng-port-out' : 'ng-port-in'} ${
      role === 'out' && this.pendingFromNodeId === node.id ? 'pending' : ''
    }`;
    btn.textContent = label;

    btn.addEventListener('pointerdown', (e) => e.stopPropagation());
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const graph = this.getComp().effectGraph;

      if (role === 'out') {
        this.pendingFromNodeId = this.pendingFromNodeId === node.id ? null : node.id;
        this.statusEl.textContent = this.pendingFromNodeId
          ? `Wiring from "${node.title}" -> tap an In port (A or B)`
          : 'Tap any Out port to connect nodes, or drag cards to arrange.';
        this.render();
        return;
      }

      if (this.pendingFromNodeId) {
        const ok = connectGraphNodes(graph, this.pendingFromNodeId, node.id, role);
        this.statusEl.textContent = ok
          ? `Connected to ${node.title} (${role}).`
          : 'Cycle blocked: DAG cannot loop back onto an upstream node.';
        this.pendingFromNodeId = null;
        this.render();
        this.onChanged();
      } else {
        disconnectPort(graph, node.id, role);
        this.statusEl.textContent = `Disconnected ${node.title} (${role}).`;
        this.render();
        this.onChanged();
      }
    });

    return btn;
  }

  private renderNodes(): void {
    const graph = this.getComp().effectGraph;
    this.nodesLayerEl.innerHTML = '';

    for (const node of graph.nodes) {
      const card = document.createElement('div');
      card.className = `ng-node ${node.id === this.selectedNodeId ? 'selected' : ''}`;
      card.style.left = `${node.x}px`;
      card.style.top = `${node.y}px`;
      card.style.width = `${NODE_WIDTH}px`;
      card.style.height = `${NODE_HEIGHT}px`;

      const head = document.createElement('div');
      head.className = 'ng-node-head';
      head.textContent = node.title;
      card.appendChild(head);

      const portsRow = document.createElement('div');
      portsRow.className = 'ng-ports-row';

      const leftPorts = document.createElement('div');
      leftPorts.className = 'ng-ports-left';
      if (node.kind !== 'layerSource') {
        leftPorts.appendChild(this.makePortButton('● A', 'inA', node));
        if (node.kind === 'blendMerge') {
          leftPorts.appendChild(this.makePortButton('● B', 'inB', node));
        }
      }

      const rightPorts = document.createElement('div');
      if (node.kind !== 'compOutput') {
        rightPorts.appendChild(this.makePortButton('Out ●', 'out', node));
      }

      portsRow.appendChild(leftPorts);
      portsRow.appendChild(rightPorts);
      card.appendChild(portsRow);

      // Drag support via Pointer Events
      let startX = 0;
      let startY = 0;
      let origX = 0;
      let origY = 0;
      let moved = false;

      card.addEventListener('pointerdown', (e) => {
        if ((e.target as HTMLElement).closest('button')) return;
        card.setPointerCapture(e.pointerId);
        startX = e.clientX;
        startY = e.clientY;
        origX = node.x;
        origY = node.y;
        moved = false;
      });

      card.addEventListener('pointermove', (e) => {
        if (!card.hasPointerCapture(e.pointerId)) return;
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        if (Math.abs(dx) > 3 || Math.abs(dy) > 3) moved = true;
        node.x = Math.max(8, Math.min(720, Math.round(origX + dx)));
        node.y = Math.max(8, Math.min(340, Math.round(origY + dy)));
        card.style.left = `${node.x}px`;
        card.style.top = `${node.y}px`;
        this.renderEdges();
      });

      card.addEventListener('pointerup', (e) => {
        if (card.hasPointerCapture(e.pointerId)) {
          card.releasePointerCapture(e.pointerId);
        }
        if (!moved) {
          this.selectedNodeId = node.id;
          this.render();
        }
      });

      this.nodesLayerEl.appendChild(card);
    }
  }

  private renderInspector(): void {
    const comp = this.getComp();
    const graph = comp.effectGraph;
    const node = graph.nodes.find((n) => n.id === this.selectedNodeId);

    if (!node) {
      this.inspectorEl.innerHTML = `<div style="color:var(--muted);">Select a node above to edit its shader or routing parameters.</div>`;
      return;
    }

    this.inspectorEl.innerHTML = '';
    const header = document.createElement('div');
    header.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:8px;';
    header.innerHTML = `<strong>Node: ${node.title} (${node.kind})</strong>`;

    if (node.kind !== 'compOutput') {
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.textContent = 'Remove Node';
      delBtn.addEventListener('click', () => {
        graph.nodes = graph.nodes.filter((n) => n.id !== node.id);
        graph.edges = graph.edges.filter((e) => e.fromNodeId !== node.id && e.toNodeId !== node.id);
        this.selectedNodeId = 'n-out';
        this.render();
        this.onChanged();
      });
      header.appendChild(delBtn);
    }
    this.inspectorEl.appendChild(header);

    const addSlider = (label: string, key: string, min: number, max: number, step: number) => {
      const cur = Number(node.params[key] ?? 0);
      const wrap = document.createElement('div');
      wrap.className = 'control-group';
      wrap.innerHTML = `<div class="control-label"><span>${label}</span><span class="mono">${cur.toFixed(2)}</span></div>`;
      const input = document.createElement('input');
      input.type = 'range';
      input.min = String(min);
      input.max = String(max);
      input.step = String(step);
      input.value = String(cur);
      input.addEventListener('input', () => {
        const val = parseFloat(input.value);
        node.params[key] = val;
        wrap.querySelector('.mono')!.textContent = val.toFixed(2);
        this.onChanged();
      });
      wrap.appendChild(input);
      this.inspectorEl.appendChild(wrap);
    };

    if (node.kind === 'layerSource') {
      const sel = document.createElement('select');
      for (const layer of comp.layers) {
        if (layer.kind === 'adjustment') continue;
        const opt = document.createElement('option');
        opt.value = layer.id;
        opt.textContent = `${layer.badge} · ${layer.name}`;
        opt.selected = node.params.layerId === layer.id;
        sel.appendChild(opt);
      }
      sel.addEventListener('change', () => {
        node.params.layerId = sel.value;
        const picked = comp.layers.find((l) => l.id === sel.value);
        if (picked) node.title = picked.name.slice(0, 14);
        this.render();
        this.onChanged();
      });
      this.inspectorEl.appendChild(sel);
    } else if (node.kind === 'colorGrade') {
      addSlider('Brightness', 'brightness', -0.4, 0.4, 0.02);
      addSlider('Contrast', 'contrast', 0.5, 1.8, 0.02);
      addSlider('Saturation', 'saturation', 0, 2.0, 0.05);
      addSlider('Temperature (Warm/Cool)', 'temperature', -1, 1, 0.05);
    } else if (node.kind === 'chromaticBlur') {
      addSlider('Chromatic Aberration (px)', 'chromaPx', 0, 20, 0.5);
      addSlider('Glow Intensity', 'glow', 0, 1.2, 0.05);
      addSlider('Vignette', 'vignette', 0, 1, 0.05);
      addSlider('Film Grain', 'grain', 0, 0.3, 0.01);
    } else if (node.kind === 'sdfMask') {
      const row = document.createElement('div');
      row.className = 'pill-row';
      const shapes: MaskShape[] = ['none', 'circle', 'roundedRect', 'diamond', 'star'];
      for (const s of shapes) {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = s;
        b.className = node.params.shape === s ? 'active' : '';
        b.addEventListener('click', () => {
          node.params.shape = s;
          this.renderInspector();
          this.onChanged();
        });
        row.appendChild(b);
      }
      this.inspectorEl.appendChild(row);
      addSlider('Feather (px)', 'featherPx', 0, 48, 1);
      addSlider('Radius', 'radiusNorm', 0.2, 1.2, 0.02);
    } else if (node.kind === 'blendMerge') {
      const row = document.createElement('div');
      row.className = 'pill-row';
      const modes: BlendMode[] = ['normal', 'screen', 'add', 'multiply', 'overlay', 'difference'];
      for (const m of modes) {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = m;
        b.className = node.params.blendMode === m ? 'active' : '';
        b.addEventListener('click', () => {
          node.params.blendMode = m;
          node.title = `Blend ${m}`;
          this.render();
          this.onChanged();
        });
        row.appendChild(b);
      }
      this.inspectorEl.appendChild(row);
    } else {
      const info = document.createElement('div');
      info.style.color = 'var(--muted)';
      info.textContent = 'Final composition output sink rendered to WebGL2 viewport and FFmpeg MP4 export.';
      this.inspectorEl.appendChild(info);
    }
  }

  public render(): void {
    // Expand stage horizontally if nodes placed farther right
    const maxX = Math.max(780, ...this.getComp().effectGraph.nodes.map((n) => n.x + NODE_WIDTH + 30));
    this.stageEl.style.width = `${maxX}px`;
    this.svgEl.setAttribute('viewBox', `0 0 ${maxX} 420`);
    this.svgEl.style.width = `${maxX}px`;
    this.renderEdges();
    this.renderNodes();
    this.renderInspector();
  }
}

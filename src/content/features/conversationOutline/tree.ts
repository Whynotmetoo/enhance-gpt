import type { DomOutlineTurn, OutlineItem, OutlineTree, OutlineTreeNode } from "./types";

type MergeDomOutlineTurnsOptions = {
  preserveExistingStructure?: boolean;
};

function connectedElement(element: HTMLElement | null | undefined): HTMLElement | null {
  return element?.isConnected ? element : null;
}

function outlineItemKey(item: OutlineItem): string {
  if (!item.messageId) {
    return `id:${item.id}`;
  }

  return item.headingIndex === null
    ? `${item.kind}:${item.messageId}`
    : `${item.kind}:${item.messageId}:${item.headingIndex}`;
}

function cloneNode(node: OutlineTreeNode): OutlineTreeNode {
  return {
    ...node,
    children: [...node.children],
    outlineItems: [...node.outlineItems]
  };
}

function cloneNodes(nodes: ReadonlyMap<string, OutlineTreeNode>): Map<string, OutlineTreeNode> {
  return new Map(Array.from(nodes.entries()).map(([id, node]) => [id, cloneNode(node)]));
}

function mergeExistingOutlineItem(existing: OutlineItem, incoming: OutlineItem): OutlineItem {
  return {
    ...incoming,
    id: existing.id,
    element: connectedElement(incoming.element) ?? connectedElement(existing.element) ?? incoming.element,
    source: existing.source
  };
}

function mergeOutlineItems(
  existingItems: OutlineItem[],
  incomingItems: OutlineItem[],
  canPruneOutlineItems: boolean
): OutlineItem[] {
  if (incomingItems.length === 0) {
    return canPruneOutlineItems ? existingItems.filter((item) => item.source !== "dom") : existingItems;
  }

  const existingItemsByKey = new Map(existingItems.map((item) => [outlineItemKey(item), item]));

  const incomingByKey = new Map(incomingItems.map((item) => [outlineItemKey(item), item]));
  const retained = existingItems
    .filter((item) => item.source === "api" || !canPruneOutlineItems || incomingByKey.has(outlineItemKey(item)))
    .map((item) => {
      const incoming = incomingByKey.get(outlineItemKey(item));
      return incoming ? mergeExistingOutlineItem(item, incoming) : item;
    });
  return [...retained, ...incomingItems.filter((item) => !existingItemsByKey.has(outlineItemKey(item)))];
}

function addRootId(rootIds: string[], nodeId: string): string[] {
  return rootIds.includes(nodeId) ? rootIds : [...rootIds, nodeId];
}

function removeRootId(rootIds: string[], nodeId: string): string[] {
  return rootIds.includes(nodeId) ? rootIds.filter((id) => id !== nodeId) : rootIds;
}

function appendChild(nodes: Map<string, OutlineTreeNode>, parentId: string, childId: string): boolean {
  const parent = nodes.get(parentId);
  if (!parent || parent.children.includes(childId)) {
    return false;
  }

  parent.children = [...parent.children, childId];
  return true;
}

function removeChild(nodes: Map<string, OutlineTreeNode>, parentId: string, childId: string): boolean {
  const parent = nodes.get(parentId);
  if (!parent || !parent.children.includes(childId)) {
    return false;
  }

  parent.children = parent.children.filter((id) => id !== childId);
  return true;
}

export function createEmptyOutlineTree(conversationId: string): OutlineTree {
  return {
    activeNodeId: null,
    conversationId,
    nodes: new Map(),
    rootIds: []
  };
}

export function treeHasOutlineItems(tree: OutlineTree | null): boolean {
  return tree ? Array.from(tree.nodes.values()).some((node) => node.outlineItems.length > 0) : false;
}

export function isOnOutlinePath(nodes: ReadonlyMap<string, OutlineTreeNode>, nodeId: string | null, ancestorId: string): boolean {
  const seen = new Set<string>();
  let current = nodeId;
  while (current && !seen.has(current)) {
    if (current === ancestorId) return true;
    seen.add(current);
    current = nodes.get(current)?.parentId ?? null;
  }
  return false;
}

function activePathNodeIds(tree: OutlineTree): string[] {
  if (!tree.activeNodeId || !tree.nodes.has(tree.activeNodeId)) {
    return [];
  }

  const path: string[] = [];
  const seen = new Set<string>();
  let nodeId: string | null = tree.activeNodeId;

  while (nodeId && tree.nodes.has(nodeId) && !seen.has(nodeId)) {
    seen.add(nodeId);
    path.push(nodeId);
    nodeId = tree.nodes.get(nodeId)?.parentId ?? null;
  }

  return path.reverse();
}

export function activePathItems(tree: OutlineTree | null): OutlineItem[] {
  if (!tree) {
    return [];
  }

  return activePathNodeIds(tree).flatMap((nodeId) => {
    const node = tree.nodes.get(nodeId);
    if (!node) {
      return [];
    }

    const containerElement = connectedElement(node.element);

    return node.outlineItems.map((item) => ({
      ...item,
      containerElement: containerElement ?? item.containerElement ?? null
    }));
  });
}

function sameOutlineItems(left: OutlineItem[], right: OutlineItem[]): boolean {
  return (
    left.length === right.length &&
    left.every((item, index) => {
      const other = right[index];
      return (
        other !== undefined &&
        item.id === other.id &&
        item.label === other.label &&
        item.level === other.level &&
        item.kind === other.kind &&
        item.messageId === other.messageId &&
        item.headingIndex === other.headingIndex &&
        item.source === other.source &&
        connectedElement(item.element) === connectedElement(other.element)
      );
    })
  );
}

function remappedParentId(parentId: string | null | undefined, idAliases: ReadonlyMap<string, string>): string | null | undefined {
  return parentId ? (idAliases.get(parentId) ?? parentId) : parentId;
}

function existingNodeIdForDomTurn(nodes: ReadonlyMap<string, OutlineTreeNode>, turn: DomOutlineTurn): string | null {
  if (isVirtualizedAssistantShell(turn)) {
    return canonicalAssistantNodeIdForDomTurn(nodes, turn) ?? (nodes.has(turn.id) ? turn.id : null);
  }

  if (nodes.has(turn.id)) {
    return turn.id;
  }

  return null;
}

function isVirtualizedAssistantShell(turn: DomOutlineTurn): boolean {
  return turn.role === "assistant" && !turn.hasMountedMessage && turn.outlineItems.length === 0 && Boolean(turn.domTurnId);
}

function canonicalAssistantNodeIdForDomTurn(
  nodes: ReadonlyMap<string, OutlineTreeNode>,
  turn: DomOutlineTurn
): string | null {
  if (turn.role !== "assistant" || !turn.domTurnId) {
    return null;
  }

  const matchingNodes = Array.from(nodes.values()).filter((node) => isCanonicalAssistantCandidate(node, turn));

  return uniqueNodeIdByPriority(
    matchingNodes,
    (node) => node.children.length > 0 && node.outlineItems.length > 0,
    (node) => node.children.length > 0,
    (node) => node.outlineItems.length > 0,
    (node) => Boolean(node.messageId)
  );
}

function isCanonicalAssistantCandidate(node: OutlineTreeNode, turn: DomOutlineTurn): boolean {
  return (
    node.role === "assistant" &&
    node.domTurnId === turn.domTurnId &&
    node.id !== turn.id &&
    !isRequestPlaceholderNode(node) &&
    (node.children.length > 0 || node.outlineItems.length > 0 || Boolean(node.messageId))
  );
}

function uniqueNodeId(nodes: OutlineTreeNode[]): string | null {
  return nodes.length === 1 ? nodes[0].id : null;
}

function uniqueNodeIdByPriority(
  nodes: OutlineTreeNode[],
  ...priorities: Array<(node: OutlineTreeNode) => boolean>
): string | null {
  for (const matchesPriority of priorities) {
    const matchingNodes = nodes.filter(matchesPriority);
    if (matchingNodes.length > 0) {
      return uniqueNodeId(matchingNodes);
    }
  }

  return null;
}

function isRequestPlaceholderNode(node: OutlineTreeNode): boolean {
  return node.id.startsWith("request-placeholder-") || Boolean(node.messageId?.startsWith("request-placeholder-"));
}

function remapTurnsByDomTurnId(
  nodes: ReadonlyMap<string, OutlineTreeNode>,
  turns: DomOutlineTurn[]
): DomOutlineTurn[] {
  const idAliases = new Map<string, string>();

  return turns.map((turn) => {
    const parentId = remappedParentId(turn.parentId, idAliases);
    const replacementId = existingNodeIdForDomTurn(nodes, turn);
    const id = replacementId ?? turn.id;

    if (id !== turn.id) {
      idAliases.set(turn.id, id);
    }

    return id === turn.id && parentId === turn.parentId ? turn : { ...turn, id, parentId };
  });
}

export function mergeDomOutlineTurns(
  tree: OutlineTree,
  turns: DomOutlineTurn[],
  options: MergeDomOutlineTurnsOptions = {}
): OutlineTree {
  const nodes = cloneNodes(tree.nodes);
  const pathTurns = remapTurnsByDomTurnId(nodes, turns.filter((turn) => turn.id.length > 0));
  if (pathTurns.length === 0) {
    return tree;
  }

  let rootIds = [...tree.rootIds];
  let previousTurnId: string | null = null;
  const preserveExistingStructure = options.preserveExistingStructure ?? false;
  let changed = false;

  pathTurns.forEach((turn, turnIndex) => {
    const existing = nodes.get(turn.id);
    // Adjacent mounted turns may be separated by unmounted history.
    const preserveVirtualizedParent = existing?.parentId && (
      (turnIndex === 0 && turn.parentId === null) ||
      (turn.parentId && turn.parentId !== existing.parentId && isOnOutlinePath(tree.nodes, existing.parentId, turn.parentId))
    );
    const parentId =
      existing && (preserveExistingStructure || preserveVirtualizedParent)
        ? existing.parentId
        : turn.parentId === undefined
          ? (existing?.parentId ?? previousTurnId)
          : turn.parentId;

    if (existing) {
      const nextElement = connectedElement(turn.element) ?? connectedElement(existing.element) ?? turn.element;
      const nextOutlineItems = mergeOutlineItems(
        existing.outlineItems,
        turn.outlineItems,
        turn.canPruneOutlineItems ?? false
      );
      const nextDomTurnId = turn.domTurnId ?? existing.domTurnId;
      const nextMessageId = turn.messageId ?? existing.messageId;
      changed ||= existing.role !== turn.role;
      changed ||= existing.parentId !== parentId;
      changed ||= existing.domTurnId !== nextDomTurnId;
      changed ||= existing.messageId !== nextMessageId;
      changed ||= connectedElement(existing.element) !== connectedElement(nextElement);
      changed ||= !sameOutlineItems(existing.outlineItems, nextOutlineItems);
      if (existing.parentId && existing.parentId !== parentId) {
        changed = removeChild(nodes, existing.parentId, turn.id) || changed;
      }
      if (!existing.parentId && parentId) {
        const nextRootIds = removeRootId(rootIds, turn.id);
        changed ||= nextRootIds !== rootIds;
        rootIds = nextRootIds;
      }

      nodes.set(turn.id, {
        ...existing,
        domTurnId: nextDomTurnId,
        element: nextElement,
        messageId: nextMessageId,
        outlineItems: nextOutlineItems,
        parentId,
        role: turn.role
      });
    } else {
      changed = true;
      nodes.set(turn.id, {
        children: [],
        domTurnId: turn.domTurnId,
        element: turn.element,
        id: turn.id,
        messageId: turn.messageId,
        outlineItems: turn.outlineItems,
        parentId,
        role: turn.role
      });
    }

    if (parentId) {
      changed = appendChild(nodes, parentId, turn.id) || changed;
    } else {
      const nextRootIds = addRootId(rootIds, turn.id);
      changed ||= nextRootIds !== rootIds;
      rootIds = nextRootIds;
    }

    previousTurnId = turn.id;
  });

  if (!changed) {
    return tree;
  }

  return {
    ...tree,
    nodes,
    rootIds
  };
}

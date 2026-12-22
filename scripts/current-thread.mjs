export function selectCurrentCodexThread(rootDocument) {
  const attributes = [
    "data-above-composer-conversation-id",
    "data-conversation-id",
    "data-thread-id",
  ];
  const uuidPattern = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;
  let auxiliaryConversationPresent = false;
  const sideThreadIds = new Set();
  const isVisible = node => !node.checkVisibility || node.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  const selection = (threadId) => {
    sideThreadIds.delete(threadId);
    const result = { threadId, auxiliaryConversationPresent };
    if (sideThreadIds.size) result.sideThreadIds = [...sideThreadIds].sort();
    return result;
  };

  if (!rootDocument || typeof rootDocument.querySelectorAll !== "function") {
    return { threadId: null, auxiliaryConversationPresent };
  }

  for (const attribute of attributes) {
    const candidates = [];
    for (const node of rootDocument.querySelectorAll(`[${attribute}]`)) {
      // Desktop keeps previously opened pages mounted. Their empty task
      // markers have no geometry, just like the active main/side-chat markers.
      if (node.closest?.('[data-app-shell-active-page="false"], [aria-hidden="true"], [inert], [hidden], [data-right-panel-composer-overlay-content], [data-tab-id^="orbit-activity:"]')) continue;
      const side = node.closest?.('[data-tab-id^="sidechat:"]');
      if (!side && node.closest?.('[data-app-shell-focus-area="right-panel"]')) continue;
      const value = String(node.getAttribute(attribute) || "").trim();
      if (/^chatgpt\s*:/i.test(value)) {
        if (!side) auxiliaryConversationPresent = true;
        continue;
      }
      const threadId = value.match(uuidPattern)?.[0]?.toLowerCase() || null;
      if (!threadId) continue;
      if (side) {
        // A tab ID is not a conversation ID. Only trust the local composer
        // marker and check its editable, since the tab may use display:contents.
        if (attribute !== attributes[0]) continue;
        const root = node.closest("[data-codex-composer-root]");
        const scope = side.contains(root) ? root : side;
        const fields = scope.querySelectorAll('textarea, [contenteditable="true"]');
        if (fields.length ? [...fields].some(isVisible) : isVisible(scope)) sideThreadIds.add(threadId);
        continue;
      }
      candidates.push({ node, threadId });
    }

    // Geometry only breaks ties. Avoid forcing layout on the common one-chat
    // page (including its empty, zero-sized composer marker).
    if (!candidates.length) continue;
    if (candidates.length === 1) return selection(candidates[0].threadId);
    const visible = candidates.filter(({ node }) => {
      const rect = node.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    });
    const host = rootDocument.getElementById?.("codex-usage-monitor") || null;
    const hostRect = host?.getBoundingClientRect?.() || null;
    const hostCenterX = hostRect && hostRect.width > 0 ? hostRect.left + (hostRect.width / 2) : null;
    const anchored = hostCenterX === null ? null : visible.map((candidate) => {
      const rect = candidate.node.getBoundingClientRect();
      const distance = hostCenterX < rect.left
        ? rect.left - hostCenterX
        : hostCenterX > rect.right
          ? hostCenterX - rect.right
          : 0;
      return { candidate, distance };
    }).sort((left, right) => left.distance - right.distance)[0]?.candidate || null;
    // Older builds can mount multiple empty markers with no explicit side tab.
    // The first marker then belongs to the main task.
    const active = anchored || visible.at(-1) || candidates[0] || null;
    if (active) return selection(active.threadId);
  }

  return selection(null);
}

const selectionExpression = `(${selectCurrentCodexThread.toString()})(document)`;

export function currentThreadSelectionExpression() {
  return selectionExpression;
}

export function isMainCodexRendererTarget(target) {
  try {
    const url = new URL(String(target?.url || ""));
    const initialRoute = url.searchParams.get("initialRoute");
    // Popped-out local tasks use the normal renderer with an initial route.
    // Keep auxiliary shells (avatar, quick chat, browser prewarm) excluded.
    const taskRoute = /^\/local\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/?$/i;
    return url.protocol === "app:"
      && url.hostname === "-"
      && url.pathname === "/index.html"
      && (initialRoute === null || taskRoute.test(initialRoute));
  } catch {
    return false;
  }
}

export async function syncCurrentThread(session, usageClient, beforeSelection) {
  const selection = await session.evaluate(beforeSelection
    ? `({ heartbeat: ${beforeSelection}, ...${selectionExpression} })` : selectionExpression);
  const threadId = typeof selection?.threadId === "string" ? selection.threadId : null;
  const auxiliaryConversationPresent = selection?.auxiliaryConversationPresent === true;
  const preserved = !threadId && auxiliaryConversationPresent;
  if (!preserved) usageClient.setCurrentThreadId(threadId);
  const result = { threadId, auxiliaryConversationPresent, preserved };
  if (selection?.sideThreadIds?.length) result.sideThreadIds = [...selection.sideThreadIds];
  if (beforeSelection) result.heartbeat = selection?.heartbeat;
  return result;
}

// Keep the selection on its renderer, never on the shared usage collector.
export async function syncWindowThread(session, windowState, beforeSelection) {
  const previous = windowState.threadId ?? null;
  const previousSides = windowState.sideThreadIds ?? [];
  const selection = await syncCurrentThread(session, {
    setCurrentThreadId: (threadId) => { windowState.threadId = threadId; },
  }, beforeSelection);
  windowState.sideThreadIds = selection.sideThreadIds ?? [];
  const changed = previous !== (windowState.threadId ?? null) || previousSides.join() !== windowState.sideThreadIds.join();
  return { ...selection, changed };
}

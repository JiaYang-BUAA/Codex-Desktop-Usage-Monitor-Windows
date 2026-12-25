(() => {
  const registry = window.__CODEX_USAGE_MONITOR_MODULES__ ||= {};
  const COMPOSER_SELECTORS = Object.freeze([
    ".composer-surface-chrome",
    '[data-testid="composer"]',
    '[class*="ComposerLayoutRoot"]',
  ]);
  const EDITABLE_SELECTOR = 'textarea, [contenteditable="true"]';
  const CONTROL_SELECTOR = 'button, [role="button"]';
  const MIN_BAR_WIDTH = 72;
  const APPROVAL_PATTERN = /(?:替我审批|请求批准|完全访问(?:权限)?|自定义(?:\s*\(config\.toml\))?|approve|approval|full access|custom\s*\(config\.toml\))/i;

  const box = (node) => {
    if (!node) return null;
    const rect = node.getBoundingClientRect();
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom };
  };
  const isVisible = (node) => {
    const rect = node?.getBoundingClientRect();
    return Boolean(rect && rect.width > 0 && rect.height > 0);
  };
  const controlText = (node) => `${node?.getAttribute?.("aria-label") || ""} ${node?.getAttribute?.("title") || ""} ${node?.textContent || ""}`.trim();
  const isApprovalControl = (node) => APPROVAL_PATTERN.test(controlText(node));
  const composerSelector = COMPOSER_SELECTORS.join(", ");
  const sideTab = '[data-tab-id^="sidechat:"]';
  const reservations = new Map();
  const clearPlacement = (hostId) => {
    const reservedComposer = reservations.get(hostId);
    if (!reservedComposer) return;
    const { node, value, priority } = reservedComposer;
    if (value) node.style.setProperty("padding-bottom", value, priority);
    else node.style.removeProperty("padding-bottom");
    reservations.delete(hostId);
  };

  // ChatGPT Chat and Work share ComposerLayoutRoot and the top-level mode.
  // Use field metadata, never message contents or the global ChatGPT selector.
  const isChatGptComposer = (node) => {
    const fields = node.matches(EDITABLE_SELECTOR) ? [node] : [...node.querySelectorAll(EDITABLE_SELECTOR)];
    const labels = fields.flatMap((field) => ["aria-label", "placeholder", "data-placeholder"]
      .map((attribute) => field.getAttribute(attribute) || ""));
    if (labels.some((label) => /\bChatGPT\s+(?:Work\b|工作)|\bWork\s+with\s+ChatGPT\b/i.test(label))) return false;
    if (labels.some((label) => /\bChatGPT\b/i.test(label))) return true;
    for (let current = node; current; current = current.parentElement) {
      if (["data-above-composer-conversation-id", "data-conversation-id", "data-thread-id"]
        .some((attribute) => /^chatgpt\s*:/i.test(current.getAttribute(attribute) || ""))) return true;
    }
    return false;
  };

  const isDotComposer = (node) => {
    for (let current = node; current; current = current.parentElement) {
      if (current.getAttribute("data-tab-id")?.startsWith("orbit-activity:")
        || current.style.getPropertyValue("--orbit-message-link-color")
        || current.style.getPropertyValue("--orbit-messages-content-x")) return true;
    }
    return false;
  };

  const findPlacement = (hostId, preferredComposer = null, scope = document) => {
    const isEligible = (node) => (scope === document
      ? !node.closest(sideTab + ', [data-app-shell-focus-area="right-panel"]')
      : scope.contains(node)) && !isChatGptComposer(node) && !isDotComposer(node);
    const visibleEditable = (node) => isVisible(node) && !node.closest(`#${hostId}`);
    const nearestComposer = (editable, composers) => {
      const composer = editable.closest(composerSelector);
      if (!composers.includes(composer) || editable.closest('[hidden], [inert], [aria-hidden="true"]')) return null;
      // Document tabs use the same ComposerLayoutRoot for a floating input.
      // Only accept an input belonging to the active chat on the tabbed desktop.
      const page = editable.closest("[data-app-shell-active-page]");
      if (editable.closest("[data-right-panel-composer-overlay-content]")) return null;
      const home = editable.closest('[data-composer-placement="home"]');
      if (page) {
        if (page.getAttribute("data-app-shell-active-page") !== "true") return null;
        const workLabel = ["aria-label", "placeholder", "data-placeholder"].some(attribute =>
          /\bCodex\b|\bWork with ChatGPT\b|\bChatGPT\s+(?:Work\b|工作)/i.test(editable.getAttribute(attribute) || ""));
        if (home) {
          // A generic prompt or a shared thread-find marker cannot identify Codex Home.
          if (scope !== document || editable.closest("[data-dot-composer]")) return null;
          if (!workLabel && (!home.hasAttribute("data-codex-composer-root")
            || !home.closest("[data-app-shell-main-pane]") || !editable.matches('[data-codex-composer="true"]')
            || editable.closest('[data-chatgpt-composer], [data-merged-composer-mode="chat"]'))) return null;
        } else if (!workLabel && !editable.closest('[data-composer-placement="thread"], [data-thread-find-composer]')) return null;
      } else if (home) {
        return null;
      }
      if (editable.checkVisibility && !editable.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return null;
      // A document tab can cover a still-mounted chat. Check the editable itself
      // and ignore our own portal so opening its popover does not hide it.
      if (document.elementsFromPoint) {
        const rect = box(editable);
        const y = rect.y + rect.height / 2;
        const exposed = [0.5, 0.2, 0.8].some((fraction) => {
          const top = document.elementsFromPoint(rect.x + rect.width * fraction, y)
            .find(node => node.dataset?.codexUsageUi !== "monitor" && node.id !== "codex-usage-dashboard-page");
          return top && editable.contains(top);
        });
        if (!exposed) return null;
      }
      return { composer, strategy: "explicit-editable", home: Boolean(home) };
    };
    // Revalidate the previously selected composer first. Streaming replies can
    // trigger frequent layout checks on pages with many unrelated editors.
    if (preferredComposer?.isConnected && preferredComposer.matches(composerSelector)
        && isVisible(preferredComposer) && isEligible(preferredComposer)) {
      for (const editable of preferredComposer.querySelectorAll(EDITABLE_SELECTOR)) {
        if (!visibleEditable(editable) || !isEligible(editable)) continue;
        const match = nearestComposer(editable, [preferredComposer]);
        if (match) return { ...match, editable, reason: null };
      }
    }
    const composers = [...scope.querySelectorAll(composerSelector)]
      .filter((node) => isVisible(node) && isEligible(node));
    if (scope.matches?.(composerSelector) && isVisible(scope) && isEligible(scope)) composers.unshift(scope);
    const visibleEditables = [...scope.querySelectorAll(EDITABLE_SELECTOR)].filter(visibleEditable);
    const editables = visibleEditables.filter(isEligible);
    const candidates = editables
      .map((editable, order) => {
        const match = nearestComposer(editable, composers);
        return match ? { ...match, editable, order } : null;
      })
      .filter(Boolean)
      .filter((candidate, index, all) => all.findIndex((item) => item.composer === candidate.composer) === index);
    const candidateScore = (candidate) => {
      const controls = [...candidate.composer.querySelectorAll(CONTROL_SELECTOR)]
        .filter((node) => isVisible(node) && !node.closest(`#${hostId}`));
      const composerBox = box(candidate.composer);
      return {
        approval: controls.some(isApprovalControl) ? 1 : 0,
        explicit: candidate.composer.matches(composerSelector) ? 1 : 0,
        x: composerBox?.x ?? Number.POSITIVE_INFINITY,
        order: candidate.order,
      };
    };
    const match = candidates.sort((left, right) => {
      const leftScore = candidateScore(left);
      const rightScore = candidateScore(right);
      return rightScore.approval - leftScore.approval
        || rightScore.explicit - leftScore.explicit
        || leftScore.x - rightScore.x
        || leftScore.order - rightScore.order;
    })[0];
    if (!match) {
      return {
        composer: null,
        strategy: "none",
        reason: visibleEditables.length && !editables.length
          ? visibleEditables.some(isDotComposer) ? "dot-composer" : "chatgpt-composer"
          : editables.length ? "composer-not-found-for-editable" : "visible-editable-not-found",
        editableCount: editables.length,
        composerCount: composers.length,
      };
    }
    return { ...match, reason: null, editableCount: editables.length, composerCount: composers.length };
  };

  const threadIdPattern = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;
  // Follow current-thread.mjs priority, scoped to this input so a cached tab
  // or a side chat cannot supply the ID when leaving Home.
  const composerThreadId = (editable) => {
    const root = editable.closest("[data-codex-composer-root]");
    for (const attr of ["data-above-composer-conversation-id", "data-conversation-id", "data-thread-id"]) {
      const selector = "[" + attr + "]";
      const marker = editable.closest(selector) || root?.querySelector(selector);
      const value = marker?.getAttribute(attr)?.trim();
      if (!value || /^chatgpt\s*:/i.test(value)) continue;
      const id = value.match(threadIdPattern)?.[0];
      if (id) return id.toLowerCase();
    }
    return null;
  };

  // Match the live marker again before mounting. Tabs can switch in between
  // backend samples, and the marker itself normally has no geometry.
  const findSidePlacement = (hostId, preferredComposer, threadId) => {
    for (const marker of document.querySelectorAll(sideTab + " [data-above-composer-conversation-id]")) {
      const value = marker.getAttribute("data-above-composer-conversation-id").trim();
      const id = value.match(threadIdPattern)?.[0];
      if (/^chatgpt\s*:/i.test(value) || id?.toLowerCase() !== threadId
          || marker.closest('[hidden], [inert], [aria-hidden="true"], [data-app-shell-active-page="false"], [data-right-panel-composer-overlay-content]')) continue;
      const tab = marker.closest(sideTab);
      const root = marker.closest("[data-codex-composer-root]");
      const scope = tab.contains(root) ? root : tab;
      const placement = findPlacement(hostId, preferredComposer, scope);
      if (placement.composer) return placement;
    }
    return { composer: null, strategy: "none", reason: "side-chat-not-found" };
  };

  const configurePosition = (host, composer, hostId) => {
    if (reservations.has(hostId) && reservations.get(hostId).node !== composer) clearPlacement(hostId);
    let composerBox = box(composer);
    if (!composerBox) return { ok: false, reason: "composer-box-unavailable" };
    // The context ring is a standalone image next to the model picker. Its
    // space is occupied even though it isn't exposed as a button.
    const controls = [...composer.querySelectorAll(CONTROL_SELECTOR + ', [role="img"][aria-label][data-state]')]
      .filter(node => isVisible(node) && !node.closest(`#${hostId}`)
        && (node.matches(CONTROL_SELECTOR) || !node.closest(CONTROL_SELECTOR)));
    const approval = controls.find(isApprovalControl) || null;
    const controlBoxes = controls.map((node) => ({ node, rect: box(node) })).filter((item) => item.rect);
    const bottomCenter = controlBoxes.reduce((maximum, item) => Math.max(maximum, item.rect.y + item.rect.height / 2), -Infinity);
    const bottomRow = controlBoxes
      .filter((item) => Math.abs(item.rect.y + item.rect.height / 2 - bottomCenter) <= 14)
      .sort((left, right) => left.rect.x - right.rect.x);
    const widestGap = bottomRow.slice(1).reduce((widest, right, index) => {
      const left = bottomRow[index];
      const gap = right.rect.x - left.rect.right;
      return !widest || gap > widest.width ? { left, right, width: gap } : widest;
    }, null);
    let anchor = approval || widestGap?.left.node || bottomRow[0]?.node || null;
    const anchorBox = box(anchor);
    let rowCenter = anchorBox ? anchorBox.y + anchorBox.height / 2 : composerBox.bottom - 22;
    const controlsToRight = controlBoxes
      .filter(({ node, rect }) => rect && node !== anchor && rect.x >= (anchorBox?.right ?? composerBox.x)
        && Math.abs(rect.y + rect.height / 2 - rowCenter) <= 14);
    let leftBoundary = anchorBox?.right ?? composerBox.x + 12;
    let rightBoundary = approval || !widestGap
      ? controlsToRight.reduce((minimum, value) => Math.min(minimum, value.rect.x), composerBox.right)
      : widestGap.right.rect.x;
    let shiftedRight = false;
    if (approval && rightBoundary - leftBoundary - 16 < 104) {
      // Goal/plan chips can occupy the gap immediately after permissions.
      // Keep the same toolbar row and move beyond intervening controls instead
      // of hiding while a usable gap still exists to the right.
      const row = controlBoxes.filter(item => Math.abs(item.rect.y + item.rect.height / 2 - rowCenter) <= 14)
        .sort((left, right) => left.rect.x - right.rect.x);
      for (let index = 0; index < row.length; index += 1) {
        const left = row[index];
        if (left.rect.right < (anchorBox?.right ?? composerBox.x)) continue;
        const boundary = row.slice(index + 1).reduce((minimum, item) => Math.min(minimum, item.rect.x), composerBox.right);
        if (boundary - left.rect.right - 16 < 104) continue;
        anchor = left.node;
        leftBoundary = left.rect.right;
        rightBoundary = boundary;
        shiftedRight = true;
        break;
      }
    }
    // Share the same inline layout in main and side chats. Reclaim a little
    // space from both margins in narrow panes without touching the controls.
    const tight = rightBoundary - leftBoundary - 16 < 180;
    const margin = tight ? 3 : 8;
    let placementX = leftBoundary + margin;
    let available = Math.max(0, Math.floor(rightBoundary - placementX - margin));
    const hostHeight = box(host)?.height || 28;
    // Question cards put an editable in the same row as the toolbar buttons.
    // That apparent button gap is input space, not a safe monitor location.
    const inlineInputs = [...composer.querySelectorAll(EDITABLE_SELECTOR)].map(box)
      .filter((rect) => rect && rect.width > 0 && rect.height > 0
        && rect.y < rowCenter + hostHeight / 2 && rect.bottom > rowCenter - hostHeight / 2
        && rect.x < rightBoundary && rect.right > placementX);
    if (inlineInputs.length) {
      let reservedComposer = reservations.get(hostId);
      if (!reservedComposer) {
        reservedComposer = { node: composer,
          value: composer.style.getPropertyValue("padding-bottom"),
          priority: composer.style.getPropertyPriority("padding-bottom"),
          base: Number.parseFloat(getComputedStyle(composer).paddingBottom) || 0 };
        reservations.set(hostId, reservedComposer);
      }
      // A multi-line question field can extend below the toolbar buttons.
      const extra = Math.max(0, ...inlineInputs.map(rect => rect.bottom - rowCenter - hostHeight / 2));
      composer.style.setProperty("padding-bottom", `${reservedComposer.base + hostHeight + 8 + extra}px`, "important");
      composerBox = box(composer);
      // Clear the rounded corners of the reserved row without hiding a narrow bar.
      const inset = Math.max(12, Math.min(28, (composerBox.width - 104) / 2));
      placementX = composerBox.x + inset;
      available = Math.max(0, Math.floor(composerBox.width - 2 * inset));
      rowCenter = composerBox.bottom - reservedComposer.base - 4 - hostHeight / 2;
    } else if (reservations.has(hostId)) {
      clearPlacement(hostId);
      return configurePosition(host, composer, hostId);
    }
    const reference = anchor || controls.find((node) => /(?:\b5\.\d|model|极高|high)/i.test(controlText(node))) || controls[0];
    if (reference) {
      const referenceStyle = getComputedStyle(reference);
      host.style.setProperty("--usage-color", referenceStyle.color);
      if (referenceStyle.fontSize) host.style.setProperty("--usage-font-size", referenceStyle.fontSize);
      const surface = getComputedStyle(composer).backgroundColor;
      host.style.setProperty("--usage-surface", surface && surface !== "rgba(0, 0, 0, 0)" ? surface : "rgba(255, 255, 255, .96)");
    }
    const placementY = Math.max(8, Math.min(window.innerHeight - hostHeight - 8, rowCenter - hostHeight / 2));
    host.style.setProperty("--usage-left", `${Math.round(placementX)}px`);
    host.style.setProperty("--usage-top", `${Math.round(placementY)}px`);
    host.style.setProperty("--usage-max-width", `${available}px`);
    const apiColumnsVisible = host.dataset.apiColumns !== "false";
    const forecastWidth = 160;
    const columnWidths = [264, 240, forecastWidth];
    if (apiColumnsVisible) columnWidths.push(230, 170);
    const columnCount = Math.max(columnWidths.length, Number.parseInt(host.dataset.columnCount, 10) || 0);
    while (columnWidths.length < columnCount) columnWidths.push(230);
    const columnWidthTotal = columnWidths.reduce((total, width) => total + width, 0);
    const ledgerOpen = host.dataset.ledgerOpen === "true";
    const historyOpen = ledgerOpen || host.dataset.historyOpen === "true";
    const viewportWidth = Math.max(1, window.innerWidth - 24);
    const barTop = Math.round(placementY);
    const barBottom = barTop + hostHeight;
    const panelGap = 8;
    const above = barTop - panelGap - 12;
    const below = window.innerHeight - 12 - barBottom - panelGap;
    const availableHeight = Math.max(1, above, below);
    const naturalWidth = ledgerOpen ? 646 : historyOpen ? 450 : columnWidthTotal + 40;
    const minColumnWidth = 155;
    const comparisonMinimum = 252;
    const comparisonExtra = historyOpen ? 0 : comparisonMinimum - minColumnWidth;
    const popover = host.shadowRoot?.querySelector(".usage-popover");
    const post = !historyOpen && !popover?.hidden && popover?.querySelector(".usage-tibo-activity");
    const body = post && post.querySelector(".usage-tibo-activity-text");
    const grid = post && post.closest(".usage-columns");
    const applyWidth = (width) => {
      const wrapped = columnWidthTotal + 24 > width;
      const columnsPerRow = Math.max(1, Math.min(columnCount, Math.floor((width - 24 - comparisonExtra) / minColumnWidth)));
      host.dataset.wrappedColumns = String(wrapped);
      host.style.setProperty("--usage-column-widths", wrapped
        ? comparisonExtra && columnsPerRow > 1
          ? `minmax(${comparisonMinimum}px, 1fr) repeat(${columnsPerRow - 1}, minmax(0, 1fr))`
          : `repeat(${columnsPerRow}, minmax(0, 1fr))`
        : columnWidths.map(columnWidth => `${columnWidth}px`).join(" "));
      host.style.setProperty("--usage-popover-width", `${width}px`);
      if (!body || !body.clientWidth) return;
      if (post.parentElement !== grid) {
        // The other columns set the bottom of this row. Reserve the timestamp
        // and fit whole lines, irrespective of window scale or text length.
        const footer = post.querySelector(".usage-tibo-footer");
        const available = post.clientHeight - body.offsetTop - footer.offsetHeight;
        const line = parseFloat(getComputedStyle(body).lineHeight);
        const folded = body.scrollHeight > available && line > 0;
        if (folded) body.style.setProperty("--usage-tibo-lines", String(Math.max(1, Math.floor(available / line))));
        body.toggleAttribute("data-folded", folded);
        footer.querySelector("button").hidden = !folded;
        return;
      }
      // Only a deliberate expansion opens the full-width reader.
      const pages = post.querySelector(".usage-tibo-pages");
      pages.hidden = Math.round(body.scrollWidth / body.clientWidth) <= 1;
    };
    const measureFit = (width) => {
      applyWidth(width);
      const height = popover?.offsetHeight || 0;
      return { width, height, scale: Math.min(1, viewportWidth / width, availableHeight / Math.max(1, height)) };
    };
    let fit = measureFit(Math.min(comparisonExtra ? Math.max(comparisonMinimum + 24, viewportWidth) : viewportWidth, naturalWidth));
    if (!historyOpen && fit.scale < 0.75) {
      // In short windows, an extra column can fit the content at a larger font size.
      for (let count = 2; count <= columnCount; count++) {
        const width = count * minColumnWidth + comparisonExtra + 24;
        if (width <= viewportWidth || width >= naturalWidth || viewportWidth / width <= fit.scale) continue;
        const candidate = measureFit(width);
        if (candidate.scale > fit.scale) fit = candidate;
      }
      applyWidth(fit.width);
    }
    const { width: popoverWidth, height, scale } = fit;
    if (body && post.parentElement === grid && body.clientWidth) {
      const pages = post.querySelector(".usage-tibo-pages");
      const count = Math.max(1, Math.round(body.scrollWidth / body.clientWidth));
      const show = index => {
        const page = Math.max(0, Math.min(index, count - 1));
        post.dataset.page = String(page);
        body.scrollLeft = Math.round(page * body.scrollWidth / count);
        const label = pages.querySelector("span");
        const text = `${page + 1} / ${count}`;
        if (label.textContent !== text) label.textContent = text;
        pages.firstElementChild.disabled = page === 0;
        pages.lastElementChild.disabled = page === count - 1;
      };
      pages.firstElementChild.onclick = () => show(Number(post.dataset.page) - 1);
      pages.lastElementChild.onclick = () => show(Number(post.dataset.page) + 1);
      show(Number(post.dataset.page || 0));
    }
    // Keep the bar clickable on either side of the expanded panel.
    const scaledHeight = height * scale;
    const bottomEdge = scaledHeight <= above + 0.01 ? barTop - panelGap : barBottom + panelGap + scaledHeight;
    host.style.setProperty("--usage-popover-scale", String(scale));
    host.style.setProperty("--usage-popover-bottom", `${barBottom - bottomEdge}px`);
    const desiredLeftExtension = -forecastWidth;
    const rightEdgeShift = window.innerWidth - 12 - placementX - popoverWidth * scale;
    const popoverShift = Math.max(12 - placementX, historyOpen
      ? Math.min(-16, rightEdgeShift)
      : Math.min(desiredLeftExtension, rightEdgeShift) - 16);
    host.style.setProperty("--usage-popover-shift", `${popoverShift}px`);
    host.dataset.anchor = inlineInputs.length ? "reserved-composer-row"
      : shiftedRight ? "right-control-gap" : approval ? "approval" : widestGap ? "control-gap" : anchor ? "control" : "composer-left";
    host.dataset.ledgerWrap = String(available < 385);
    host.dataset.compact = String(available < 210);
    host.dataset.tight = String(tight && !inlineInputs.length);
    host.hidden = available < MIN_BAR_WIDTH;
    return {
      ok: !host.hidden,
      reason: host.hidden ? "insufficient-composer-width" : null,
      anchor: host.dataset.anchor,
      availableWidth: available,
      controlCount: controls.length,
    };
  };

  registry.placement = Object.freeze({ box, findPlacement, findSidePlacement, composerThreadId, configurePosition, clearPlacement });
})();

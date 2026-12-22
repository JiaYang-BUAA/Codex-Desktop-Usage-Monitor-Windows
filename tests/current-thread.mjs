import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import {
  currentThreadSelectionExpression,
  isMainCodexRendererTarget,
  selectCurrentCodexThread,
  syncCurrentThread,
  syncWindowThread,
} from "../scripts/current-thread.mjs";

const codexThreadId = "019fb3b1-2638-7bb0-9a90-ec83b5bca0f2";
const chatGptThreadId = "019fb3b1-2638-7bb0-9a90-ec83b5bca5e774";

assert.equal(isMainCodexRendererTarget({ url: "app://-/index.html" }), true);
assert.equal(isMainCodexRendererTarget({ url: "app://-/index.html?theme=dark" }), true);
assert.equal(isMainCodexRendererTarget({ url: `app://-/index.html?initialRoute=${encodeURIComponent(`/local/${codexThreadId}`)}` }), true, "popped-out local task windows are eligible for injection");
assert.equal(isMainCodexRendererTarget({ url: `app://-/index.html?theme=dark&initialRoute=/local/${codexThreadId}/` }), true);
assert.equal(isMainCodexRendererTarget({ url: "app://-/index.html?initialRoute=/local/not-a-task" }), false);
assert.equal(isMainCodexRendererTarget({ url: `app://-/index.html?initialRoute=/local/${codexThreadId}/unknown` }), false);
assert.equal(isMainCodexRendererTarget({ url: "app://-/detached-window.html?initialRoute=%2Fdetached-window" }), false);
assert.equal(isMainCodexRendererTarget({ url: "app://-/detached-window.html" }), false);
assert.equal(isMainCodexRendererTarget({ url: "app://-/detached-window.html?initialRoute=%2Favatar-overlay" }), false);
assert.equal(isMainCodexRendererTarget({ url: "app://other/index.html" }), false);
assert.equal(isMainCodexRendererTarget({ url: "app://-/index.html?initialRoute=%2Fchatgpt%2Fquick-chat-prewarm" }), false);
assert.equal(isMainCodexRendererTarget({ url: "app://-/index.html?initialRoute=%2Favatar-overlay" }), false);
assert.equal(isMainCodexRendererTarget({ url: "https://chatgpt.com/" }), false);
assert.equal(isMainCodexRendererTarget({ url: "not a url" }), false);

function createDom(markup) {
  return new JSDOM(`<!doctype html><body>${markup}</body>`, { runScripts: "outside-only" });
}

{
  const otherThreadId = "01a0f260-c8d0-7890-8c72-81e0efc8ace9";
  const dom = createDom(`
    <div data-app-shell-active-page="false"><div data-above-composer-conversation-id="${codexThreadId}"></div></div>
    <div data-app-shell-active-page="true"><div data-above-composer-conversation-id="${otherThreadId}"></div></div>
  `);
  try {
    const pages = dom.window.document.querySelectorAll('[data-app-shell-active-page]');
    assert.equal(selectCurrentCodexThread(dom.window.document).threadId, otherThreadId);
    assert.equal(JSON.parse(JSON.stringify(dom.window.eval(currentThreadSelectionExpression()))).threadId, otherThreadId);
    pages[0].setAttribute('data-app-shell-active-page', 'true');
    pages[1].setAttribute('data-app-shell-active-page', 'false');
    assert.equal(selectCurrentCodexThread(dom.window.document).threadId, codexThreadId, 'switching cached pages changes task');
    pages[0].setAttribute('data-app-shell-active-page', 'false');
    assert.equal(selectCurrentCodexThread(dom.window.document).threadId, null, 'no active task must not read cached pages');
    pages[0].setAttribute('data-app-shell-active-page', 'true');
    pages[0].setAttribute('inert', '');
    assert.equal(selectCurrentCodexThread(dom.window.document).threadId, null);
    pages[0].removeAttribute('inert');
    pages[0].setAttribute('aria-hidden', 'true');
    assert.equal(selectCurrentCodexThread(dom.window.document).threadId, null);
    pages[0].removeAttribute('aria-hidden');
    const calls = [];
    const session = { evaluate: expression => dom.window.eval(expression) };
    const client = { setCurrentThreadId: id => calls.push(id) };
    await syncCurrentThread(session, client);
    pages[0].setAttribute('data-app-shell-active-page', 'false');
    pages[1].setAttribute('data-app-shell-active-page', 'true');
    await syncCurrentThread(session, client);
    assert.deepEqual(calls, [codexThreadId, otherThreadId], 'backend switches to the active task');
  } finally { dom.window.close(); }
}

{
  const dom = createDom(`
    <div data-above-composer-conversation-id="${codexThreadId}"></div>
    <div data-above-composer-conversation-id="chatgpt:${chatGptThreadId}"></div>
  `);
  try {
    assert.deepEqual(selectCurrentCodexThread(dom.window.document), {
      threadId: codexThreadId,
      auxiliaryConversationPresent: true,
    });
    assert.deepEqual(JSON.parse(JSON.stringify(dom.window.eval(currentThreadSelectionExpression()))), {
      threadId: codexThreadId,
      auxiliaryConversationPresent: true,
    });
  } finally {
    dom.window.close();
  }
}

{
  const sideThreadId = "01a0244b-039c-7301-9aa1-33ad7fef9b93";
  const dom = createDom(`
    <div id="codex-usage-monitor"></div>
    <div id="main-marker" data-above-composer-conversation-id="${codexThreadId}"></div>
    <div id="side-marker" data-above-composer-conversation-id="${sideThreadId}"></div>
  `);
  try {
    dom.window.document.getElementById("codex-usage-monitor").getBoundingClientRect = () => ({
      left: 220, right: 370, top: 700, bottom: 728, width: 150, height: 28,
    });
    dom.window.document.getElementById("main-marker").getBoundingClientRect = () => ({
      left: 100, right: 600, top: 600, bottom: 632, width: 500, height: 32,
    });
    dom.window.document.getElementById("side-marker").getBoundingClientRect = () => ({
      left: 650, right: 950, top: 600, bottom: 632, width: 300, height: 32,
    });
    assert.deepEqual(selectCurrentCodexThread(dom.window.document), {
      threadId: codexThreadId,
      auxiliaryConversationPresent: false,
    });
  } finally {
    dom.window.close();
  }
}

{
  const sideThreadId = "01a0e0de-7c51-7bf0-b364-3bc4a5292696";
  const dom = createDom(`
    <div id="codex-usage-monitor"></div>
    <div data-above-composer-conversation-id="${codexThreadId}"></div>
    <div data-above-composer-conversation-id="${sideThreadId}"></div>
  `);
  try {
    // Codex hides empty composer markers even while both task panes exist.
    assert.deepEqual(selectCurrentCodexThread(dom.window.document), {
      threadId: codexThreadId,
      auxiliaryConversationPresent: false,
    });
  } finally {
    dom.window.close();
  }
}

{
  const sideId = "01a0244b-039c-7301-9aa1-33ad7fef9b93";
  const otherId = "01a0e0de-7c51-7bf0-b364-3bc4a5292696";
  const marker = id => `<div data-above-composer-conversation-id="${id}"></div>`;
  const dom = createDom(`
    <div data-app-shell-active-page="false"><div data-tab-id="sidechat:cached">${marker(otherId)}</div></div>
    <div data-app-shell-active-page="true">
      <div data-app-shell-focus-area="right-panel">
        <div data-tab-id="sidechat:${otherId}" id="side" style="display:contents">
          <div contenteditable="true"></div>
          <div data-codex-composer-root>${marker(sideId.toUpperCase())}<textarea hidden></textarea><textarea></textarea></div>
        </div>
        <div data-tab-id="sidechat:other" hidden>${marker(otherId)}</div>
        <div data-tab-id="sidechat:old" aria-hidden="true">${marker(otherId)}</div>
        <div data-tab-id="sidechat:disabled" inert>${marker(otherId)}</div>
        <div data-tab-id="sidechat:overlay" data-right-panel-composer-overlay-content>${marker(otherId)}</div>
        <div data-tab-id="sidechat:chatgpt">${marker("chatgpt:" + otherId)}</div>
        <div data-tab-id="sidechat:invalid">${marker(otherId + "f")}</div>
        <div data-tab-id="sidechat:unready" data-thread-id="${otherId}"></div>
        ${marker(otherId)}
      </div>
      <div data-app-shell-main-pane>${marker(codexThreadId)}</div>
    </div>
  `);
  try {
    const doc = dom.window.document;
    const side = doc.getElementById("side");
    side.querySelector("textarea[hidden]").checkVisibility = () => false;
    const input = side.querySelector("textarea:not([hidden])");
    side.checkVisibility = () => false; // display:contents has no box.
    input.checkVisibility = () => true;
    const state = { threadId: codexThreadId };
    const session = { evaluate: expression => dom.window.eval(expression) };
    const poll = () => syncWindowThread(session, state);
    assert.equal((await poll()).changed, true, "opening a side chat changes the window even if the main ID stays put");
    assert.deepEqual(state, { threadId: codexThreadId, sideThreadIds: [sideId] });
    const sideMarker = side.querySelector("[data-above-composer-conversation-id]");
    sideMarker.getBoundingClientRect = () => ({ width: 50, height: 40 });
    const copy = sideMarker.cloneNode();
    side.append(copy);
    assert.equal((await poll()).changed, false, "a duplicate or larger side marker cannot displace the main marker");
    copy.remove();
    const other = doc.querySelector('[data-tab-id="sidechat:other"]');
    other.hidden = false;
    await poll();
    assert.deepEqual(state.sideThreadIds, [sideId, otherId]);
    other.after(side);
    assert.equal((await poll()).changed, false, "DOM reordering does not change the visible set");
    other.hidden = true;
    sideMarker.setAttribute("data-above-composer-conversation-id", "thread/" + otherId);
    assert.equal((await poll()).changed, true);
    assert.deepEqual(state.sideThreadIds, [otherId]);
    input.checkVisibility = () => false;
    assert.equal((await poll()).changed, true);
    assert.deepEqual(state.sideThreadIds, []);
    input.checkVisibility = () => true;
    sideMarker.setAttribute("data-above-composer-conversation-id", codexThreadId);
    assert.equal((await poll()).changed, false, "a duplicate of the main thread is not a new session");
    sideMarker.setAttribute("data-above-composer-conversation-id", sideId);
    doc.querySelector("[data-app-shell-main-pane]").remove();
    await poll();
    assert.deepEqual(state, { threadId: null, sideThreadIds: [sideId] }, "a side chat cannot become the main task during navigation");
    side.remove();
    assert.equal((await poll()).changed, true);
    assert.deepEqual(state.sideThreadIds, []);
  } finally {
    dom.window.close();
  }
}

{
  const dom = createDom(`<div data-conversation-id="CHATGPT: ${chatGptThreadId}"></div>`);
  try {
    assert.deepEqual(selectCurrentCodexThread(dom.window.document), {
      threadId: null,
      auxiliaryConversationPresent: true,
    });
  } finally {
    dom.window.close();
  }
}

{
  const dom = createDom(`<div data-thread-id="thread/${codexThreadId}"></div>`);
  const calls = [];
  const usageClient = {
    currentThreadId: null,
    setCurrentThreadId(value) {
      calls.push(value);
      this.currentThreadId = value;
    },
  };
  const session = { evaluate: (expression) => dom.window.eval(expression) };
  try {
    assert.deepEqual(await syncCurrentThread(session, usageClient), {
      threadId: codexThreadId,
      auxiliaryConversationPresent: false,
      preserved: false,
    });
    assert.deepEqual(calls, [codexThreadId]);

    dom.window.document.body.innerHTML = `<div data-thread-id="chatgpt:${chatGptThreadId}"></div>`;
    assert.deepEqual(await syncCurrentThread(session, usageClient), {
      threadId: null,
      auxiliaryConversationPresent: true,
      preserved: true,
    });
    assert.deepEqual(calls, [codexThreadId]);
    assert.equal(usageClient.currentThreadId, codexThreadId);

    dom.window.document.body.replaceChildren();
    assert.deepEqual(await syncCurrentThread(session, usageClient), {
      threadId: null,
      auxiliaryConversationPresent: false,
      preserved: false,
    });
    assert.deepEqual(calls, [codexThreadId, null]);
  } finally {
    dom.window.close();
  }
}

{
  const secondId = "01a0244b-039c-7301-9aa1-33ad7fef9b93";
  const main = createDom(`<div data-thread-id="${codexThreadId}"></div>`);
  const detached = createDom(`<div data-thread-id="${secondId}"></div>`);
  const first = { threadId: null };
  const second = { threadId: null };
  const mainSession = { evaluate: (expression) => main.window.eval(expression) };
  const detachedSession = { evaluate: (expression) => detached.window.eval(expression) };
  try {
    await Promise.all([syncWindowThread(mainSession, first), syncWindowThread(detachedSession, second)]);
    assert.equal(first.threadId, codexThreadId);
    assert.equal(second.threadId, secondId);
    assert.equal((await syncWindowThread(mainSession, first)).changed, false);
    detached.window.document.body.innerHTML = `<div data-thread-id="chatgpt:${chatGptThreadId}"></div>`;
    assert.equal((await syncWindowThread(detachedSession, second)).preserved, true);
    assert.equal(second.threadId, secondId, "auxiliary chat cannot inherit another window's task");
    detached.window.document.body.replaceChildren();
    assert.equal((await syncWindowThread(detachedSession, second)).changed, true);
    assert.equal(second.threadId, null, "an empty/reloaded window clears only its own selection");
    assert.equal(first.threadId, codexThreadId);
    detached.window.document.body.innerHTML = `<div data-thread-id="${codexThreadId}"></div>`;
    await syncWindowThread(detachedSession, second);
    assert.equal(second.threadId, first.threadId, "two windows can show the same task");
  } finally {
    main.window.close();
    detached.window.close();
  }
}

console.log("PASS: current Codex task selection stays anchored per window across side-chat transitions.");

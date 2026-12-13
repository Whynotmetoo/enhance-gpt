import assert from "node:assert/strict";
import test from "node:test";
import { clampScrollTop, scrollResolvedOutlineTarget, scrollToOutlineItem } from "../src/content/features/conversationOutline/scroll.ts";

test("clamps normal and reverse-flex scroll coordinates without losing negative offsets", () => {
  const saved = globalThis.window;
  let direction = "column";
  globalThis.window = { getComputedStyle: () => ({ flexDirection: direction }) };
  const container = { scrollHeight: 2000, clientHeight: 500 };
  try {
    assert.equal(clampScrollTop(container, 700), 700);
    assert.equal(clampScrollTop(container, -700), 0);
    assert.equal(clampScrollTop(container, 2500), 1500);
    direction = "column-reverse";
    assert.equal(clampScrollTop(container, -700), -700);
    assert.equal(clampScrollTop(container, -2500), -1500);
    assert.equal(clampScrollTop(container, 100), 0);
    assert.equal(clampScrollTop({ scrollHeight: 500, clientHeight: 500 }, -100), 0);
  } finally {
    globalThis.window = saved;
  }
});

test("signals direction and skips animation frames when moving the ChatGPT timeline", () => {
  const saved = { document: globalThis.document, window: globalThis.window, WheelEvent: globalThis.WheelEvent };
  const calls = [];
  let isTimeline = true;
  let top = -200;
  const scroller = {
    scrollTop: 900,
    scrollHeight: 2000,
    clientHeight: 500,
    getBoundingClientRect: () => ({ top: 0 }),
    matches: (selector) => isTimeline && selector === "[data-app-action-timeline-scroll]",
    dispatchEvent: (event) => calls.push([event.type, event.deltaY, event.bubbles]),
    scrollTo: ({ top, behavior }) => calls.push([top, behavior])
  };
  const target = { parentElement: scroller, getBoundingClientRect: () => ({ top }) };
  globalThis.document = {};
  globalThis.window = { getComputedStyle: () => ({ overflowY: "auto", flexDirection: "column" }) };
  globalThis.WheelEvent = class {
    constructor(type, options) { Object.assign(this, { type }, options); }
  };

  try {
    scrollResolvedOutlineTarget(target, "auto");
    assert.deepEqual(calls, [["wheel", -1, true], [610, "auto"]]);
    calls.length = 0;
    top = 300;
    scrollResolvedOutlineTarget(target, "auto");
    assert.deepEqual(calls, [["wheel", 1, true], [1110, "auto"]]);
    calls.length = 0;
    top = -200;
    scrollResolvedOutlineTarget(target, "smooth");
    assert.deepEqual(calls, [["wheel", -1, true], [610, "instant"]]);
    calls.length = 0;
    top = -200;
    isTimeline = false;
    scrollResolvedOutlineTarget(target, "auto");
    assert.deepEqual(calls, [[610, "auto"]]);
  } finally {
    Object.assign(globalThis, saved);
  }
});

test("mounts the last API prompt by seeking the ChatGPT timeline end", () => {
  const saved = { document: globalThis.document, window: globalThis.window, WheelEvent: globalThis.WheelEvent, getComputedStyle: globalThis.getComputedStyle };
  const calls = [];
  const scroller = {
    scrollTop: 200,
    scrollHeight: 30000,
    clientHeight: 500,
    matches: (selector) => selector === "[data-app-action-timeline-scroll]",
    dispatchEvent: () => {},
    scrollTo: (options) => calls.push(options)
  };
  const visibleRoot = {
    getBoundingClientRect: () => ({ width: 800, height: 500 }),
    querySelector: (selector) => scroller.matches(selector) ? scroller : null,
    querySelectorAll: () => []
  };
  const anchor = { isConnected: true, parentElement: scroller, getBoundingClientRect: () => ({ top: 150, bottom: 190 }) };
  const items = [
    { kind: "user", messageId: "first", headingIndex: null, element: anchor, source: "api" },
    { kind: "user", messageId: "middle", headingIndex: null, element: null, source: "api", level: 1 },
    { kind: "user", messageId: "last", headingIndex: null, element: null, source: "api", level: 1 },
    { kind: "heading", messageId: "answer", headingIndex: 0, element: null, source: "api", level: 2 }
  ];
  globalThis.document = { querySelectorAll: (selector) => selector === "main" ? [visibleRoot] : [] };
  globalThis.getComputedStyle = () => ({ display: "block", visibility: "visible" });
  globalThis.window = { innerHeight: 500, getComputedStyle: () => ({ overflowY: "auto", flexDirection: "column" }) };
  globalThis.WheelEvent = class {};

  try {
    assert.equal(scrollToOutlineItem(items, 2, "auto"), false);
    assert.deepEqual(calls, [{ top: 29500, behavior: "auto" }]);
    calls.length = 0;
    scrollToOutlineItem(items, 1, "auto");
    assert.ok(calls[0].top < 29500, "an earlier prompt uses the ordinary search");
    calls.length = 0;
    items[2].source = "dom";
    scrollToOutlineItem(items, 2, "auto");
    assert.ok(calls[0].top < 29500, "a DOM-only slice cannot use the timeline end");
  } finally {
    Object.assign(globalThis, saved);
  }
});

test("resolves explicit rendered message ids and excludes role labels from headings", async () => {
  const { exactOutlineElement } = await import("../src/content/features/conversationOutline/domOutline.ts");
  const savedDocument = globalThis.document;
  const savedStyle = globalThis.getComputedStyle;
  const heading = {
    matches: () => false, closest: () => null,
    getBoundingClientRect: () => ({ width: 100, height: 24 })
  };
  const roleLabel = { matches: () => true };
  const message = {
    hasAttribute: name => name === "data-chatgpt-search-message-ids",
    closest: () => null,
    getBoundingClientRect: () => ({ width: 100, height: 24 }),
    querySelectorAll: selector => {
      assert.ok(selector.includes('[data-markdown-text-style="assistant-message"] :is('));
      assert.ok(selector.includes(".markdown :is("));
      return [roleLabel, heading];
    }
  };
  const root = {
    getBoundingClientRect: () => ({ width: 100, height: 240 }),
    querySelectorAll: selector => selector === '[data-chatgpt-selection-message-id="message-1"]' ? [message] : []
  };
  globalThis.document = { querySelectorAll: selector => selector === "main" ? [root] : [] };
  globalThis.getComputedStyle = () => ({ visibility: "visible", display: "block" });
  try {
    assert.equal(exactOutlineElement({ messageId: "message-1", headingIndex: null }), message);
    assert.equal(exactOutlineElement({ messageId: "message-1", headingIndex: 0 }), heading);
  } finally {
    globalThis.document = savedDocument;
    globalThis.getComputedStyle = savedStyle;
  }
});

test("targets the preceding user turn shell for an unmounted answer heading", async () => {
  const { targetTurnShell } = await import("../src/content/features/conversationOutline/scroll.ts");
  const saved = { document: globalThis.document, getComputedStyle: globalThis.getComputedStyle };
  const shell = {};
  const root = {
    getBoundingClientRect: () => ({ width: 100, height: 240 }),
    querySelector: selector => selector === '[data-turn-key="user-2"]' ? shell : null
  };
  globalThis.document = { querySelectorAll: selector => selector === "main" ? [root] : [] };
  globalThis.getComputedStyle = () => ({ visibility: "visible", display: "block" });
  try {
    const items = [{ kind: "user", messageId: "user-1" }, { kind: "user", messageId: "user-2" }, { kind: "heading", messageId: "answer-2" }];
    assert.equal(targetTurnShell(items, 2), shell);
    assert.equal(targetTurnShell(items, 1), shell);
    assert.equal(targetTurnShell(items, 0), null);
  } finally { Object.assign(globalThis, saved); }
});

test("tracks elapsed stall time and renews the grace period for progress or loading", async () => {
  const { pendingScrollProgressAt } = await import("../src/content/features/conversationOutline/scroll.ts");
  const previous = { lastProgressAt: 1000, lastScrollTop: -500, lastScrollHeight: 2000, lastMountedMessages: "a|b" };
  const current = { position: -500, height: 2000, messages: "a|b", loading: false };
  assert.equal(pendingScrollProgressAt(previous, current, 4000), 1000);
  for (const change of [{ messages: "b|c" }, { height: 2500 }, { position: -600 }, { loading: true }]) {
    assert.equal(pendingScrollProgressAt(previous, { ...current, ...change }, 4000), 4000);
  }
});

test("aggregate search ids never select an intermediate tool message", async () => {
  const { messageIdFromElement } = await import("../src/content/features/conversationOutline/domOutline.ts");
  const unit = (tokens, renderedIds = []) => ({
    getAttribute: name => name === "data-chatgpt-search-message-ids" ? tokens : null,
    querySelectorAll: () => renderedIds.map(id => ({
      closest: () => ({ getAttribute: () => id })
    }))
  });
  assert.equal(messageIdFromElement(unit("tool final", ["final"])), "final");
  assert.equal(messageIdFromElement(unit("tool final")), null);
  assert.equal(messageIdFromElement(unit("final final")), "final");
  assert.equal(messageIdFromElement(unit("tool a b", ["a", "b"])), null);
});

test("busy transcripts still scroll toward unmounted targets and respect the deadline", async () => {
  const { nextPendingScroll } = await import("../src/content/features/conversationOutline/scroll.ts");
  const savedDocument = globalThis.document;
  const savedWindow = globalThis.window;
  const calls = [];
  let busy = true;
  const savedNow = Date.now;
  let now = 100000;
  Date.now = () => now;
  const container = {
    scrollTop: 0, scrollHeight: 10000, clientHeight: 500,
    matches: () => false, querySelector: () => busy ? {} : null, querySelectorAll: () => [],
    scrollTo: options => calls.push(options)
  };
  const anchor = {
    isConnected: true, parentElement: container,
    getBoundingClientRect: () => ({ top: 0, bottom: 100 })
  };
  globalThis.document = { querySelectorAll: () => [], scrollingElement: container };
  globalThis.window = {
    innerHeight: 500,
    getComputedStyle: () => ({ overflowY: "auto", flexDirection: "column" })
  };
  try {
    const items = [
      { id: "a", kind: "user", messageId: "a", element: anchor, level: 1 },
      { id: "b", kind: "user", messageId: "b", element: null, level: 1 }
    ];
    const pending = { id: "b", index: 1, lastProgressAt: Date.now(), startedAt: Date.now() };
    assert.ok(nextPendingScroll(items, pending));
    assert.equal(calls.length, 1);
    assert.ok(calls[0].top > 0);
    assert.equal(nextPendingScroll(items, { ...pending, startedAt: Date.now() - 60001 }), null);
    assert.equal(calls.length, 1);
    busy = false;
    let retry = nextPendingScroll(items, pending);
    for (let i = 0; i < 12; i += 1) {
      now += 240;
      retry = nextPendingScroll(items, retry);
      assert.ok(retry, "unmarked loading lasting more than two seconds must not cancel");
    }
    now = 109999;
    assert.ok(nextPendingScroll(items, retry));
    now = 110000;
    assert.equal(nextPendingScroll(items, retry), null);
    now = 108000;
    container.scrollHeight += 1000;
    retry = nextPendingScroll(items, retry);
    now = 115000;
    assert.ok(nextPendingScroll(items, retry), "new content renews the grace period");
  } finally {
    Date.now = savedNow;
    globalThis.document = savedDocument;
    globalThis.window = savedWindow;
  }
});

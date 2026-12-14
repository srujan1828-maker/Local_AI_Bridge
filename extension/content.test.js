const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");

for (const hasButton of [false, true]) {
  const scenario = hasButton ? "the old conversation persists" : "the new-chat control is missing";
  test(`new-chat mode stops before prompt entry when ${scenario}`, async () => {
    let listener;
    let now = 0;
    let clicks = 0;
    let promptLookups = 0;
    const button = {
      isConnected: true,
      getBoundingClientRect: () => ({ width: 30, height: 20 }),
      click: () => { clicks++; },
    };
    const context = {
      chrome: { runtime: {
        getManifest: () => ({ version: "test" }),
        onMessage: { addListener: (handler) => { listener = handler; } },
      } },
      window: { getComputedStyle: () => ({}) },
      document: { querySelectorAll(selector) {
        if (selector === ".new-chat") return hasButton ? [button] : [];
        if (selector === ".assistant") return [button];
        if (selector === ".prompt") promptLookups++;
        return [];
      } },
      Date: { now: () => now },
      setTimeout(callback, delay) { now += delay; queueMicrotask(callback); },
    };
    vm.runInNewContext(readFileSync(join(__dirname, "content.js"), "utf8"), context);
    const result = await new Promise((resolve) => listener({
      type: "run_prompt", job_id: "job", new_chat: true, prompt: "new task",
      site_config: {
        new_chat_button: [".new-chat"], assistant_message: [".assistant"], prompt_input: [".prompt"],
      },
    }, {}, resolve));
    assert.equal(result.ok, false);
    assert.match(result.error, hasButton ? /did not clear/ : /unavailable/);
    assert.equal(clicks, Number(hasButton));
    assert.equal(promptLookups, 0);
  });
}

for (const scenario of ["rejects a duplicated prompt", "reads an in-place browser reply", "detects an ignored Send"]) {
  const doubled = scenario === "rejects a duplicated prompt";
  const ignored = scenario === "detects an ignored Send";
  test(scenario, async () => {
    let listener;
    let now = 0;
    let sends = 0;
    const reply = { innerText: "previous turn" };
    const element = { isConnected: true, getBoundingClientRect: () => ({width: 8, height: 8}),
      getAttribute: () => null };
    class TextArea {
      set value(text) { this.contents = doubled ? text + text : text; }
      get value() { return this.contents; }
    }
    const input = Object.assign(new TextArea(), element, {
      tagName: "TEXTAREA", focus() {}, dispatchEvent() {},
    });
    const send = { ...element, click() { sends++; if (!ignored) reply.innerText = "current reply"; } };
    const elements = { ".input": [input], ".send": [send], ".assistant": [reply] };
    vm.runInNewContext(readFileSync(join(__dirname, "content.js"), "utf8"), {
      chrome: { runtime: { getManifest: () => ({version:"test"}),
        onMessage: { addListener(fn) { listener = fn; } } } },
      window: { getComputedStyle: () => ({}), HTMLTextAreaElement: TextArea,
        location: { href: "https://gemini.google.com/app/test" } },
      document: { querySelectorAll: (selector) => elements[selector] || [] },
      InputEvent: class {}, Event: class {}, Date: { now: () => now },
      setTimeout(fn, ms) { now += ms; queueMicrotask(fn); },
    });
    const result = await new Promise(resolve => listener({
      type: "run_prompt", job_id: "unit", prompt: "Run the requested check",
      site_config: { prompt_input: [".input"], send_button: [".send"],
        assistant_message: [".assistant"] },
    }, {}, resolve));
    assert.equal(sends, doubled ? 0 : 1);
    assert.equal(result.ok, !doubled && !ignored);
    if (doubled) assert.match(result.error, /did not retain the full prompt/);
    else if (ignored) {
      assert.match(result.error, /did not acknowledge submission/);
      assert.ok(now < 7000);
    }
    else assert.equal(result.text, "current reply");
  });
}

test("a long multiline rich-editor prompt survives inline BR removal and is submitted once", async () => {
  let listener;
  let now = 0;
  let sends = 0;
  const text = ("### Heading\n" + "x".repeat(690) + "\n\n").repeat(68).trim();
  const reply = { innerText: "" };
  function makeElement(tagName) {
    return { tagName, nodeType: 1, childNodes: [], isConnected: true,
      appendChild(child) { this.childNodes.push(child); },
      getBoundingClientRect: () => ({ width: 100, height: 50 }), getAttribute: () => null };
  }
  const editor = Object.assign(makeElement("DIV"), {
    focus() {},
    replaceChildren(frag) { this.childNodes = frag?.childNodes || []; },
    dispatchEvent(event) {
      if (event.type !== "input") return;
      for (const p of this.childNodes) {
        if (p.childNodes.length > 1) p.childNodes = p.childNodes.filter(n => n.tagName !== "BR");
      }
    },
  });
  const send = Object.assign(makeElement("BUTTON"), { click() {
    const lines = editor.childNodes.map(p => p.childNodes.map(n => n.nodeValue || "").join(""));
    assert.equal(lines.join("\n"), text);
    sends++;
    reply.innerText = "OK";
  } });
  const selectors = { ".editor": [editor], ".send": [send], ".reply": [reply] };
  class MockEvent { constructor(type) { this.type = type; } }
  vm.runInNewContext(readFileSync(join(__dirname, "content.js"), "utf8"), {
    chrome: { runtime: { getManifest: () => ({version: "test"}),
      onMessage: {addListener(fn) { listener = fn; }} } },
    window: { getComputedStyle: () => ({}), location: { href: "https://gemini.google.com/app" } },
    document: { querySelectorAll: selector => selectors[selector] || [],
      createDocumentFragment: () => makeElement("FRAGMENT"), createElement: tag => makeElement(tag.toUpperCase()),
      createTextNode: value => ({nodeType: 3, nodeValue: value}) },
    Event: MockEvent, InputEvent: MockEvent, KeyboardEvent: MockEvent,
    Date: { now: () => now }, setTimeout(fn, delay) { now += delay; queueMicrotask(fn); },
  });
  const result = await new Promise(resolve => listener({
    type: "run_prompt", job_id: "multiline", prompt: text,
    site_config: { prompt_input: [".editor"], send_button: [".send"], assistant_message: [".reply"] },
  }, {}, resolve));
  assert.equal(result.text, "OK");
  assert.equal(sends, 1);
});

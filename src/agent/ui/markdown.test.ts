import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { renderMarkdown } from "./markdown.js";

interface MockNode {
  nodeType: number;
  tagName?: string;
  textContent: string;
  className: string;
  children: MockNode[];
  appendChild(child: MockNode): MockNode;
}

function makeMockDocument() {
  const createEl = (tagName: string): MockNode => {
    const node: MockNode = {
      nodeType: 1,
      tagName: tagName.toUpperCase(),
      textContent: "",
      className: "",
      children: [],
      appendChild(child) {
        this.children.push(child);
        return child;
      },
    };
    return node;
  };
  const createTextNode = (text: string): MockNode => ({
    nodeType: 3,
    textContent: text,
    className: "",
    children: [],
    appendChild() {
      throw new Error("text node cannot have children");
    },
  });
  return {
    createElement: createEl,
    createTextNode,
    root: createEl("div"),
  };
}

function collectTags(node: MockNode): string[] {
  const tags: string[] = [];
  if (node.tagName) {
    tags.push(node.tagName);
  }
  for (const c of node.children) {
    tags.push(...collectTags(c));
  }
  return tags;
}

function collectText(node: MockNode): string {
  if (node.nodeType === 3) {
    return node.textContent;
  }
  if (node.children.length === 0) {
    return node.textContent;
  }
  return node.children.map(collectText).join("");
}

describe("renderMarkdown", () => {
  it("renders headings, bold, inline code, lists, and fenced code with DOM nodes", () => {
    const mock = makeMockDocument();
    const md = [
      "# Title",
      "",
      "Hello **world** and `code`.",
      "",
      "- item 1",
      "- item 2",
      "",
      "1. first",
      "2. second",
      "",
      "```ts",
      "const x = 1;",
      "```",
    ].join("\n");

    renderMarkdown(mock.root as never, md, mock as never);
    const tags = collectTags(mock.root);
    assert.ok(tags.includes("H1"));
    assert.ok(tags.includes("STRONG"));
    assert.ok(tags.includes("CODE"));
    assert.ok(tags.includes("UL"));
    assert.ok(tags.includes("OL"));
    assert.ok(tags.includes("LI"));
    assert.ok(tags.includes("PRE"));
    assert.ok(collectText(mock.root).includes("const x = 1;"));
  });

  it("escapes hostile HTML and blocks javascript: links, showing http(s) links as text with URL", () => {
    const mock = makeMockDocument();
    const md = [
      '<img src=x onerror="alert(1)">',
      "[click](javascript:alert(1))",
      "[docs](https://example.com/docs)",
      "```js",
      "unclosed(1)",
    ].join("\n");

    renderMarkdown(mock.root as never, md, mock as never);
    const tags = collectTags(mock.root);
    assert.equal(tags.includes("IMG"), false);
    assert.equal(tags.includes("A"), false);
    const text = collectText(mock.root);
    assert.ok(text.includes('<img src=x onerror="alert(1)">'));
    assert.ok(text.includes("docs (https://example.com/docs)"));
    assert.ok(text.includes("unclosed(1)"));
    assert.ok(!text.includes("javascript:alert(1) (javascript:"));
  });
});

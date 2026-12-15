export interface DomNodeLike {
  textContent: string | null;
}

export interface DomElementLike extends DomNodeLike {
  className: string;
  appendChild(child: DomNodeLike): unknown;
}

export interface DomDocumentLike {
  createElement(tagName: string): DomElementLike;
  createTextNode(text: string): DomNodeLike;
}

/**
 * Safe, dependency-free markdown-to-DOM renderer.
 * Uses only textContent / createTextNode / createElement (never innerHTML).
 * Self-contained so `renderMarkdown.toString()` can also be embedded in the webview script.
 */
export function renderMarkdown(
  container: DomElementLike,
  text: string,
  doc?: DomDocumentLike,
): void {
  const d = doc || (globalThis as unknown as { document: DomDocumentLike }).document;

  function appendInline(parent: DomElementLike, line: string): void {
    const tokenRe = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\([^)\s\n]+\))/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = tokenRe.exec(line)) !== null) {
      if (m.index > last) {
        parent.appendChild(d.createTextNode(line.slice(last, m.index)));
      }
      const tok = m[0];
      if (tok.startsWith("`") && tok.endsWith("`")) {
        const code = d.createElement("code");
        code.textContent = tok.slice(1, -1);
        parent.appendChild(code);
      } else if (tok.startsWith("**") && tok.endsWith("**")) {
        const strong = d.createElement("strong");
        strong.textContent = tok.slice(2, -2);
        parent.appendChild(strong);
      } else if (tok.startsWith("[")) {
        const mid = tok.indexOf("](");
        const label = tok.slice(1, mid);
        const url = tok.slice(mid + 2, -1);
        if (/^https?:\/\//i.test(url)) {
          const span = d.createElement("span");
          span.className = "md-link";
          span.textContent = label + " (" + url + ")";
          parent.appendChild(span);
        } else {
          parent.appendChild(d.createTextNode(label));
        }
      }
      last = m.index + tok.length;
    }
    if (last < line.length) {
      parent.appendChild(d.createTextNode(line.slice(last)));
    }
  }

  const lines = String(text || "").split(/\r?\n/);
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    if (line.startsWith("```")) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith("```")) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length && lines[i].startsWith("```")) {
        i++;
      }
      const pre = d.createElement("pre");
      const code = d.createElement("code");
      code.textContent = codeLines.join("\n");
      pre.appendChild(code);
      container.appendChild(pre);
      continue;
    }

    const headingMatch = /^(#{1,3})\s+(.*)$/.exec(line);
    if (headingMatch) {
      const h = d.createElement("h" + String(headingMatch[1].length));
      appendInline(h, headingMatch[2]);
      container.appendChild(h);
      i++;
      continue;
    }

    if (/^[-*]\s+/.test(line)) {
      const ul = d.createElement("ul");
      while (i < lines.length && /^[-*]\s+/.test(lines[i])) {
        const li = d.createElement("li");
        appendInline(li, lines[i].replace(/^[-*]\s+/, ""));
        ul.appendChild(li);
        i++;
      }
      container.appendChild(ul);
      continue;
    }

    if (/^\d+\.\s+/.test(line)) {
      const ol = d.createElement("ol");
      while (i < lines.length && /^\d+\.\s+/.test(lines[i])) {
        const li = d.createElement("li");
        appendInline(li, lines[i].replace(/^\d+\.\s+/, ""));
        ol.appendChild(li);
        i++;
      }
      container.appendChild(ol);
      continue;
    }

    if (!line.trim()) {
      i++;
      continue;
    }

    const p = d.createElement("p");
    appendInline(p, line);
    container.appendChild(p);
    i++;
  }
}

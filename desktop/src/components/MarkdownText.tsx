import { useState, type ReactNode } from "react";

interface Block {
  kind: "code" | "heading" | "list" | "paragraph";
  lang?: string;
  level?: number;
  content: string;
  items?: string[];
}

function parseBlocks(text: string): Block[] {
  const lines = text.split(/\r?\n/);
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (line.trim().startsWith("```")) {
      const lang = line.trim().slice(3).trim();
      const buf: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        buf.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push({ kind: "code", lang, content: buf.join("\n") });
      continue;
    }

    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(line);
    if (headingMatch) {
      blocks.push({
        kind: "heading",
        level: headingMatch[1].length,
        content: headingMatch[2],
      });
      i++;
      continue;
    }

    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*]\s+/, ""));
        i++;
      }
      blocks.push({ kind: "list", content: "", items });
      continue;
    }

    if (!line.trim()) {
      i++;
      continue;
    }

    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !lines[i].trim().startsWith("```") &&
      !/^(#{1,4})\s+/.test(lines[i]) &&
      !/^\s*[-*]\s+/.test(lines[i])
    ) {
      para.push(lines[i]);
      i++;
    }
    blocks.push({ kind: "paragraph", content: para.join("\n") });
  }
  return blocks;
}

/**
 * Pure React inline markdown renderer (zero dangerouslySetInnerHTML -> immune to XSS).
 */
function renderInline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*)/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) {
      nodes.push(text.slice(last, match.index));
    }
    const token = match[0];
    if (token.startsWith("`") && token.endsWith("`")) {
      nodes.push(
        <code key={key++} className="md-inline-code">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("**") && token.endsWith("**")) {
      nodes.push(<strong key={key++}>{token.slice(2, -2)}</strong>);
    }
    last = match.index + token.length;
  }
  if (last < text.length) {
    nodes.push(text.slice(last));
  }
  return nodes;
}

function CodeBlock({ lang, code }: { lang?: string; code: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="md-code-block">
      <div className="md-code-header">
        <span>{lang || "text"}</span>
        <button
          type="button"
          className="md-copy-btn"
          onClick={() => {
            void navigator.clipboard?.writeText(code).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            });
          }}
        >
          {copied ? "✓" : "Copy"}
        </button>
      </div>
      <pre className="md-code-pre">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function MarkdownText({ text }: { text: string }) {
  // Fast plain-text path for huge messages to preserve virtual scrolling frame budget
  if (text.length > 24_000) {
    return <pre className="md-plain">{text}</pre>;
  }
  const blocks = parseBlocks(text);
  if (!blocks.length) {
    return <pre className="md-plain">{text}</pre>;
  }
  return (
    <div className="md-body">
      {blocks.map((block, idx) => {
        if (block.kind === "code") {
          return <CodeBlock key={idx} lang={block.lang} code={block.content} />;
        }
        if (block.kind === "heading") {
          return (
            <div key={idx} className={`md-heading md-h${block.level || 3}`}>
              {renderInline(block.content)}
            </div>
          );
        }
        if (block.kind === "list" && block.items) {
          return (
            <ul key={idx} className="md-list">
              {block.items.map((item, j) => (
                <li key={j}>{renderInline(item)}</li>
              ))}
            </ul>
          );
        }
        return (
          <p key={idx} className="md-para">
            {renderInline(block.content)}
          </p>
        );
      })}
    </div>
  );
}

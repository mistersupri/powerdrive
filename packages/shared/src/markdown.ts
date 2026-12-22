/**
 * A small, safe Markdown reader for notes and documents: headings, paragraphs, bold / italic / strike / inline code, links, images, quotes, bullet / numbered / task
 * lists (nested), fenced code, tables and rules. It produces a tree, never HTML, so a renderer builds elements itself and nothing in a document can inject markup or script.
 * Links are limited to http(s), mailto and relative addresses; images to http(s).
 */
export type MdInline =
  | { t: "text"; v: string } | { t: "strong"; c: MdInline[] } | { t: "em"; c: MdInline[] } | { t: "del"; c: MdInline[] }
  | { t: "code"; v: string } | { t: "link"; href: string; c: MdInline[] } | { t: "img"; src: string; alt: string } | { t: "br" };
export type MdBlock =
  | { t: "h"; level: 1 | 2 | 3 | 4 | 5 | 6; c: MdInline[] } | { t: "p"; c: MdInline[] } | { t: "quote"; c: MdBlock[] } | { t: "hr" }
  | { t: "code"; lang: string; v: string } | { t: "list"; ordered: boolean; start: number; items: { task: boolean | null; c: MdBlock[] }[] }
  | { t: "table"; head: MdInline[][]; rows: MdInline[][][]; align: ("left" | "center" | "right" | null)[] };

/** Where a link or image may point. Anything else (javascript:, data:, vbscript:…) is dropped and the text is kept. */
export const safeHref = (u: string, image = false): string | null => {
  const s = u.trim(); if (!s) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return /^https?:/i.test(s) || (!image && /^mailto:/i.test(s)) ? s : null;
  return image ? null : s.startsWith("//") ? null : s; // relative address or #anchor
};

const ESCAPABLE = "\\`*_{}[]()#+-.!|~>";
export function parseInline(src: string): MdInline[] {
  const out: MdInline[] = []; let text = ""; let i = 0;
  const flush = () => { if (text) { out.push({ t: "text", v: text }); text = ""; } };
  const closing = (from: number, mark: string) => { // the next unescaped `mark` after `from`
    for (let j = from; j < src.length; j++) { if (src[j] === "\\") { j++; continue; } if (src.startsWith(mark, j)) return j; }
    return -1;
  };
  while (i < src.length) {
    const ch = src[i]!;
    if (ch === "\\" && i + 1 < src.length && ESCAPABLE.includes(src[i + 1]!)) { text += src[i + 1]; i += 2; continue; }
    if (ch === "\n") { const hard = / {2,}$/.test(text); text = text.replace(/ +$/, ""); flush(); if (hard) out.push({ t: "br" }); else text = " "; i++; continue; }
    if (ch === "`") { // code span: as many backticks as opened
      const m = /^`+/.exec(src.slice(i))![0]; const end = src.indexOf(m, i + m.length);
      if (end > 0) { flush(); out.push({ t: "code", v: src.slice(i + m.length, end).replace(/^ (.*) $/s, "$1") }); i = end + m.length; continue; }
    }
    if (ch === "!" && src[i + 1] === "[") {
      const m = /^!\[([^\]]*)\]\(\s*((?:[^()\s]|\([^()\s]*\))+)(?:\s+"[^"]*")?\s*\)/.exec(src.slice(i));
      if (m) { const s = safeHref(m[2]!, true); flush(); if (s) out.push({ t: "img", src: s, alt: m[1]! }); else text += m[1]; i += m[0].length; continue; }
    }
    if (ch === "[") {
      const close = closing(i + 1, "]");
      const m = close > 0 ? /^\(\s*((?:[^()\s]|\([^()\s]*\))+)(?:\s+"[^"]*")?\s*\)/.exec(src.slice(close + 1)) : null;
      if (m) { flush(); const inner = parseInline(src.slice(i + 1, close)); const href = safeHref(m[1]!); if (href) out.push({ t: "link", href, c: inner }); else out.push(...inner); i = close + 1 + m[0].length; continue; }
    }
    if (ch === "<") { const m = /^<((?:https?:\/\/|mailto:)[^\s>]+)>/i.exec(src.slice(i)); if (m) { flush(); out.push({ t: "link", href: m[1]!, c: [{ t: "text", v: m[1]! }] }); i += m[0].length; continue; } }
    if (ch === "h" && /^https?:\/\//i.test(src.slice(i, i + 8)) && (i === 0 || /[\s(]/.test(src[i - 1]!))) {
      const m = /^https?:\/\/[^\s<>)]+[^\s<>).,;:!?'"]/.exec(src.slice(i)); if (m) { flush(); out.push({ t: "link", href: m[0], c: [{ t: "text", v: m[0] }] }); i += m[0].length; continue; }
    }
    let matched = false;
    for (const [mark, kind] of [["**", "strong"], ["__", "strong"], ["~~", "del"], ["*", "em"], ["_", "em"]] as const) {
      if (!src.startsWith(mark, i)) continue;
      // "_" inside a word (snake_case) is not emphasis; an opening mark must be followed by a non-space.
      if (mark.startsWith("_") && i > 0 && /[A-Za-z0-9]/.test(src[i - 1]!)) continue;
      if (/\s/.test(src[i + mark.length] ?? " ")) continue;
      const end = closing(i + mark.length, mark);
      if (end > i + mark.length && !/\s/.test(src[end - 1]!) && !(mark.startsWith("_") && /[A-Za-z0-9]/.test(src[end + mark.length] ?? ""))) {
        flush(); out.push({ t: kind, c: parseInline(src.slice(i + mark.length, end)) }); i = end + mark.length; matched = true; break;
      }
    }
    if (matched) continue;
    text += ch; i++;
  }
  flush(); return out;
}

const LIST_RE = /^( {0,3})([-*+]|(\d{1,9})[.)])\s+(.*)$/;
const isBlockStart = (l: string) => /^ {0,3}(#{1,6}\s|>|```|~~~|([-*_])( *\2){2,} *$)/.test(l) || /^ {0,3}([-*+]|\d{1,9}[.)])\s/.test(l);
const splitRow = (l: string) => l.trim().replace(/^\|/, "").replace(/\|$/, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));

export function parseMarkdown(src: string): MdBlock[] {
  const lines = src.replace(/\r\n?/g, "\n").split("\n"); const out: MdBlock[] = []; let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) { i++; continue; }
    let m: RegExpExecArray | null;
    if ((m = /^ {0,3}(```+|~~~+)\s*([\w+-]*)/.exec(line))) { // fenced code
      const fence = m[1]!; const body: string[] = []; i++;
      while (i < lines.length && !new RegExp(`^ {0,3}${fence[0] === "`" ? "`" : "~"}{${fence.length},}\\s*$`).test(lines[i]!)) body.push(lines[i++]!);
      i++; out.push({ t: "code", lang: m[2] ?? "", v: body.join("\n") }); continue;
    }
    if ((m = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line))) { out.push({ t: "h", level: m[1]!.length as 1, c: parseInline(m[2]!) }); i++; continue; }
    if (/^ {0,3}([-*_])( *\1){2,} *$/.test(line)) { out.push({ t: "hr" }); i++; continue; }
    if (/^ {0,3}>/.test(line)) { const q: string[] = []; while (i < lines.length && /^ {0,3}>/.test(lines[i]!)) q.push(lines[i++]!.replace(/^ {0,3}> ?/, "")); out.push({ t: "quote", c: parseMarkdown(q.join("\n")) }); continue; }
    if ((m = LIST_RE.exec(line))) { // list
      const ordered = !!m[3]; const start = ordered ? Number(m[3]) : 1; const items: { task: boolean | null; c: MdBlock[] }[] = [];
      while (i < lines.length) {
        const im = LIST_RE.exec(lines[i]!); if (!im || !!im[3] !== ordered) break;
        const width = im[1]!.length + im[2]!.length + 1; const body = [im[4]!]; i++;
        while (i < lines.length) {
          const l = lines[i]!;
          if (!l.trim()) { const next = lines.slice(i + 1).find((x) => x.trim()); if (next !== undefined && /^ {2,}\S/.test(next)) { body.push(""); i++; continue; } break; }
          if (/^ {2,}\S/.test(l)) { body.push(l.slice(Math.min(width, /^ */.exec(l)![0].length))); i++; continue; } // belongs to the item (a nested list, a second paragraph)
          if (!isBlockStart(l) && body[body.length - 1] !== "") { body.push(l); i++; continue; } // a wrapped line of the item's text
          break;
        }
        let task: boolean | null = null; const first = /^\[([ xX])\]\s+(.*)$/.exec(body[0]!); if (first) { task = first[1] !== " "; body[0] = first[2]!; }
        items.push({ task, c: parseMarkdown(body.join("\n")) });
        // blank lines between items do not end the list
        if (i < lines.length && !lines[i]!.trim()) { const next = lines.slice(i + 1).find((x) => x.trim()); if (next !== undefined && LIST_RE.test(next)) while (!lines[i]!.trim()) i++; }
      }
      out.push({ t: "list", ordered, start, items }); continue;
    }
    if (line.includes("|") && i + 1 < lines.length && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(lines[i + 1]!) && lines[i + 1]!.includes("-")) { // table
      const head = splitRow(line); const align = splitRow(lines[i + 1]!).map((c) => (/^:-+:$/.test(c) ? "center" : /^-+:$/.test(c) ? "right" : /^:-+$/.test(c) ? "left" : null)) as ("left" | "center" | "right" | null)[];
      const rows: MdInline[][][] = []; i += 2;
      while (i < lines.length && lines[i]!.trim() && lines[i]!.includes("|")) { const cells = splitRow(lines[i++]!); rows.push(head.map((_, k) => parseInline(cells[k] ?? ""))); }
      out.push({ t: "table", head: head.map((h) => parseInline(h)), rows, align }); continue;
    }
    const para: string[] = [line]; i++;
    while (i < lines.length && lines[i]!.trim() && !isBlockStart(lines[i]!)) para.push(lines[i++]!);
    out.push({ t: "p", c: parseInline(para.map((l, k) => (k < para.length - 1 ? l : l.replace(/\s+$/, ""))).join("\n").trim()) });
  }
  return out;
}

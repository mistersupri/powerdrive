import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseInline, parseMarkdown, safeHref, type MdBlock, type MdInline } from "@superdrive/shared";

/** A compact text form of the tree, so the expectations stay readable. */
const il = (c: MdInline[]): string => c.map((x) => x.t === "text" ? x.v : x.t === "strong" ? `<b>${il(x.c)}</b>` : x.t === "em" ? `<i>${il(x.c)}</i>` : x.t === "del" ? `<s>${il(x.c)}</s>` : x.t === "code" ? `<c>${x.v}</c>` : x.t === "link" ? `<a ${x.href}>${il(x.c)}</a>` : x.t === "img" ? `<img ${x.src} "${x.alt}">` : "<br>").join("");
const bl = (b: MdBlock[]): string => b.map((x) => x.t === "h" ? `h${x.level}[${il(x.c)}]` : x.t === "p" ? `p[${il(x.c)}]` : x.t === "quote" ? `quote{${bl(x.c)}}` : x.t === "hr" ? "hr" : x.t === "code" ? `code(${x.lang})[${x.v}]` : x.t === "list" ? `${x.ordered ? "ol" + x.start : "ul"}(${x.items.map((i) => (i.task === null ? "" : i.task ? "[x]" : "[ ]") + bl(i.c)).join("|")})` : `table[${x.head.map(il).join(",")};${x.rows.map((r) => r.map(il).join(",")).join(";")}]`).join(" ");

describe("markdown reader", () => {
  it("reads headings, paragraphs and inline formatting", () => {
    assert.equal(bl(parseMarkdown("# Judul\n\nIni **tebal**, *miring*, ~~coret~~ dan `kode`.\nBaris lanjutan.")), "h1[Judul] p[Ini <b>tebal</b>, <i>miring</i>, <s>coret</s> dan <c>kode</c>. Baris lanjutan.]");
    assert.equal(il(parseInline("snake_case_name dan _miring_")), "snake_case_name dan <i>miring</i>");
    assert.equal(il(parseInline("2 * 3 * 4 dan ** bukan tebal **")), "2 * 3 * 4 dan ** bukan tebal **");
    assert.equal(il(parseInline("a\\*b\\*c")), "a*b*c"); assert.equal(il(parseInline("baris satu  \nbaris dua")), "baris satu<br>baris dua");
  });
  it("reads lists, tasks, nesting, quotes, code, tables and rules", () => {
    assert.equal(bl(parseMarkdown("- satu\n- dua\n  - dalam\n- tiga")), "ul(p[satu]|p[dua] ul(p[dalam])|p[tiga])");
    assert.equal(bl(parseMarkdown("3. c\n4. d")), "ol3(p[c]|p[d])");
    assert.equal(bl(parseMarkdown("- [x] selesai\n- [ ] belum")), "ul([x]p[selesai]|[ ]p[belum])");
    assert.equal(bl(parseMarkdown("> kutipan\n> lanjut\n\nteks")), "quote{p[kutipan lanjut]} p[teks]");
    assert.equal(bl(parseMarkdown("```ts\nconst a = 1;\n\n# bukan judul\n```\nsesudah")), "code(ts)[const a = 1;\n\n# bukan judul] p[sesudah]");
    assert.equal(bl(parseMarkdown("| a | b |\n|---|:-:|\n| 1 | 2 |\n| 3 |")), "table[a,b;1,2;3,]");
    assert.equal(bl(parseMarkdown("atas\n\n---\n\nbawah")), "p[atas] hr p[bawah]");
  });
  it("only lets safe addresses through", () => {
    assert.equal(il(parseInline("[klik](javascript:alert(1)) dan [ok](https://contoh.id/a?b=1) dan [rel](../x.md)")), "klik dan <a https://contoh.id/a?b=1>ok</a> dan <a ../x.md>rel</a>");
    assert.equal(il(parseInline("![gambar](data:image/svg+xml;base64,AAA) ![ok](https://x.id/a.png)")), "gambar <img https://x.id/a.png \"ok\">");
    assert.equal(safeHref("JaVaScRiPt:alert(1)"), null); assert.equal(safeHref("vbscript:x"), null); assert.equal(safeHref("//evil.example/x"), null); assert.equal(safeHref("mailto:a@b.id"), "mailto:a@b.id");
    assert.equal(il(parseInline("lihat https://contoh.id/x, lalu <https://a.id>")), "lihat <a https://contoh.id/x>https://contoh.id/x</a>, lalu <a https://a.id>https://a.id</a>");
    // raw HTML is just text: the renderer escapes it like any other text
    assert.equal(il(parseInline("<script>alert(1)</script> <img src=x onerror=alert(1)>")), "<script>alert(1)</script> <img src=x onerror=alert(1)>");
  });
  it("never loops or throws on awkward input", () => {
    for (const s of ["", "\n\n", "[", "](", "![", "**", "*a", "`", "```", "> > > >", "- ", "1.", "|", "| a |\n|---", "\\", "[a](", "<", "***\n***", "- a\n\n\n- b\n\n  c\n- d", "#".repeat(7) + " x", "a".repeat(5000) + "*".repeat(100)])
      assert.doesNotThrow(() => parseMarkdown(s), JSON.stringify(s.slice(0, 20)));
  });
});

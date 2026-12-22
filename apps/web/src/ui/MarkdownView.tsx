import { parseMarkdown, type MdBlock, type MdInline } from "@superdrive/shared";
import { Fragment, useMemo, type ReactNode } from "react";
import { cn } from "@/lib/cn";

/** Markdown drawn as ordinary elements from the parsed tree (never as HTML), so a document cannot inject markup or script. */
function Inline({ c }: { c: MdInline[] }): ReactNode {
  return <>{c.map((x, i) => {
    switch (x.t) {
      case "text": return <Fragment key={i}>{x.v}</Fragment>;
      case "strong": return <strong key={i} className="font-semibold"><Inline c={x.c} /></strong>;
      case "em": return <em key={i}><Inline c={x.c} /></em>;
      case "del": return <del key={i} className="text-muted"><Inline c={x.c} /></del>;
      case "code": return <code key={i} className="rounded bg-surface-2 px-1 py-0.5 font-mono text-[0.9em]">{x.v}</code>;
      case "link": return <a key={i} href={x.href} target="_blank" rel="noopener noreferrer nofollow" className="text-primary-ink underline underline-offset-2 hover:text-primary"><Inline c={x.c} /></a>;
      case "img": return <img key={i} src={x.src} alt={x.alt} loading="lazy" referrerPolicy="no-referrer" className="my-1 inline-block max-w-full rounded-lg" />;
      case "br": return <br key={i} />;
    }
  })}</>;
}
const HEAD = ["", "mt-6 mb-3 text-[26px] font-bold", "mt-6 mb-2.5 border-b border-line pb-1 text-[21px] font-semibold", "mt-5 mb-2 text-[18px] font-semibold", "mt-4 mb-2 text-[16px] font-semibold", "mt-4 mb-1.5 text-[15px] font-semibold", "mt-4 mb-1.5 text-[14px] font-semibold text-muted"];

function Block({ b }: { b: MdBlock }): ReactNode {
  switch (b.t) {
    case "h": { const H = `h${b.level}` as "h1"; return <H className={cn("leading-snug", HEAD[b.level])}><Inline c={b.c} /></H>; }
    case "p": return <p className="my-3 leading-7"><Inline c={b.c} /></p>;
    case "quote": return <blockquote className="my-3 border-l-4 border-line-strong pl-4 text-muted">{b.c.map((x, i) => <Block key={i} b={x} />)}</blockquote>;
    case "hr": return <hr className="my-6 border-line" />;
    case "code": return <pre className="my-3 overflow-auto rounded-lg bg-surface-2 p-3 font-mono text-[12.5px] leading-6"><code>{b.v}</code></pre>;
    case "list": {
      const L = b.ordered ? "ol" : "ul";
      return <L start={b.ordered ? b.start : undefined} className={cn("my-2 space-y-1 pl-6 [li_&]:my-1", b.ordered ? "list-decimal" : "list-disc")}>
        {b.items.map((it, i) => <li key={i} className={cn("leading-7", it.task !== null && "-ml-6 list-none pl-0")}>
          {it.task !== null && <input type="checkbox" checked={it.task} disabled readOnly aria-label={it.task ? "Selesai" : "Belum selesai"} className="mr-2 align-middle" />}
          {/* the item's own text sits inline next to the box or bullet; anything after it (a nested list, a second paragraph) follows below */}
          <span className={cn(it.task && "text-muted line-through")}>{it.c[0]?.t === "p" ? <Inline c={it.c[0].c} /> : it.c[0] && <Block b={it.c[0]} />}</span>
          {it.c.slice(1).map((x, k) => <Block key={k} b={x} />)}
        </li>)}
      </L>;
    }
    case "table": return <div className="my-3 overflow-auto"><table className="min-w-full border-collapse text-[14px]">
      <thead><tr>{b.head.map((h, i) => <th key={i} style={{ textAlign: b.align[i] ?? undefined }} className="border border-line bg-surface-2 px-3 py-1.5 font-semibold"><Inline c={h} /></th>)}</tr></thead>
      <tbody>{b.rows.map((r, i) => <tr key={i}>{r.map((c, k) => <td key={k} style={{ textAlign: b.align[k] ?? undefined }} className="border border-line px-3 py-1.5"><Inline c={c} /></td>)}</tr>)}</tbody></table></div>;
  }
}

export function MarkdownView({ src, className }: { src: string; className?: string }) {
  const tree = useMemo(() => parseMarkdown(src), [src]);
  return <div className={cn("text-[15px] break-words [&>*:first-child]:mt-0", className)}>{tree.length ? tree.map((b, i) => <Block key={i} b={b} />) : <p className="text-muted">Belum ada isi.</p>}</div>;
}

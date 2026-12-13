import type { ReactNode } from "react";

/**
 * The tab header (user pick 2026-12-13, mock-up B "Terminal"): a `~/tab` path line, a short title
 * and a one-line mono tagline. It replaced an eyebrow, a two-tone title and a paragraph-long
 * subtitle that read as boilerplate; keep the tagline to a few dot-separated words.
 */
export function TermHead({
  path,
  meta,
  title,
  tags,
  children,
}: {
  /** The path shown after `~/`, e.g. "new-pairs". */
  path: string;
  /** Optional small note after the path, such as when the list was scored. */
  meta?: ReactNode;
  title: ReactNode;
  /** The tagline, shown joined by " · ". */
  tags: readonly string[];
  /** Controls shown on the right. */
  children?: ReactNode;
}) {
  return (
    <header className="term-head">
      <div className="term-head-text">
        <span className="term-path">
          ~/{path}
          <span className="term-caret" aria-hidden="true">
            _
          </span>
          {meta && <span className="term-meta">{meta}</span>}
        </span>
        <h1>{title}</h1>
        <p className="term-tags">{tags.join(" · ")}</p>
      </div>
      {children && <div className="term-head-actions">{children}</div>}
    </header>
  );
}

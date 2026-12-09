import type { ReactNode } from "react";

/** The sign-in steps (sign in, subscribe, use it), with the one this screen is on lit. */
export function ArcadeSteps({ at }: { at: 1 | 2 }) {
  const steps = ["SIGN IN", "SUBSCRIBE", "PLAY"];
  return (
    <ol className="arc-steps" aria-label="Steps">
      {steps.map((s, i) => (
        <li
          key={s}
          className={i + 1 === at ? "on" : i + 1 < at ? "done" : undefined}
          aria-current={i + 1 === at ? "step" : undefined}
        >
          <span aria-hidden>{i + 1 < at ? "✓" : i + 1}</span>
          {s}
        </li>
      ))}
    </ol>
  );
}

/** A hard-shadowed card with a gold title bar, the landing's one frame (arcade.css). */
export function ArcadeCard({
  title,
  aside,
  className,
  busy,
  children,
}: {
  title: string;
  aside?: string;
  className?: string;
  busy?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      className={`arc-card${className ? ` ${className}` : ""}`}
      aria-label={title}
      aria-busy={busy || undefined}
    >
      <header className="arc-card-bar">
        <span>{title}</span>
        {aside && <span>{aside}</span>}
      </header>
      {children}
    </section>
  );
}

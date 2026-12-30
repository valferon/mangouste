import type { ReactNode } from "react";
import { ChevronRightIcon } from "../lib/icons";

interface SectionProps {
  title: string;
  /** Said after the title: where its prompts go, or what is next. */
  hint?: string;
  hintTitle?: string;
  folded: boolean;
  /** Null while the section has to stay open. */
  onFold: ((folded: boolean) => void) | null;
  /** Buttons at the end of the heading. */
  tools?: ReactNode;
  children: ReactNode;
}

/** One of the sidebar's lists, under a heading that folds it. */
export function PromptSection({ title, hint, hintTitle, folded, onFold, tools, children }: SectionProps) {
  return (
    <section className="prompt-section" data-folded={folded}>
      <div className="prompt-section-head">
        <button
          type="button"
          className="prompt-section-toggle"
          aria-expanded={!folded}
          disabled={onFold === null}
          onClick={() => onFold?.(!folded)}
          title={hintTitle}
        >
          <ChevronRightIcon className="prompt-chevron" />
          <span className="prompt-section-title">{title}</span>
          {hint && <span className="prompt-section-hint">{hint}</span>}
        </button>
        {tools && <span className="prompt-section-tools">{tools}</span>}
      </div>
      {!folded && children}
    </section>
  );
}

/** A heading inside one: what repeats, what runs once, or a repo. Its chevron shows when it has something to say. */
export function PromptSubsection({
  title,
  hint,
  hintTitle,
  folded,
  onFold,
  tools,
  children,
}: SectionProps) {
  return (
    <div className="prompt-sub" data-folded={folded}>
      <div className="prompt-sub-head">
        <button
          type="button"
          className="prompt-sub-toggle"
          aria-expanded={!folded}
          disabled={onFold === null}
          onClick={() => onFold?.(!folded)}
          title={hintTitle}
        >
          <span className="prompt-sub-title">{title}</span>
          {hint && <span className="prompt-sub-hint">{hint}</span>}
          <ChevronRightIcon className="prompt-chevron" />
        </button>
        {tools && <span className="prompt-sub-tools">{tools}</span>}
      </div>
      {!folded && children}
    </div>
  );
}

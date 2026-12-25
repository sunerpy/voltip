import { type RichBlock, type RichInline, parseInline, parseRichText } from "@voltip/shared";
import { type KeyboardEvent, type ReactNode, useMemo } from "react";
import { cx } from "../cx";

export interface RichTextProps {
  /** The text as the AI service wrote it. */
  text: string;
  /** A link was pressed: a web address (http or https), for the system's browser. */
  onLink: (url: string) => void;
  className?: string;
}

/** An answer with the few kinds of formatting an answer may have (docs/dictation.md §39.3), in the
 *  size and colour of the text around it. The text is read into elements, never into HTML, and what
 *  is not one of those kinds shows as it was written. */
export function RichText({ text, onLink, className }: RichTextProps) {
  const blocks = useMemo(() => parseRichText(text), [text]);
  return (
    <div className={cx("flex min-w-0 flex-col gap-2 break-words", className)}>
      <Blocks blocks={blocks} onLink={onLink} />
    </div>
  );
}

type LinkProps = Pick<RichTextProps, "onLink">;

function Blocks({ blocks, onLink }: LinkProps & { blocks: readonly RichBlock[] }) {
  return blocks.map((block, i) => {
    // The same text always gives the same blocks, so a block's place is what it is.
    const key = `${i}`;
    switch (block.kind) {
      case "paragraph":
        return (
          <p key={key} className="whitespace-pre-wrap">
            <Line text={block.text} onLink={onLink} />
          </p>
        );
      case "heading":
        return (
          <p key={key} role="heading" aria-level={block.level} className="font-semibold">
            <Line text={block.text} onLink={onLink} />
          </p>
        );
      case "code":
        return (
          <pre
            key={key}
            className="mono max-w-full overflow-x-auto rounded-10 border border-line bg-inset px-3 py-2 text-[0.88em] leading-normal whitespace-pre">
            <code>{block.text}</code>
          </pre>
        );
      case "list": {
        const items = block.items.map((item, k) => (
          <li key={`${k}`} className="whitespace-pre-wrap">
            <Line text={item.text} onLink={onLink} />
            {item.children.length > 0 && (
              <div className="mt-1.5 flex flex-col gap-1.5 whitespace-normal">
                <Blocks blocks={item.children} onLink={onLink} />
              </div>
            )}
          </li>
        ));
        return block.start === undefined ? (
          // The room the dot needs grows with the text; an answer's scroll area would cut it.
          <ul key={key} className="list-disc space-y-1.5 pl-[1.35em]">
            {items}
          </ul>
        ) : (
          <ol key={key} start={block.start} className="list-decimal space-y-1.5 pl-[1.7em]">
            {items}
          </ol>
        );
      }
    }
  });
}

function Line({ text, onLink }: LinkProps & { text: string }) {
  return <Inline parts={parseInline(text)} onLink={onLink} />;
}

function Inline({ parts, onLink }: LinkProps & { parts: readonly RichInline[] }): ReactNode {
  return parts.map((part, i) => {
    const key = `${i}`;
    switch (part.kind) {
      case "text":
        return part.text;
      case "code":
        return (
          <code
            key={key}
            className="mono rounded-6 bg-fn-ask-soft box-decoration-clone px-[5px] py-px text-[0.9em] text-fn-ask-text">
            {part.text}
          </code>
        );
      case "bold":
        return (
          <strong key={key} className="font-semibold">
            <Inline parts={part.children} onLink={onLink} />
          </strong>
        );
      case "link":
        return (
          <WebLink key={key} url={part.url} onLink={onLink}>
            <Inline parts={part.children} onLink={onLink} />
          </WebLink>
        );
    }
  });
}

/** Without an address the page could follow: only `onLink` opens it, whichever way it is pressed.
 *  The tooltip says where it goes, which its words may not. */
function WebLink({ url, onLink, children }: LinkProps & { url: string; children: ReactNode }) {
  const open = () => {
    onLink(url);
  };
  return (
    <span
      role="link"
      tabIndex={0}
      title={url}
      onClick={open}
      onKeyDown={(event: KeyboardEvent) => {
        if (event.key === "Enter") open();
      }}
      className="cursor-pointer text-accent-text underline decoration-1 underline-offset-2">
      {children}
    </span>
  );
}

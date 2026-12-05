import { createContext, useContext, type ReactNode } from "react";
import { paragraphReferenceLabel, paragraphReferenceTitle, type ParagraphTarget } from "@shared/paragraph-references";

export interface ParagraphLinks {
  resolve: (id: string) => ParagraphTarget | null;
  reveal: (target: ParagraphTarget) => void;
  lang: "ko" | "en";
}

const ParagraphLinksContext = createContext<ParagraphLinks | null>(null);

export function ParagraphLinksProvider({ value, children }: { value: ParagraphLinks; children: ReactNode }) {
  return <ParagraphLinksContext.Provider value={value}>{children}</ParagraphLinksContext.Provider>;
}

export function useParagraphLinks() {
  return useContext(ParagraphLinksContext);
}

/**
 * A paragraph id the Assistant wrote in its answer, shown as the paragraph's
 * opening words; a click shows that paragraph in the editor. An id no open
 * document has reads as a neutral word, never as the code.
 */
export function ParagraphReferenceLink({ id }: { id: string }) {
  const links = useParagraphLinks();
  const target = links?.resolve(id) ?? null;
  if (!target) {
    return <span className="text-muted-foreground" title={links?.lang === "en" ? "This paragraph is not in an open document." : "열린 문서에서 찾을 수 없는 단락입니다."}>
      {links?.lang === "en" ? "that paragraph" : "해당 단락"}
    </span>;
  }
  return (
    <a
      href="#"
      title={paragraphReferenceTitle(target)}
      onClick={(event) => { event.preventDefault(); links?.reveal(target); }}
      className="cursor-pointer text-primary no-underline decoration-primary/40 underline-offset-2 hover:underline"
    >
      {paragraphReferenceLabel(target)}
    </a>
  );
}

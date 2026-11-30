import { useEffect, type RefObject } from "react";

/**
 * Copies each admin table's column headings onto its body cells as `data-label`, so on phones
 * (layout.css) every row can be shown as a card of "Heading: value" lines instead of a table
 * that scrolls sideways. Watches the container, so tables that render or change later get
 * labelled too.
 */
export function useTableLabels(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    let frame = 0;
    const label = () => {
      frame = 0;
      root.querySelectorAll<HTMLTableElement>("table.admin-table").forEach((table) => {
        const heads = Array.from(table.querySelectorAll("thead th"), (th) => th.textContent?.trim() ?? "");
        table.querySelectorAll<HTMLTableRowElement>("tbody tr").forEach((row) => {
          let column = 0;
          for (const cell of Array.from(row.cells)) {
            const text = heads[column] ?? "";
            if (cell.dataset.label !== text) cell.dataset.label = text;
            column += cell.colSpan || 1;
          }
        });
      });
    };
    const observer = new MutationObserver(() => {
      if (!frame) frame = requestAnimationFrame(label);
    });
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    label();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [ref]);
}

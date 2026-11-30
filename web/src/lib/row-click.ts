import type { MouseEvent } from "react";

// Clicks on these keep their own meaning; the row or card ignores them.
const OWN_CLICK =
  "a, button, input, select, textarea, label, [role=switch], [role=checkbox], [role=combobox], [role=menuitem]";

/** rowClick makes a click anywhere on a row or card do what its Manage
 * action does. Links, buttons and fields inside it keep their own clicks,
 * clicks from a portal (a dialog or popover the row opened) bubble through
 * React and are ignored, and so is a click that ends a text selection. The
 * Manage link or button stays the keyboard path. */
export function rowClick(go: () => void) {
  return (e: MouseEvent<HTMLElement>) => {
    const target = e.target as HTMLElement;
    if (!e.currentTarget.contains(target) || target.closest(OWN_CLICK)) return;
    if (window.getSelection()?.toString()) return;
    go();
  };
}

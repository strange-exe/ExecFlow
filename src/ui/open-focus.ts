// Whether a file that has finished opening takes the focus (workbench.ts openFile). Opening can wait
// for storage and, the first time, for the editor to download; meanwhile the student may have moved on.

/** Where focus is when the open finishes: in a menu, a modal dialog, a text field, elsewhere, or nowhere. */
export type FocusPlace = "menu" | "dialog" | "typing" | "other" | "none";

/**
 * `same`: focus is still on what had it when the open began (Enter on a search result keeps it in the
 * search field, and the code should take it). An open menu never loses it, `same` or not: menus close
 * before their item runs, so focus in one means the student opened it while the file was still on its
 * way (a starter's file starts opening only after storage answers), and taking focus would shut it.
 */
export function openTakesFocus(same: boolean, now: FocusPlace): boolean {
  if (now === "menu") return false;
  return same || now === "none" || now === "other";
}

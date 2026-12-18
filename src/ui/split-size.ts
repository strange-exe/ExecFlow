// The split editor's sizes (Developer profile): the room two panes need, and the divider's bounds.
// Part of the split chunk (split-view.ts re-exports splitBlocked), so a first visit never loads it.

/**
 * A pane narrower than this shows too little code beside its gutters to be worth having (about 26
 * columns of 13 px code). 260 lets the code board split at 1440 px with the chart board beside it
 * (579 px there), and refuses at 1100 px with the chart beside (about 400 px).
 */
export const PANE_MIN = 260;
export const DIVIDER = 8;
export const SPLIT_MIN_WIDTH = 2 * PANE_MIN + DIVIDER;

/** Why the editor can't split now (null: it can). `width` is the code area's, in CSS px. */
export function splitBlocked(narrow: boolean, width: number): string | null {
  if (narrow) return "The split editor needs a window at least 900 px wide.";
  if (width < SPLIT_MIN_WIDTH) {
    return `The split editor needs ${SPLIT_MIN_WIDTH} px for the code (it has ${Math.floor(width)}). Hide the flowchart, put the output below the code, or widen the window.`;
  }
  return null;
}

/** The left pane's share, in percent, that keeps both panes at least PANE_MIN wide. */
export function paneBounds(width: number): { min: number; max: number } {
  const room = width - DIVIDER;
  const min = room > 0 ? Math.min(50, Math.max(1, Math.ceil((PANE_MIN / room) * 100))) : 50;
  return { min, max: 100 - min };
}

/** The panes' grid columns for a left share of `percent`. */
export const splitColumns = (percent: number) => `minmax(0, ${percent}fr) ${DIVIDER}px minmax(0, ${100 - percent}fr)`;

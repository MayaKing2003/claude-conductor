// Terminal styling for CLI text output. Only when stdout is a terminal and NO_COLOR is
// unset, so pipes, files, and tests always get plain text.
import type { BadgeColor } from "../core";

const enabled = () =>
  process.stdout.isTTY === true && !process.env.NO_COLOR && process.env.TERM !== "dumb";

const sgr = (open: number, close: number) => (s: string) =>
  enabled() && s ? `\x1b[${open}m${s}\x1b[${close}m` : s;

export const bold = sgr(1, 22);
export const dim = sgr(2, 22);
export const red = sgr(31, 39);
export const green = sgr(32, 39);
export const yellow = sgr(33, 39);
export const blue = sgr(34, 39);
export const magenta = sgr(35, 39);
export const cyan = sgr(36, 39);
export const gray = sgr(90, 39);

export const colorFor: Record<BadgeColor | "blue" | "magenta", (s: string) => string> = {
  red,
  green,
  yellow,
  cyan,
  gray,
  blue,
  magenta,
};

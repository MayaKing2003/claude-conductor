// Mouse clicks for the sidebar. Ink drops mouse input, so the terminal's input goes
// through this filter first: left-button presses (SGR mouse reports) become click events,
// and everything else reaches Ink unchanged.
import { PassThrough } from "node:stream";
import { StringDecoder } from "node:string_decoder";

// biome-ignore lint/suspicious/noControlCharactersInRegex: terminal escape sequences
const SGR = /\x1b\[<(\d+);(\d+);(\d+)([Mm])/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: terminal escape sequences
const PARTIAL = /\x1b(\[(<[\d;]*)?)?$/;

type Click = (col: number, row: number) => void;

export interface MouseInput {
  /** Pass to Ink's render as `stdin`. */
  stdin: NodeJS.ReadStream;
  onClick: (handler: Click) => () => void;
  /** Ask the terminal (tmux) to report clicks, and stop. */
  enable: () => void;
  disable: () => void;
}

/** Split `text` into clicks and the rest; a sequence cut off at the end is held back. */
export function takeClicks(text: string): {
  clicks: [number, number][];
  rest: string;
  held: string;
} {
  const clicks: [number, number][] = [];
  let rest = text.replace(SGR, (_m, button: string, col: string, row: string, kind: string) => {
    const b = Number(button);
    // a press of the left button: no motion (32) or wheel (64) bits; modifiers ignored
    if (kind === "M" && (b & 3) === 0 && b < 32) clicks.push([Number(col), Number(row)]);
    return "";
  });
  const partial = PARTIAL.exec(rest);
  // a lone ESC is the escape key, not the start of a click
  const held = partial && partial[0] !== "\x1b" ? partial[0] : "";
  if (held) rest = rest.slice(0, -held.length);
  return { clicks, rest, held };
}

export function mouseInput(
  source: NodeJS.ReadStream = process.stdin,
  out: NodeJS.WriteStream = process.stdout,
): MouseInput {
  const handlers = new Set<Click>();
  const stream = new PassThrough() as unknown as NodeJS.ReadStream & PassThrough;
  Object.assign(stream, {
    isTTY: source.isTTY,
    setRawMode: (on: boolean) => {
      source.setRawMode?.(on);
      return stream;
    },
    ref: () => {
      source.ref();
      return stream;
    },
    unref: () => {
      source.unref();
      return stream;
    },
  });
  let carry = "";
  // keeps a character split across reads (an emoji, say) whole instead of two U+FFFDs
  const decoder = new StringDecoder("utf8");
  source.on("data", (chunk: Buffer | string) => {
    const text = typeof chunk === "string" ? chunk : decoder.write(chunk);
    const { clicks, rest, held } = takeClicks(carry + text);
    carry = held;
    for (const [col, row] of clicks) for (const h of handlers) h(col, row);
    if (rest) stream.write(rest);
  });
  return {
    stdin: stream,
    onClick: (h) => {
      handlers.add(h);
      return () => handlers.delete(h);
    },
    enable: () => out.write("\x1b[?1000h\x1b[?1006h"),
    disable: () => out.write("\x1b[?1000l\x1b[?1006l"),
  };
}

// Opening a file in the person's editor.
import { spawnSync } from "node:child_process";
import { shQuote } from "../core";

/**
 * Run `editor` on `file` and wait. The editor goes through the shell so settings like
 * `code -w` keep working; the file is quoted so spaces or `;` in its path stay part of it.
 */
export function runEditor(editor: string, file: string): number | null {
  return spawnSync(`${editor} ${shQuote(file)}`, { stdio: "inherit", shell: true }).status;
}

/** Open `file` in $VISUAL / $EDITOR when a person is at the terminal. Returns whether it did. */
export function openEditor(file: string, json: boolean): boolean {
  const editor = process.env.VISUAL || process.env.EDITOR;
  if (json || !editor || !process.stdin.isTTY || !process.stdout.isTTY) return false;
  runEditor(editor, file);
  return true;
}

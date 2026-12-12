// A work's data as both sides see it (DESIGN.md, "A work is a folder"): its
// info and kind. The person's paint is not kept here: strokes are part of the
// messages they were painted into. Pure, shared by server and page.
import type { Vec2 } from "./journal.js";

export type WorkInfo = {
  /** The kind of picture: which paint layers and starter sketch it has (kinds.ts). */
  kind: string;
  title: string;
  /** What the person set out to make, in their words: the first instruction. */
  intention: string;
  width: number;
  height: number;
  /**
   * What the drawing is made as, chosen when it is made and kept: "dapple", a
   * dapple TEA sketch (sketch-tea.ts: it can move, take input and draw the
   * view), or "svg", a static SVG file (drawing.svg). Missing: "dapple", as
   * every drawing was before SVG.
   */
  medium?: Medium;
  /** In a studio: the folders (from the studio's root) this work was in before a move, oldest first; its history follows them. */
  formerly?: string[];
};

export type Medium = "dapple" | "svg";
export const MEDIUMS: readonly Medium[] = ["dapple", "svg"];

export function mediumOf(info: Pick<WorkInfo, "medium">): Medium {
  return info.medium ?? "dapple";
}

/** The file the agent draws in: a medium's one drawing file. */
export function drawingFile(medium: Medium): string {
  return medium === "svg" ? "drawing.svg" : "sketch-tea.ts";
}

/** A medium as people read it. */
export const MEDIUM_TITLES: Record<Medium, string> = { dapple: "dapple sketch", svg: "SVG" };

/** A brush stroke being drawn on the page (it becomes a paint mark in the message). `size` is the brush diameter in work units. */
export type Stroke = { id: string; erase?: boolean; size: number; points: Vec2[] };

// A state link: words in an agent's reply that take the person's figure to a
// state when clicked. It is a Markdown link whose target names the state,
//
//   [when the winds are on](state:winds=true&tick=240)
//
// a query string after `state:`. The keys:
//   preset=<name>     start from that preset (a moment in dapple.json)
//   message=<id>      start from the state the person sent that message on
//   <param>=<value>   a starting value for one of the figure's params
//   inputs=<file>     replay a sibling inputs file of the work (what a moment's `inputs` names)
//   <param>=<value>   (with inputs, the value the run starts with; the file can set it again at a tick)
//   tick=<n>          a figure with time: run to that tick and wait there, paused
//   at=<n>            a figure without time: the first n inputs of the recording
//   play=true         a figure with time: play on from there instead of waiting
//   seed=<n>          the run's seed
//   clock=<date|instant>, zone=<IANA zone>   the wall clock, as a moment's `clock` has it
//   motion=reduced|full                       the reduced-motion setting
//   view=x,y,scale    move the editor's view: the work point at the top left, and the zoom
//   param.<name>=…    a param whose name is one of the keys above
// Together these are every field of a dapple moment recipe, so a link can name any state a preset can.
// Values are percent-encoded where they need it (a space is `+` or `%20`, `)`
// is `%29`). The text of the message keeps the link as written, so it goes
// through the journal and the CLI's markup unchanged; `plainText` shows its
// words. A link never navigates: the page shows it as a button.
//
// Pure: the CLI checks a link against the figure as the agent writes it, the
// page resolves it against the figure as it is when clicked, and `codapple
// render --state` renders the same state.
import type { FigureAt, ParamValues } from "./journal.js";
import { replayRecipe, viewFromParam } from "./journal.js";

/** A state link in Markdown: its words, and the query after `state:`. */
export const STATE_LINK = /\[([^\]\n]*)\]\(state:([^)\s]*)\)/g;

const RESERVED = ["preset", "message", "inputs", "tick", "at", "play", "seed", "clock", "zone", "motion", "view"];

/** Markdown code in a text: fenced blocks and code spans. A link written there is shown as code, not offered. */
const CODE = /(^|\n)(```|~~~)[\s\S]*?(\n\2|$)|(`+)[\s\S]*?\4/g;

/** The state links of a text, in order, with where each is; none inside Markdown code. */
export function stateLinks(text: string): { words: string; spec: string; link: string; index: number }[] {
  const code = [...text.matchAll(CODE)].map((m) => [m.index, m.index + m[0].length] as const);
  return [...text.matchAll(STATE_LINK)].filter((m) => !code.some(([from, to]) => m.index >= from && m.index < to)).map((m) => ({ words: m[1]!, spec: m[2]!, link: m[0], index: m.index }));
}

/** A text with each state link as its words alone (for titles and lists). */
export function withoutStateLinks(text: string): string {
  return text.replace(STATE_LINK, "$1");
}

/** A resolved state as a dapple moment recipe, without its inputs (their content is supplied beside it). */
export function stateRecipe(state: ResolvedState): { seed: number; params: ParamValues; at?: number; clock?: Clock; reducedMotion?: boolean } {
  return { seed: state.seed, params: state.params, ...(state.at === undefined ? {} : { at: state.at }), ...(state.clock === undefined ? {} : { clock: state.clock }), ...(state.reducedMotion === undefined ? {} : { reducedMotion: state.reducedMotion }) };
}

/** What a param declaration says, as far as a link's value is checked against it. */
type Decl = { type: string; min?: number; max?: number; options?: readonly string[]; maxLength?: number; label?: string };

/** What a link is checked against: the figure's declaration and presets, and the states messages recorded. */
export type StateContext = {
  accepts?: { time?: string; clock?: unknown; motion?: unknown; params?: Readonly<Record<string, Decl>> } | undefined;
  moments?: Readonly<Record<string, { inputs?: string; at?: number; seed?: number; params?: ParamValues; clock?: Clock; reducedMotion?: boolean }>> | undefined;
  /** The figure state a message recorded, by the message's id. */
  message: (id: string) => FigureAt | undefined;
};

/** A moment's clock: a date (UTC midnight), or an instant in a zone. */
export type Clock = { date: string } | { instant: string; zone?: string };

/** A link's state, resolved: the recipe that reaches it (a dapple moment's fields) and where its inputs come from. */
export type ResolvedState = {
  /** Start the figure afresh with `params` and `seed`, playing: a figure with time and no tick asked for. */
  fresh: boolean;
  seed: number;
  params: ParamValues;
  /** The position the run stops at (a moment's `at`); absent for the whole recording, or a fresh start. */
  at?: number;
  /** The recorded inputs: a preset's own file, a message's (a path in the work), or a sibling file of the work by name. */
  inputs?: { preset: string } | { path: string } | { file: string };
  clock?: Clock;
  reducedMotion?: boolean;
  /** A figure with time: play on from the state instead of waiting there. */
  play?: boolean;
  /** The preset the state is exactly (nothing else was asked for). */
  preset?: string;
  /** The editor's view to move to, as a figure's \`view\` param holds it: "x y scale". */
  view?: string;
};

const list = (names: readonly string[]): string => (names.length === 0 ? "none" : names.join(", "));

/** One param's value from its text, or the problem with it. */
function paramValue(name: string, text: string, p: Decl): number | boolean | string | { problem: string } {
  switch (p.type) {
    case "boolean":
      return text === "true" ? true : text === "false" ? false : { problem: `${name} is true or false, not "${text}"` };
    case "number": {
      const n = Number(text);
      if (text.trim() === "" || !Number.isFinite(n)) return { problem: `${name} takes a number, not "${text}"` };
      if (n < (p.min ?? -Infinity) || n > (p.max ?? Infinity)) return { problem: `${name} is ${p.min} to ${p.max}, not ${text}` };
      return n;
    }
    case "select":
      return (p.options ?? []).includes(text) ? text : { problem: `${name} is one of ${list(p.options ?? [])}, not "${text}"` };
    case "text":
      return p.maxLength !== undefined && text.length > p.maxLength ? { problem: `${name} takes at most ${p.maxLength} characters` } : text;
    default:
      return { problem: `${name} is a ${p.type}: it has no value to set` };
  }
}

const isCount = (text: string): boolean => /^\d{1,9}$/.test(text);

/**
 * Resolve a link's query against a figure. Every problem is named with what would be right (the params that
 * exist, the presets, a value's range), so whoever wrote the link can fix it; an empty list means it resolved.
 */
export function resolveState(spec: string, ctx: StateContext): { state: ResolvedState; problems: [] } | { state: null; problems: string[] } {
  const problems: string[] = [];
  const decl = ctx.accepts?.params ?? {};
  const timed = (ctx.accepts?.time ?? "none") !== "none";
  // The editor's own param is set through `view`, never by name.
  const settable = Object.entries(decl).filter(([name, p]) => p.type !== "button" && !(name === "view" && p.type === "text")).map(([name]) => name);
  const keys = new Map<string, string>();
  const params: ParamValues = {};
  let query: URLSearchParams;
  try {
    query = new URLSearchParams(spec);
    decodeURIComponent(spec.replace(/\+/g, " "));
  } catch {
    return { state: null, problems: [`"${spec}" is not key=value pairs joined by &`] };
  }
  if ([...query.keys()].length === 0) problems.push("it names nothing: give at least one of preset=, message=, tick=, seed=, view= or a param");
  for (const [key, text] of query) {
    const name = key.startsWith("param.") ? key.slice(6) : key;
    if (!key.startsWith("param.") && RESERVED.includes(key)) {
      if (keys.has(key)) problems.push(`${key} is given twice`);
      keys.set(key, text);
      continue;
    }
    const p = Object.hasOwn(decl, name) && settable.includes(name) ? decl[name] : undefined;
    if (p === undefined) {
      problems.push(`the figure has no param "${name}" to set (its params: ${list(settable)}; the other keys: ${RESERVED.join(", ")})`);
      continue;
    }
    const value = paramValue(name, text, p);
    if (typeof value === "object") problems.push(value.problem);
    else params[name] = value;
  }
  const preset = keys.get("preset");
  const message = keys.get("message");
  const file = keys.get("inputs");
  const moments = ctx.moments ?? {};
  if ([preset, message, file].filter((x) => x !== undefined).length > 1) problems.push("preset, message and inputs each name where the state comes from: give one");
  if (file !== undefined && (!/^[^/\\]+\.json$/.test(file) || file === "dapple.json")) problems.push(`inputs names an inputs file beside figure.ts, as in inputs=tour.json; not "${file}"`);
  if (preset !== undefined && !Object.hasOwn(moments, preset)) problems.push(`there is no preset "${preset}" (the presets: ${list(Object.keys(moments))})`);
  const recorded = message === undefined ? undefined : ctx.message(message);
  if (message !== undefined && recorded === undefined) problems.push(`no message ${message} with a recorded figure state (codapple thread prints the ids, as codapple render --message <id>)`);
  const tick = keys.get("tick");
  const count = keys.get("at");
  if (count !== undefined && timed) problems.push("at counts inputs, for a figure without time; this one has time: give tick");
  else if (count !== undefined && !isCount(count)) problems.push(`at is a whole number of inputs, not "${count}"`);
  const play = keys.get("play");
  if (play !== undefined && (play !== "true" || !timed)) problems.push(timed ? `play is true (or left out, to wait at the state), not "${play}"` : "the figure has no time, so nothing to play");
  const clockText = keys.get("clock");
  const zone = keys.get("zone");
  if ((clockText !== undefined || zone !== undefined) && !ctx.accepts?.clock) problems.push("the figure does not read the clock (accepts.clock), so no clock or zone");
  else if (zone !== undefined && (clockText === undefined || /^\d{4}-\d\d-\d\d$/.test(clockText))) problems.push("zone goes with clock=<instant>, as in clock=2026-12-14T09:30:00Z&zone=Europe/Paris; a date alone is UTC midnight");
  else if (clockText !== undefined && !/^\d{4}-\d\d-\d\d(T\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d))?$/.test(clockText)) problems.push(`clock is a date (2026-12-14) or an instant (2026-12-14T09:30:00Z), not "${clockText}"`);
  const motion = keys.get("motion");
  if (motion !== undefined && !ctx.accepts?.motion) problems.push("the figure does not read the motion setting (accepts.motion), so no motion");
  else if (motion !== undefined && motion !== "reduced" && motion !== "full") problems.push(`motion is reduced or full, not "${motion}"`);
  if (tick !== undefined && !timed) problems.push("the figure has no time, so no tick");
  else if (tick !== undefined && (!isCount(tick) || Number(tick) < 1)) problems.push(`tick is a whole number from 1 (the state after that many ticks), not "${tick}"; leave it out for the figure as it starts`);
  const seed = keys.get("seed");
  if (seed !== undefined && !/^-?\d{1,15}$/.test(seed)) problems.push(`seed is a whole number, not "${seed}"`);
  const view = keys.get("view");
  const viewText = view?.split(",").join(" ");
  if (view !== undefined && (view.split(",").length !== 3 || viewFromParam(viewText) === null)) problems.push(`view is x,y,scale (the work point at the top left, and the zoom), as in view=300,200,2; not "${view}"`);
  if (problems.length > 0) return { state: null, problems };

  const moment = preset === undefined ? undefined : moments[preset]!;
  const base = moment ?? (recorded !== undefined ? replayRecipe(recorded) : undefined);
  const at = tick !== undefined ? Number(tick) - 1 : count !== undefined ? Number(count) : base?.at;
  const clock: Clock | undefined = clockText === undefined ? moment?.clock : /T/.test(clockText) ? { instant: clockText, ...(zone === undefined ? {} : { zone }) } : { date: clockText };
  const reducedMotion = motion === undefined ? moment?.reducedMotion : motion === "reduced";
  const only = preset !== undefined && [...query.keys()].every((k) => k === "preset" || k === "view");
  const inputs = file !== undefined ? { file } : preset !== undefined ? (moment!.inputs === undefined ? undefined : { preset }) : base?.inputs === undefined ? undefined : { path: base.inputs };
  return {
    problems: [],
    state: {
      // Nothing to replay and no tick: a figure with time starts afresh, playing, as it does when it loads.
      fresh: base === undefined && file === undefined && timed && tick === undefined && clock === undefined && reducedMotion === undefined,
      seed: seed !== undefined ? Number(seed) : (base?.seed ?? 42),
      params: { ...base?.params, ...params },
      ...(at === undefined ? {} : { at }),
      ...(inputs === undefined ? {} : { inputs }),
      ...(clock === undefined ? {} : { clock }),
      ...(reducedMotion === undefined ? {} : { reducedMotion }),
      ...(play === "true" ? { play: true } : {}),
      ...(only ? { preset } : {}),
      ...(viewText === undefined ? {} : { view: viewText }),
    },
  };
}

/** What is wrong with the state links of a text, each named with its link; empty when all resolve. */
export function stateLinkProblems(text: string, ctx: StateContext | null): string[] {
  return stateLinks(text).flatMap(({ link, spec }) => {
    const found = ctx === null ? ["this drawing is not a dapple figure: it has no states to link to"] : resolveState(spec, ctx).problems;
    return found.map((problem) => `${link}: ${problem}`);
  });
}

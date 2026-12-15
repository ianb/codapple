// The figure's parameters, in the sidebar with the other tools: one control
// per declared param (its label, its hint, its range or choices), built from
// the manifest's `accepts.params` and driven through dapple's mount handle.
// Params the host owns are not shown: `view`, and any declared `panel: false`.
// Each row is a fixed height and the value readout a fixed width, so nothing
// moves as values change; with many params the section scrolls in its own
// area, and with none it is not there.
import type { JSX } from "preact";
import type { ParamDecl, ParamsDecl } from "@ianb/dapple";
import { getLive, useLive } from "./live.js";

/** The params a person can set, in declaration order. */
export function shownParams(decl: ParamsDecl | undefined): [string, ParamDecl][] {
  return Object.entries(decl ?? {}).filter(([name, p]) => !(name === "view" && p.type === "text") && p.panel !== false);
}

const stepOf = (p: { min: number; max: number; step?: number }): number => p.step ?? (p.max - p.min) / 200;

/** A number as its readout shows it: with the decimals its step has (0.25 has two), so the width holds and no value is rounded away. */
export function numberText(v: number, p: { min: number; max: number; step?: number }): string {
  const decimals = (n: number): number => (/\.(\d+)$/.exec(n.toFixed(6).replace(/0+$/, ""))?.[1] ?? "").length;
  return v.toFixed(Math.min(4, Math.max(decimals(stepOf(p)), decimals(p.min))));
}

function Control({ name, p, value, disabled }: { name: string; p: ParamDecl; value: number | boolean | string | undefined; disabled: boolean }): JSX.Element {
  const set = (v: number | boolean | string): void => getLive()?.handle.setParam(name, v);
  const label = p.label ?? name;
  switch (p.type) {
    case "button":
      return (
        <button class="param-press" data-param={name} title={p.hint} disabled={disabled} onClick={() => getLive()?.handle.press(name)}>
          {label}
        </button>
      );
    case "boolean":
      return (
        <label class="param check-row" title={p.hint}>
          <input type="checkbox" data-param={name} disabled={disabled} checked={value === true} onChange={(e) => set(e.currentTarget.checked)} />
          <span class="param-name">{label}</span>
        </label>
      );
    case "number": {
      const v = typeof value === "number" ? value : p.default;
      // Declared as a field: typed, so every value in range can be reached.
      if (p.control === "field") {
        return (
          <label class="param" title={p.hint}>
            <span class="param-name">{label}</span>
            <input type="number" data-param={name} disabled={disabled} min={p.min} max={p.max} step={p.step ?? "any"} value={v} onChange={(e) => Number.isFinite(e.currentTarget.valueAsNumber) && set(e.currentTarget.valueAsNumber)} />
          </label>
        );
      }
      return (
        <label class="param" title={p.hint}>
          <span class="param-head">
            <span class="param-name">{label}</span>
            <output class="param-value">{numberText(v, p)}</output>
          </span>
          <input type="range" data-param={name} disabled={disabled} min={p.min} max={p.max} step={stepOf(p)} value={v} onInput={(e) => set(Number(e.currentTarget.value))} />
        </label>
      );
    }
    case "select":
      return (
        <label class="param" title={p.hint}>
          <span class="param-name">{label}</span>
          <select data-param={name} disabled={disabled} value={typeof value === "string" ? value : p.default} onChange={(e) => set(e.currentTarget.value)}>
            {p.options.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
        </label>
      );
    case "text":
      return (
        <label class="param" title={p.hint}>
          <span class="param-name">{label}</span>
          {p.multiline === true ? (
            <textarea data-param={name} rows={3} disabled={disabled} maxLength={p.maxLength} placeholder={p.placeholder} value={typeof value === "string" ? value : p.default} onInput={(e) => set(e.currentTarget.value)} />
          ) : (
            <input type="text" data-param={name} list={p.suggestions === undefined ? undefined : `param-suggestions-${name}`} disabled={disabled} maxLength={p.maxLength} placeholder={p.placeholder} value={typeof value === "string" ? value : p.default} onInput={(e) => set(e.currentTarget.value)} />
          )}
          {/* What the figure suggests for this text: offered, and anything else can still be typed. */}
          {p.multiline !== true && p.suggestions !== undefined && (
            <datalist id={`param-suggestions-${name}`}>
              {p.suggestions.map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
          )}
        </label>
      );
  }
}

export function ParamsPanel({ decl }: { decl: ParamsDecl | undefined }): JSX.Element | null {
  // The values object is replaced on every change, so its identity says whether to redraw.
  const live = useLive(
    (l) => (l === null || l.handle.seed === undefined ? null : { params: l.handle.params, version: l.version, decl: l.handle.accepts?.params }),
    (a, b) => a?.params === b?.params && a?.version === b?.version,
  );
  // The controls are of the figure they drive: while a new build mounts, the one still on show keeps its own.
  const shown = shownParams(live?.decl ?? decl);
  if (shown.length === 0) return null;
  return (
    <div class="group params" data-params>
      <div class="group-title">Parameters</div>
      <div class="params-list">
        {shown.map(([name, p]) => (
          <Control key={name} name={name} p={p} value={live?.params[name]} disabled={live === null} />
        ))}
      </div>
    </div>
  );
}

// Transform the original tree once: an old group isolates, an old at does not.
// Keep unrelated data (especially stroke sizes, velocities and Math angles).
import ts from "typescript6";

const types: Record<string, string> = { View: "DrawTools", Util: "UpdateTools", Picture: "DrawingSymbol", TriggerParam: "ButtonParam" };
const styles: Record<string, string> = {
  weight: "strokeWidth", cap: "strokeLinecap", join: "strokeLinejoin", miterLimit: "strokeMiterlimit",
  dash: "strokeDasharray", dashOffset: "strokeDashoffset",
};
const tags: Record<string, string> = { move: "M", line: "L", quad: "Q", bezier: "C", close: "Z" };
const methods: Record<string, string> = { at: "group", picture: "symbol", place: "use", ellipseGradient: "radialGradient" };
const degrees = (value: string) => `(${value}) * 180 / Math.PI`;

export function convertSource(file: string, source: string, entry: boolean, issues: string[]): string {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const update = tree.statements.find((n): n is ts.FunctionDeclaration => ts.isFunctionDeclaration(n) && n.name?.text === "update");
  const body = update?.body?.getText() ?? "";
  const model = update?.parameters[0]?.name.getText();
  const idle = model && body.replace(/\s+|case\s+["']\w+["']\s*:/g, "").match(/^\{(?:switch\(\w+\.type\)\{)?return(\w+);?\}\}?$/)?.[1] === model;
  const listens = (type: string) => !idle && new RegExp(`["']${type}["']`).test(body);
  const fields: string[] = [];
  if (listens("tick") || /\.frame\b/.test(body)) fields.push('time: "always"');
  if (listens("pointer")) {
    const pointer = [];
    if (listens("click")) {
      if (listens("down") || listens("up")) issues.push(file + ": review click combined with press or release");
      pointer.push("click");
    } else if (listens("move")) pointer.push("drag");
    else {
      if (listens("down")) pointer.push("down");
      if (listens("up")) pointer.push("up");
    }
    if (listens("move") || listens("leave")) pointer.push("hover");
    if (!pointer.length) pointer.push("drag", "hover");
    fields.push("pointer: " + JSON.stringify(pointer));
  }
  if (listens("html")) fields.push('html: ["press", "link", "close"]');
  if (/\.(random|randomChoice|noise)\s*\(/.test(source)) fields.push("seed: true");
  if (/\.today\b/.test(source)) fields.push('clock: "date"');
  if (/\.reducedMotion\b/.test(source)) fields.push("motion: true");

  const locals = new Set(["params", "keys", "gestures", "hint", "hintCorner"]);
  const declarations = new Set<ts.VariableStatement>();
  for (const n of tree.statements) {
    if (!entry || !ts.isVariableStatement(n) || !n.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
    const variable = n.declarationList.declarations[0]!;
    const name = variable.name.getText();
    if (name === "inputs" || name === "accepts") issues.push(`already declares ${name}: review the mixed APIs`);
    if (!locals.has(name)) continue;
    declarations.add(n);
    const init = variable.initializer?.getText() ?? "";
    const object = init.startsWith("{");
    if (name === "gestures") {
      for (const key of ["pinch", "wheel"]) if (init.includes(key)) fields.push(key + ": true");
    } else fields.push(name === "keys" && object ? "keys: keys.use" : name);
    if (object && (name === "keys" || name === "gestures")) {
      for (const key of ["hint", "hintCorner"]) if (new RegExp("\\b" + key + "\\s*:").test(init)) fields.push(`${key}: ${name}.${key}`);
    }
  }
  // Choose d only where it cannot capture a different binding.
  const drawingTools = new Set<string>();
  const geometry = new Set<string>();
  const rename = new Set<ts.Node>();
  function scan(n: ts.Node): void {
    if (ts.isImportDeclaration(n) && n.moduleSpecifier.getText().includes("@ianb/dapple/geometry")) {
      const imports = n.importClause?.namedBindings;
      if (imports && ts.isNamedImports(imports)) for (const item of imports.elements) {
        if (!item.propertyName) geometry.add(item.name.text);
      }
    }
    if (ts.isParameter(n) && n.type?.getText().match(/^(View|DrawTools)\b/)) {
      drawingTools.add(n.name.getText());
      if (n.name.getText() === "v" && !/\bd\b/.test(n.parent.getText())) rename.add(n.parent);
    }
    ts.forEachChild(n, scan);
  }
  scan(tree);
  const owned = (key: string, table: Record<string, string>) => Object.hasOwn(table, key) ? table[key] : undefined;
  function convert(n: ts.Node, useD = false): string {
    const text = n.getText();
    const parent = n.parent;
    if (idle && n === update) return "";
    if (ts.isIdentifier(n)) {
      if (text === "v" && useD && !(ts.isPropertyAccessExpression(parent) && parent.name === n)) return "d";
      if (ts.isImportSpecifier(parent) && ts.isStringLiteral(parent.parent.parent.parent.moduleSpecifier) && parent.parent.parent.parent.moduleSpecifier.text === "@ianb/dapple") return owned(text, types) ?? text;
      if (entry && text === "canvas" && !(ts.isPropertyAccessExpression(parent) && parent.name === n) && !(ts.isPropertyAssignment(parent) && parent.name === n)) return "size";
      if (text === "activity" && ts.isFunctionDeclaration(parent)) return "summary";
    }
    if (ts.isTypeReferenceNode(n)) {
      const name = n.typeName.getText();
      if (entry && ["Msg", "Util", "View"].includes(name)) return (owned(name, types) ?? name) + "<typeof accepts>";
      if (owned(name, types)) return types[name]!;
    }
    if (ts.isPropertyAccessExpression(n)) {
      const left = n.expression.getText();
      const key = n.name.text;
      if (drawingTools.has(left) && owned(key, methods)) return convert(n.expression, useD) + "." + methods[key];
      if (key === "frame" && left === update?.parameters[1]?.name.getText()) return left + ".tick";
      if (key === "today") return left + ".clock.date";
    }
    if (ts.isStringLiteral(n)) {
      if (n.text === "trigger" && (ts.isCaseClause(parent) || ts.isBinaryExpression(parent) || (ts.isPropertyAssignment(parent) && parent.name.getText() === "type"))) return '"button"';
      if (ts.isArrayLiteralExpression(parent) && parent.elements[0] === n && owned(n.text, tags) && (parent.elements.length === 1 || parent.elements.length >= 3)) return JSON.stringify(tags[n.text]);
    }
    if (ts.isCallExpression(n) && geometry.has(n.expression.getText())) {
      const fn = n.expression.getText();
      const index = fn === "polar" ? 2 : fn === "rotate" ? 1 : -1;
      if (index >= 0 && n.arguments[index]) {
        const args = n.arguments.map(a => convert(a, useD));
        args[index] = degrees(args[index]!);
        return fn + "(" + args.join(", ") + ")";
      }
      if (fn === "angle") return "(" + children(n, useD) + " * Math.PI / 180)";
    }
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && drawingTools.has(n.expression.expression.getText())) {
      const key = n.expression.name.text;
      const args = n.arguments.map(a => convert(a, useD));
      if (key === "group") args[0] = `{ ...(${args[0]}), isolate: true }`;
      else if (key === "triangle" && args.length === 7) return `${convert(n.expression.expression, useD)}.polygon([[${args[0]}, ${args[1]}], [${args[2]}, ${args[3]}], [${args[4]}, ${args[5]}]], ${args[6]})`;
      else if (key === "arc") for (const i of [3, 4]) args[i] = degrees(args[i]!);
      else return children(n, useD);
      return `${convert(n.expression, useD)}(${args.join(", ")})`;
    }
    if ((ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n)) && ts.isObjectLiteralExpression(parent)) {
      const key = n.name.getText();
      const value = () => ts.isPropertyAssignment(n) ? convert(n.initializer, useD) : key;
      const call = parent.parent;
      const method = ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : "";
      const keys = parent.properties.map(p => p.name?.getText());
      if (keys.includes("draw") && (keys.includes("box") || keys.includes("minPx"))) {
        const region = owned(key, { box: "cullBox", width: "referenceWidth", minPx: "minWidthPx", fadePx: "fadeOverPx" });
        if (region) return region + ": " + value();
      }
      const label = method === "control" || /^text(Width|Bounds)?$/.test(method) || keys.some(k => k === "font" || k === "valign" || k === "halo");
      const style = (ts.isCallExpression(call) && call.expression.getText() === "onStroke") || keys.some(k => k === "stroke" || k === "fill") || /^(line|path|circle|rect|curve|arc|polygon|ellipse|roundRect|triangle)$/.test(method) || /:\s*Style\b/.test(call.getText().slice(0, 90));
      if (style && owned(key, styles)) return `${styles[key]}: ${value()}`;
      if (label && (key === "size" || key === "font")) return (key === "size" ? "fontSize: " : "fontFamily: ") + value();
      if (label && key === "style") {
        const v = value();
        if (v.includes("bold") && v.includes("italic")) return 'fontWeight: "bold", fontStyle: "italic"';
        if (v.includes("bold") || v.includes("italic")) return (v.includes("bold") ? "fontWeight: " : "fontStyle: ") + v;
      }
      const transform = ["at", "group", "toCanvas"].includes(method) || keys.includes("translate");
      if (key === "rotate" && transform) return "rotate: " + degrees(value());
      if (key === "rotate" && !transform) issues.push(file + ": review a rotation outside a drawing call");
      if (key === "skew") {
        if (transform && ts.isPropertyAssignment(n) && ts.isArrayLiteralExpression(n.initializer)) {
          return "skew: [" + n.initializer.elements.map(a => degrees(convert(a, useD))).join(", ") + "]";
        }
        issues.push(file + ": review skew angles");
      }
      if (key === "type" && listens("param") && /^["'](boolean|text|number|select)["']/.test(value()) && keys.includes("default") && !keys.includes("notify")) return "notify: true, " + text;
    }
    return children(n, useD || rename.has(n));
  }
  function children(n: ts.Node, useD: boolean): string {
    let at = n === tree ? 0 : n.getStart();
    let out = "";
    ts.forEachChild(n, c => {
      out += source.slice(at, c.getStart()) + convert(c, useD);
      at = c.end;
    });
    out += source.slice(at, n.end);
    if (ts.isVariableStatement(n) && declarations.has(n)) out = out.replace(/^export\s+/, "");
    return out;
  }
  const converted = convert(tree);
  if (/\b(arcSweep|ellipseContour|fitCurve|ring|poseRig|blendPose|walk|walkAt|walkGait|emit)\s*\(|\b(angle|cornerAngle|cone|direction|heading)\s*:/.test(converted)) issues.push(file + ": review remaining helper, effect or pose angles in degrees");
  if (!entry) return converted;
  return converted + `\nexport const accepts = { ${fields.join(", ")} } as const satisfies import("@ianb/dapple").AcceptsDecl;\n`;
}

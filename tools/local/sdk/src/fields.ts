// The real macro turns each action's request rules (length limits and so on)
// into input attributes at build time. Here it only makes the same names
// exist, so the forms render; the limits are still checked by the action.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

type Fields = Record<string, Record<string, Record<string, never>>>;

function walk(dir: string, out: string[]): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function actionFields<_A>(): any {
  const fields: Fields = {};
  const root = process.env.LOCAL_APP_DIR ?? process.cwd();
  for (const file of walk(join(root, "client/src"), [])) {
    for (const m of readFileSync(file, "utf8").matchAll(/FIELDS\.(\w+)\.(\w+)/g)) {
      (fields[m[1]!] ??= {})[m[2]!] = {};
    }
  }
  return fields;
}

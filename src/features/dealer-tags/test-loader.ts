/** Load server-only modules under Node tests while preserving their real implementation. */
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { DEFAULT_LABELS } from "@/features/labels/labels";
const localRequire = createRequire(import.meta.url);
export class TestApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
// The real label UI needs the browser API client; when that cannot load in a test, screens read the default wording.
const defaultLabel = (key: string) => (DEFAULT_LABELS as Record<string, string>)[key] ?? key;
const defaultLabelUi = { useLabel: defaultLabel, useLabelResolver: () => defaultLabel, L: ({ k }: { k: string }) => defaultLabel(k) };

export function testLoader(overrides: Record<string, unknown>) {
  const cache = new Map<string, unknown>();
  function load<T>(file: string): T {
    file = resolve(file);
    if (cache.has(file)) return cache.get(file) as T;
    const source = readFileSync(file, "utf8");
    const mod = { exports: {} };
    cache.set(file, mod.exports);
    const code = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
      },
    }).outputText;
    runInNewContext(code, {
      module: mod,
      exports: mod.exports,
      require: (name: string) => {
        if (name === "server-only") return {};
        if (name in overrides) return overrides[name];
        if (name === "@/features/labels/label-ui") {
          // Prefer the real module (it loads when the test stubs the API client); otherwise use default wording.
          const real = resolve("src/features/labels/label-ui.tsx");
          try {
            return load(real);
          } catch {
            cache.delete(real);
            return defaultLabelUi;
          }
        }
        if (name.startsWith("@/") || name.startsWith("./")) {
          const base = name.startsWith("@/")
            ? `src/${name.slice(2)}`
            : resolve(dirname(file), name);
          try {
            return load(`${base}.ts`);
          } catch (err) {
            if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
            return load(`${base}.tsx`);
          }
        }
        return localRequire(name);
      },
      console,
      Date,
      Map,
      Set,
      Math,
      Buffer,
      URL,
      URLSearchParams,
      process,
      crypto: globalThis.crypto,
      structuredClone,
      setImmediate,
    });
    cache.set(file, mod.exports);
    return mod.exports as T;
  }
  return load;
}

import * as path from "node:path";

/**
 * The one place that decides "is this path inside that folder".
 * Returns the relative path ("" when target IS the root), or undefined when it is outside.
 * A sibling named `..foo` is correctly treated as inside; `..` and `../x` are outside.
 */
export function relativeInsideRoot(root: string, target: string): string | undefined {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  if (rel === "") {
    return "";
  }
  if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) {
    return undefined;
  }
  return rel;
}

export function isInsideRoot(root: string, target: string): boolean {
  return relativeInsideRoot(root, target) !== undefined;
}

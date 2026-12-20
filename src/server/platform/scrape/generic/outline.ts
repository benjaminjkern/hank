// A structural sketch of a JSON value: what a reader needs to address a field
// in it, at a few hundred characters whatever the value's size. Recon reads
// these instead of the page, and the recipe runner prints one when a field
// spec found nothing — both are showing someone the shape they have to write a
// path into.

import { isRecord } from "@/shared/utils/guards";
import { truncate } from "@/shared/utils/text";

const MAX_SAMPLE_CHARS = 40;
const MAX_OUTLINE_KEYS = 25;
const MAX_OUTLINE_DEPTH = 4;

// A structural sketch: key names, value types, and one truncated sample per
// leaf. Arrays print their length and outline their FIRST element only — the
// shape is what matters, and every row of a board has the same one.
export function outlineOf(value: unknown, depth = 0, path = ""): string {
  const indent = "  ".repeat(depth);
  // Past the depth limit a key still prints with its name and size: on a
  // store keyed by id (`JobListing:123`), the key names are the whole shape.
  if (depth > MAX_OUTLINE_DEPTH) {
    return `${indent}${path ? `${path}: ` : ""}${collapsed(value)}`;
  }

  if (Array.isArray(value)) {
    if (value.length === 0) return `${indent}${path}[] (empty)`;
    const head = `${indent}${path}[] (${value.length})`;
    const inner = outlineOf(value[0], depth + 1);
    return `${head}\n${inner}`;
  }
  if (isRecord(value)) {
    const keys = Object.keys(value);
    const shown = keys.slice(0, MAX_OUTLINE_KEYS);
    const lines = shown.map((k) => {
      const v = value[k];
      if (Array.isArray(v) || isRecord(v)) return outlineOf(v, depth + 1, k);
      return `${"  ".repeat(depth + 1)}${k}: ${describeScalar(v)}`;
    });
    const more =
      keys.length > shown.length
        ? [`${"  ".repeat(depth + 1)}… ${keys.length - shown.length} more keys`]
        : [];
    const head = path ? `${indent}${path}:` : `${indent}{`;
    return [head, ...lines, ...more].join("\n");
  }
  return `${indent}${path}: ${describeScalar(value)}`;
}

function collapsed(value: unknown): string {
  if (Array.isArray(value)) return `[… ${value.length} items]`;
  if (isRecord(value)) return `{… ${Object.keys(value).length} keys}`;
  return describeScalar(value);
}

function describeScalar(v: unknown): string {
  if (v === null) return "null";
  if (typeof v === "string") {
    return `string(${JSON.stringify(truncate(v, MAX_SAMPLE_CHARS))})`;
  }
  if (typeof v === "number") return `number(${v})`;
  if (typeof v === "boolean") return `boolean(${String(v)})`;
  return typeof v;
}

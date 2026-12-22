export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | JsonObject;

/** An object as it travels in JSON; a key holding `undefined` is omitted when serialized. */
export interface JsonObject {
  [key: string]: JsonValue | undefined;
}

function IsText(value: JsonValue | undefined): value is string {
  return typeof value === "string";
}

export function IsJsonObject(
  value: JsonValue | undefined,
): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The value at `path`, a list index included, or nothing when a step is missing. */
export function At(
  value: JsonValue | undefined,
  ...path: string[]
): JsonValue | undefined {
  return path.reduce<JsonValue | undefined>((current, step) => {
    if (Array.isArray(current)) return current[Number(step)];
    return IsJsonObject(current) ? current[step] : undefined;
  }, value);
}

export function TextAt(
  value: JsonValue | undefined,
  ...path: string[]
): string | undefined {
  const found = At(value, ...path);
  return IsText(found) ? found : undefined;
}

function isJsonValue(value: unknown): value is JsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return true;
  }
  if (Array.isArray(value)) return value.every((item) => isJsonValue(item));
  if (typeof value !== "object") return false;
  return Object.values(value).every((item) => isJsonValue(item));
}

/** Reads a request body, taking anything but a JSON object for an empty one. */
export function ParseObject(text: string): JsonObject {
  const value: unknown = JSON.parse(text || "{}");
  return isJsonValue(value) && IsJsonObject(value) ? value : {};
}

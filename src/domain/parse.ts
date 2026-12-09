/** 外から来たデータの間違い。文には場所と直し方だけを書き、届いた値は入れない。 */
export class InvalidInput extends Error {
  override readonly name = "InvalidInput";
}

export function readRecord(value: unknown, path: string): Readonly<Record<string, unknown>> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new InvalidInput(`Write ${path} as an object`);
  }
  return Object.fromEntries(Object.entries(value));
}

export function readInteger(value: unknown, path: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new InvalidInput(`Set ${path} to a whole number from ${min} to ${max}`);
  }
  return value;
}

export function readText(value: unknown, path: string, maxLength: number): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (text === "" || text.length > maxLength) {
    throw new InvalidInput(`Set ${path} to text of 1 to ${maxLength} characters`);
  }
  return text;
}

export function readMatching(value: unknown, path: string, pattern: RegExp, shape: string): string {
  if (typeof value !== "string" || !pattern.test(value)) throw new InvalidInput(`Write ${path} as ${shape}`);
  return value;
}

export function readBoolean(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") throw new InvalidInput(`Set ${path} to true or false`);
  return value;
}

/**
 * Builds the `partialSuccess` of an OTLP export response, or `undefined` when
 * everything was accepted.
 *
 * The OTLP spec says a server that accepts the whole request leaves
 * partial_success unset. A rejected count is kept only when it is a positive
 * integer: anything else ("", "0") is not a rejection, and "" is not even a
 * valid OTLP/JSON int64, so strict clients (the PHP SDK) fail the export on
 * it. Empty messages are dropped too.
 */
const POSITIVE_INT64 = /^[1-9]\d*$/;

export function partialSuccess<T extends Record<string, string | undefined>>(
  fields: T
): Partial<T> | undefined {
  const kept = Object.fromEntries(
    Object.entries(fields).filter(
      ([key, value]) =>
        value !== undefined &&
        (key.startsWith("rejected") ? POSITIVE_INT64.test(value) : value !== "")
    )
  ) as Partial<T>;
  return Object.keys(kept).length > 0 ? kept : undefined;
}

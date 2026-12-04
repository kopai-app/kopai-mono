/**
 * Builds the `partialSuccess` of an OTLP export response, or `undefined` when
 * everything was accepted.
 *
 * The OTLP spec says a server that accepts the whole request leaves
 * partial_success unset. Datasources report "nothing rejected" as an empty
 * string, and "" is not a valid OTLP/JSON int64: strict clients (the PHP SDK)
 * fail the export on it. Empty and zero counts are dropped here.
 */
export function partialSuccess<T extends Record<string, string | undefined>>(
  fields: T
): Partial<T> | undefined {
  const kept = Object.fromEntries(
    Object.entries(fields).filter(
      ([key, value]) =>
        value !== undefined &&
        value !== "" &&
        !(key.startsWith("rejected") && value === "0")
    )
  ) as Partial<T>;
  return Object.keys(kept).length > 0 ? kept : undefined;
}

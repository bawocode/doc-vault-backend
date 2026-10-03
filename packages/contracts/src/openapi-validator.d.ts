/** Throws if `data` doesn't satisfy `components.schemas[name]` in openapi.json ('#error' = error envelope). */
export function assertMatchesSchema(name: string, data: unknown): void;

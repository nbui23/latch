# Zod schemas are the source of truth at every trust boundary

Every shape that crosses a process boundary (renderer and main, extension and host and main, main and helper) has a Zod schema in `packages/shared/src/schema.ts`. The static types in `types.ts` are inferred from the schemas, so a type cannot drift from the runtime check. Only shapes that never cross a validating boundary are declared by hand. Every receiver parses inbound data with the schema and drops what fails, for example a message from a stale host binary. No receiver casts an unparsed payload.

Related choices follow from the same rule.

- Command handlers return an `IpcResult` discriminated union. Checking `ok` narrows to exactly one of a value or an error message, so `{}` is not a legal result. Query handlers (`*:get`, `*:load`) return their value directly.
- `toErrorMessage` reads a caught `unknown` safely. A `(err as Error).message` cast throws again when the thrown value is a string or `undefined`.
- `DomainValidationResult` is a discriminated union, so `{ valid: false, normalized: 'x' }` cannot be built and a caller needs no non-null assertion.
- The preload object is the renderer contract. `latch-api.d.ts` types `window.latch` as `typeof latchApi`, so a channel added in preload reaches the renderer with its real types and nothing has to be kept in sync by hand.
- "Is this session blocking?" has one definition in `packages/shared/src/session.ts`, used by the tray, crash recovery and the extension. A blocking status with no domains does not count, because it writes nothing to `/etc/hosts`. The extension derives its session slice from the shared `Session` type, so a renamed field is a compile error.
- Switches over `RecoveryAction` and `SessionStatus` are exhaustive, so a new value fails the build instead of falling into a default path.

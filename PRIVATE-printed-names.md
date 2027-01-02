
## Printed root commands with an unquoted name (reviewer of `status`, 2026-12-28)

Goes with the private part, in the same pass as `lock-clear`.

- `lock-clear ${id}`: `lock-check.ts`, `service.ts` twice (~9918, ~9952). The serious one.
- `import ${bak}`, `import ${path}`: `store.ts`.
- `show-archive ${c.oldName}`: `store.ts`. `resolve ${other.oldName} ${key}`: `moves.ts` ~268. Callers of `resumeCommand`: `service.ts`, `cli/scrub.ts` ~475. `resumeCommand` should quote the name itself.

/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/core/config-keys.ts
 *	@Date: 2026-12-27T00:00:00-08:00 (1798358400)
 *	@Author: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-27T00:00:00-08:00 (1798358400)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/** Refuse a config block that has a key nothing reads, naming the block and the keys. */
export function strictKeys(o: Record<string, unknown>, allowed: ReadonlySet<string>, block: string): void {
	const extra = Object.keys(o).filter((k) => !allowed.has(k));
	if (extra.length) throw new Error(`${block}: unknown key(s) ${extra.join(", ")} — expected ${[...allowed].join(", ")}`);
}

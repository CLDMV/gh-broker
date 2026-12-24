/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/cli/root-command.ts
 *	@Date: 2026-12-23T00:00:00-08:00 (1798012800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T00:00:00-08:00 (1798012800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

import { isPlain } from "../core/plain.ts";

/**
 * A command line for root to paste: `sudo gh-broker <template>`, with each `<key>` replaced by its value.
 * A value goes in only if it is plain, not empty and doesn't start with a dash. Nothing is quoted: a person
 * has to be able to read what they paste. If one value doesn't qualify there is no command (undefined).
 * Placeholders that have no entry in `values` stay as they are.
 */
export function rootCommand(template: string, values: Record<string, string> = {}): string | undefined {
	let ok = true;
	const text = template.replace(/<([A-Za-z0-9_-]+)>/g, (whole, key: string) => {
		if (!Object.hasOwn(values, key)) return whole;
		const v = values[key]!;
		if (v === "" || v.startsWith("-") || !isPlain(v)) ok = false;
		return v;
	});
	return ok ? `sudo gh-broker ${text}` : undefined;
}

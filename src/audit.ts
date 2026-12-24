/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/audit.ts
 *	@Date: 2026-07-07T00:24:51-07:00 (1783409091)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-11-28T22:54:15-08:00 (1795935255)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * Structured audit log. One JSON line per decision/call to stdout (journald
 * captures it). NEVER include token values or OTP codes — only tool, owner, mode, repo, result.
 */

import type { AuditEntry } from "./types.ts";

// The entry shape is shared vocabulary (src/types.ts, next to SecurityEvent); this is its sink.
export type { AuditEntry };

/**
 * The characters JSON leaves as they are but a terminal or a log viewer acts on: DEL and the C1
 * controls, the Arabic letter mark, the zero-width and bidirectional marks, the line and
 * paragraph separators, the invisible format characters and the byte order mark.
 */
/* eslint-disable no-misleading-character-class -- each one is listed on purpose */
const LEFT_AS_IS = /[\u007f-\u009f\u061c\u180e\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u206f\ufeff]/g;
/* eslint-enable no-misleading-character-class */

/** The JSON text of a value, with those characters written as `\uXXXX` (the line parses back to the same value). */
export function auditJson(value: unknown): string {
	return JSON.stringify(value).replace(LEFT_AS_IS, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

export function audit(entry: AuditEntry): void {
	// journald is the sink: stdout lines become journal entries.
	console.log(auditJson({ ts: new Date().toISOString(), ...entry }));
}

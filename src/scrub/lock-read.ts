/** The lock on an issue as a GraphQL read gives it. */

import type { LockReason } from "../core/verbs/scrub/lock-reason.ts";
import type { ReadLock } from "./types.ts";

/** GraphQL's lock reasons in the words the REST calls take. */
const LOCK_WORDS = new Map<unknown, LockReason>([
	["OFF_TOPIC", "off-topic"],
	["TOO_HEATED", "too heated"],
	["RESOLVED", "resolved"],
	["SPAM", "spam"]
]);

/** The lock on an issue node, absent when it has none. A reason this broker couldn't put back is marked. */
export function lockIn(node: Record<string, unknown>): { lock?: ReadLock } {
	if (node.locked !== true) return {};
	const word = node.activeLockReason;
	if (word === null || word === undefined) return { lock: { reason: null } };
	const reason = LOCK_WORDS.get(word);
	return { lock: reason ? { reason } : { reason: null, unknown: true } };
}

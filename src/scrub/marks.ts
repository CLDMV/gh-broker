/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/scrub/marks.ts
 *	@Date: 2026-12-25T00:00:00-08:00 (1798185600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T00:00:00-08:00 (1798185600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * The labels and milestone of an issue, and whether another repository has them (#385). A transfer keeps only what the
 * other repository has, so this decides both ways of a move and what holding_labels still has to create.
 */
import { escapeText } from "../escape-text.ts";
import { isRecord } from "./narrow.ts";

export interface IssueMarks {
	labels: string[];
	milestone: { title: string; due_on: string | null } | null;
}

/** Whether two names differ in case at most. That only keeps a second one from being created: a move compares names
 * exactly, so nothing rests on whether GitHub ignores case there. */
export const sameName = (a: string, b: unknown): boolean => typeof b === "string" && a.toLowerCase() === b.toLowerCase();

export const day = (due: unknown): string | null => (typeof due === "string" ? due.slice(0, 10) : null);

/** Whether a milestone row is this milestone: the title and the due day. */
export const sameMilestone = (milestone: { title: string; due_on?: unknown }, row: unknown): boolean =>
	isRecord(row) && row.title === milestone.title && day(row.due_on) === day(milestone.due_on);

const dated = (due: unknown): string => day(due) ?? "no due date";

/** What of an issue's marks the other repository `where` lacks, in words, naming one that is there under another spelling or
 * date. `byHand` is set when all of it is labels in another case, which only a rename there gets past. */
export function lackedMarks(
	marks: IssueMarks,
	labels: readonly unknown[],
	milestones: readonly unknown[],
	where: string
): { lacked: string[]; byHand: boolean } {
	let renames = 0;
	const lacked = marks.labels
		.filter((name) => !labels.some((row) => isRecord(row) && row.name === name))
		.map((name) => {
			const near = labels.filter(isRecord).find((row) => sameName(name, row.name));
			if (near) renames++;
			const there = near ? ` (there as "${escapeText(String(near.name))}": rename it by hand in ${where} to "${escapeText(name)}")` : "";
			return `label "${escapeText(name)}"${there}`;
		});
	const { milestone } = marks;
	if (milestone && !milestones.some((row) => sameMilestone(milestone, row))) {
		const near = milestones.filter(isRecord).find((row) => sameName(milestone.title, row.title));
		const there = near ? ` (there is "${escapeText(String(near.title))}" (${dated(near.due_on)}): give it this name and date)` : "";
		lacked.push(`milestone "${escapeText(milestone.title)}" (${dated(milestone.due_on)})${there}`);
	}
	return { lacked, byHand: renames > 0 && renames === lacked.length };
}

/** The number of a holding milestone that may be given another date: no issue uses it, open or closed, and no chain
 * still moving out has it in its snapshot. */
export function changeable(row: unknown, relied: ReadonlyArray<Record<string, unknown>>): number | undefined {
	if (!isRecord(row) || row.open_issues !== 0 || row.closed_issues !== 0 || typeof row.number !== "number") return undefined;
	const waited = relied.some((m) => typeof m.title === "string" && sameMilestone({ title: m.title, due_on: m.due_on }, row));
	return waited ? undefined : row.number;
}

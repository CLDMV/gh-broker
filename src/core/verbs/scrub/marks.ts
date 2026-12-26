/**
 *
 *	@Project: @cldmv/gh-broker
 *	@Filename: src/core/verbs/scrub/marks.ts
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
import { escapeText } from "../../../escape-text.ts";
import { isRecord } from "../../../scrub/narrow.ts";

export interface IssueMarks {
	labels: string[];
	milestone: { title: string; due_on: string | null } | null;
}

/** Whether two label or milestone names are one to GitHub. Not tried yet: that a transfer ignores case (try 2). */
export const sameName = (a: string, b: unknown): boolean => typeof b === "string" && a.toLowerCase() === b.toLowerCase();

const day = (due: unknown): string | null => (typeof due === "string" ? due.slice(0, 10) : null);

/** Whether a milestone row is this milestone: the name and the due day. */
export const sameMilestone = (milestone: { title: string; due_on?: unknown }, row: unknown): boolean =>
	isRecord(row) && sameName(milestone.title, row.title) && day(row.due_on) === day(milestone.due_on);

/** What of an issue's marks the other repository lacks, in words. */
export function lackedMarks(marks: IssueMarks, labels: readonly unknown[], milestones: readonly unknown[]): string[] {
	const lacked = marks.labels
		.filter((name) => !labels.some((row) => isRecord(row) && sameName(name, row.name)))
		.map((name) => `label "${escapeText(name)}"`);
	const { milestone } = marks;
	if (milestone && !milestones.some((row) => sameMilestone(milestone, row)))
		lacked.push(`milestone "${escapeText(milestone.title)}" (${day(milestone.due_on) ?? "no due date"})`);
	return lacked;
}

/** The number of a holding milestone that may be given another date: no issue uses it, open or closed, and no chain
 * still moving out has it in its snapshot. */
export function changeable(row: unknown, relied: ReadonlyArray<Record<string, unknown>>): number | undefined {
	if (!isRecord(row) || row.open_issues !== 0 || row.closed_issues !== 0 || typeof row.number !== "number") return undefined;
	const waited = relied.some((m) => typeof m.title === "string" && sameMilestone({ title: m.title, due_on: m.due_on }, row));
	return waited ? undefined : row.number;
}

/**
 * Whether a text holds a word of a scrub's list (#536). Pure functions: no store, no GitHub.
 *
 * A word and a text are turned into the same forms, and a hit in any form counts. formsOf is the only place that
 * knows the spelling rules. Time and memory grow in line with the text. Nothing is imported: a script that searches a
 * git clone uses this file too.
 */

/** The words of one list. A new list is a new object: the words' forms are kept per object. */
export type WordList = { id: string; words: readonly string[] };
/** One text of an issue or a setting, and what it is: "title", "text", "comment", "earlier title", … */
export type Place = { kind: string; text: string };
/** The words found in the places of one kind, as positions in the list, counted from 0. */
export type Hit = { kind: string; words: number[] };

const MOST_WORDS = 100;
const MOST_CHARACTERS = 100;
const LEAST_COUNTED = 4;
/** A word is also searched without anything but letters and digits from this many of them, with four letters. */
const LETTERS_FROM = 8;
const DECODE_ROUNDS = 3;

/** A text in one form. cuts[i] is 1 where something was removed right before character i; it has one more entry than
 * the text has characters. */
type Form = { text: string; cuts: Uint8Array };
/** Every form a text is searched in. Each is added to the text as it stands, none takes its place. */
type Forms = { written: Form; plain: Form[]; markup: Form[]; letters: Form[]; address: Form[] };

/** One encoded character: a %xx run that is one UTF-8 character, a numeric entity, or one of the common named ones. */
const ENCODED =
	/%(?:[0-7][0-9a-f]|[cd][0-9a-f]%[89ab][0-9a-f]|e[0-9a-f](?:%[89ab][0-9a-f]){2}|f[0-7](?:%[89ab][0-9a-f]){3})|&(?:#x[0-9a-f]+|#[0-9]+|amp|lt|gt|quot|apos|nbsp|shy);/gi;
const NAMED: ReadonlyMap<string, string> = new Map([
	["amp", "&"],
	["lt", "<"],
	["gt", ">"],
	["quot", '"'],
	["apos", "'"],
	["nbsp", " "],
	["shy", "\u00ad"]
]);
const INVISIBLE = /[\p{M}\p{Cf}]+/gu;
/** The target of a markdown link. It takes no bracket, so that a text of openings only is read in one pass. */
const LINKS = /\]\([^()[\]\n]*\)/g;
const MARKUP = /[*_~`\\[\]]+/g;
const LINE_BREAKS = /[\n\r\u2028\u2029]+/g;
const UNCOUNTED = /[^\p{L}\p{N}]+/gu;
const COUNTED = /[\p{L}\p{N}]/u;
const DIGIT = /\p{Nd}/u;
/** Numbers that aren't digits where they stand, say a footnote sign, and may become digits in the normal form. */
const OTHER_NUMBERS = /\p{No}+/gu;
/** Every dash, which all count as a hyphen. */
const DASHES = /\p{Pd}/gu;
const ADDRESS = /^(?:\d{1,3}\.){3}\d{1,3}$/;

/** What an encoded piece stands for; the piece itself where it stands for nothing. */
function decoded(piece: string): string {
	if (piece.startsWith("%")) {
		try {
			return decodeURIComponent(piece);
		} catch {
			return piece;
		}
	}
	const name = piece.slice(1, -1).toLowerCase();
	if (!name.startsWith("#")) return NAMED.get(name) ?? piece;
	const code = name.startsWith("#x") ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10);
	return code <= 0x10ffff ? String.fromCodePoint(code) : piece;
}

/** The form without the characters marked in drop. It is put together in typed arrays, so that a text of many MiB
 * costs a few bytes a character and no list of its pieces. */
function without(form: Form, drop: Uint8Array): Form {
	const { length } = form.text;
	const kept = new Uint16Array(length);
	const cuts = new Uint8Array(length + 1);
	let size = 0;
	let removed = 0;
	for (let at = 0; at < length; at++) {
		if (drop[at] === 1) {
			removed = 1;
			continue;
		}
		kept[size] = form.text.charCodeAt(at);
		cuts[size] = removed || (form.cuts[at] ?? 0);
		size++;
		removed = 0;
	}
	cuts[size] = removed || (form.cuts[length] ?? 0);
	return { text: Buffer.from(kept.buffer, 0, size * 2).toString("utf16le"), cuts: cuts.subarray(0, size + 1) };
}

/** The form without every match of a global pattern. */
function withoutAll(form: Form, pattern: RegExp): Form {
	const drop = new Uint8Array(form.text.length);
	for (const match of form.text.matchAll(pattern)) drop.fill(1, match.index, match.index + match[0].length);
	return without(form, drop);
}

/** Every run of spaces and line breaks as one space. */
function spaced(form: Form): Form {
	const text = form.text.replace(/\s/g, " ");
	const drop = new Uint8Array(text.length);
	for (let at = 1; at < text.length; at++) if (text[at] === " " && text[at - 1] === " ") drop[at] = 1;
	return without({ text, cuts: form.cuts }, drop);
}

/** The form without HTML tags and comments. Each end is looked for once: after a search that finds none, there is
 * none further on either, so a text of openings only is read in one pass. */
function withoutTags(form: Form): Form {
	const { text } = form;
	const drop = new Uint8Array(text.length);
	const none = new Set<string>();
	let at = text.indexOf("<");
	while (at >= 0) {
		const comment = text.startsWith("<!--", at);
		const end = comment ? "-->" : ">";
		let next = at + 1;
		if ((comment || /^[a-z/!?]/.test(text.charAt(at + 1))) && !none.has(end)) {
			const found = text.indexOf(end, at + 1);
			if (found < 0) none.add(end);
			else {
				next = found + end.length;
				drop.fill(1, at, next);
			}
		}
		at = text.indexOf("<", next);
	}
	return without(form, drop);
}

/** The text in its normal form, lower case. What another number becomes is cut off from the digits around it. */
function normalised(value: string): Form {
	let normal = "";
	let from = 0;
	const ends: number[] = [];
	for (const match of value.matchAll(OTHER_NUMBERS)) {
		normal += value.slice(from, match.index).normalize("NFKD");
		ends.push(normal.length);
		normal += match[0].normalize("NFKD");
		ends.push(normal.length);
		from = match.index + match[0].length;
	}
	normal += value.slice(from).normalize("NFKD");
	const cuts = new Uint8Array(normal.length + 1);
	for (const at of ends) cuts[at] = 1;
	// A dash of two code units stays, so that the cuts keep their places.
	return { text: normal.replace(DASHES, (dash) => (dash.length === 1 ? "-" : dash)).toLowerCase(), cuts };
}

/** The forms without markup: tags removed, and tags left in, because a "<" in running text takes all up to the next ">". */
function bare(visible: Form): Form[] {
	return [withoutTags(visible), visible].map((form) => spaced(withoutAll(withoutAll(withoutAll(form, LINKS), MARKUP), LINE_BREAKS)));
}

function addressed(plain: Form): Form {
	const brackets = new Uint8Array(plain.text.length);
	for (let at = plain.text.indexOf("[.]"); at >= 0; at = plain.text.indexOf("[.]", at + 3)) {
		brackets[at] = 1;
		brackets[at + 2] = 1;
	}
	const dotted = without(plain, brackets);
	return { text: dotted.text.replace(/[-_]/g, "."), cuts: dotted.cuts };
}

function formsOf(value: string): Forms {
	// Decoding can eat the start of a word, so the text before each round is searched too.
	const sources = [value];
	for (let text = value, round = 0; round < DECODE_ROUNDS; round++) {
		const next = text.replace(ENCODED, decoded);
		if (next === text) break;
		sources.push((text = next));
	}
	const written = { text: value.toLowerCase(), cuts: new Uint8Array(value.toLowerCase().length + 1) };
	const forms: Forms = { written, plain: [], markup: [], letters: [], address: [] };
	for (const source of sources) {
		const visible = withoutAll(normalised(source), INVISIBLE);
		const plain = spaced(visible);
		const markup = bare(visible);
		forms.plain.push(plain);
		forms.markup.push(...markup);
		forms.letters.push(...[plain, ...markup].map((form) => withoutAll(form, UNCOUNTED)));
		forms.address.push(addressed(plain));
	}
	return forms;
}

/** The letters and digits of a text. */
const counted = (text: string): string[] => [...text].filter((c) => COUNTED.test(c));

/** What one word is looked for as: each entry is a text and the forms of a place it is looked for in. */
type Needle = { word: string; in: (forms: Forms) => Form[] };

/** The word as it reads once nothing in it is encoded any more. */
const decodedPlain = (forms: Forms): string => forms.plain.at(-1)?.text.trim() ?? "";

function needlesOf(word: string): Needle[] {
	const forms = formsOf(word);
	const needles: Needle[] = [];
	// A form that lost most of the word, say a word in angle brackets without its tags, isn't looked for.
	const add = (form: Form, places: (forms: Forms) => Form[]): void => {
		const text = form.text.trim();
		if (counted(text).length >= LEAST_COUNTED) needles.push({ word: text, in: places });
	};
	add(forms.written, (f) => [f.written]);
	for (const form of forms.plain) add(form, (f) => f.plain);
	for (const form of forms.markup) add(form, (f) => f.markup);
	for (const form of forms.address) if (ADDRESS.test(form.text.trim())) add(form, (f) => f.address);
	for (const form of forms.plain) {
		const signs = counted(form.text);
		if (signs.length >= LETTERS_FROM && signs.filter((c) => !DIGIT.test(c)).length >= LEAST_COUNTED)
			add({ text: signs.join(""), cuts: form.cuts }, (f) => f.letters);
	}
	return needles;
}

/** The words' forms, worked out once per list. */
const KNOWN = new WeakMap<WordList, Needle[][]>();

function needlesFor(list: WordList): Needle[][] {
	let needles = KNOWN.get(list);
	if (!needles) {
		needles = list.words.map(needlesOf);
		KNOWN.set(list, needles);
	}
	return needles;
}

/** Whether the word stands in the form. Where it begins or ends with a digit, a digit right beside it makes it part
 * of a longer number, unless something was removed between the two. */
function stands(form: Form, word: string): boolean {
	const digitFirst = DIGIT.test(word.charAt(0));
	const digitLast = DIGIT.test(word.charAt(word.length - 1));
	for (let at = form.text.indexOf(word); at >= 0; at = form.text.indexOf(word, at + 1)) {
		const end = at + word.length;
		const before = digitFirst && form.cuts[at] !== 1 && DIGIT.test(form.text.charAt(at - 1));
		const after = digitLast && form.cuts[end] !== 1 && DIGIT.test(form.text.charAt(end));
		if (!before && !after) return true;
	}
	return false;
}

/** What is wrong with a list, by position and never by repeating a word. */
export function wordFaults(words: readonly string[]): string[] {
	const faults: string[] = [];
	if (words.length > MOST_WORDS) faults.push(`there are more than ${MOST_WORDS} words`);
	const seen = new Map<string, number>();
	words.forEach((word, index) => {
		const at = index + 1;
		if (word.length > MOST_CHARACTERS) {
			faults.push(`word ${at} is longer than ${MOST_CHARACTERS} characters`);
			return;
		}
		const plain = decodedPlain(formsOf(word));
		if (counted(plain).length < LEAST_COUNTED) faults.push(`word ${at} is shorter than ${LEAST_COUNTED} letters or digits`);
		const first = seen.get(plain);
		if (first !== undefined) faults.push(`word ${at} is the same as word ${first}`);
		else seen.set(plain, at);
	});
	return faults;
}

/** The words of the list in the places, by kind, each kind once. */
export function wordsIn(list: WordList, places: Iterable<Place>): Hit[] {
	const needles = needlesFor(list);
	const found = new Map<string, Set<number>>();
	for (const place of places) {
		const forms = formsOf(place.text);
		needles.forEach((ofWord, index) => {
			if (!ofWord.some((needle) => needle.in(forms).some((form) => stands(form, needle.word)))) return;
			const words = found.get(place.kind) ?? new Set<number>();
			found.set(place.kind, words.add(index));
		});
	}
	return [...found].map(([kind, words]) => ({ kind, words: [...words].sort((a, b) => a - b) }));
}

/** A value to put into a text: itself, or instead where it holds a word. */
export function shown(list: WordList | undefined, value: string, instead: string): string {
	return list && wordsIn(list, [{ kind: "value", text: value }]).length > 0 ? instead : value;
}

# Row 8, third part: the argument `unread`

Read first: common.md; 385.md "Unknown is never none" (686 on) and the lines on `unread` (669, 691); ORDER.md 93, 154, 160, 262; S4 and M1 in 385-8-2a-review.md; S5 in 385-8-2b-review.md.

**Goal.** 385.md decides the form: the delete's reserve takes `unread: ["rules.rulesets"]`, only ids. A setting GitHub won't tell the broker no longer blocks the delete for good: the approval names each one first under "GitHub doesn't say", why it couldn't be read, which permission is missing if one is, the link to its page, and that it is lost if there is any. The code covers it. The call's help tells the agent to ask the owner in the chat first, with the link, and to note down what is there.

**Rules**
1. Only a setting that really couldn't be read can be named. One that was read, or a typo, is refused with the position, never the value.
2. An approval with `unread` ends when the setting becomes readable and holds something, or when another one becomes unreadable. Becoming readable with nothing in it keeps it.
3. A failed read that may work in a minute (rate limit, 5xx, time out) isn't "unread": the refusal says to try again. One function decides that already (`readNow`, `whyUnread`); use it.
4. No free text in this argument; what the owner finds on the page they note themselves, or it goes through the switches' form if that is a switch.
5. The actor `{}` (somebody GitHub doesn't name): two of them don't count as one; named as "somebody GitHub doesn't name", and it needs an entry here.
6. `finish` lists them under "put back by hand", through putBack() if row 19's second half is merged by then; else its own lines, with a note.
7. An `accept` (release tags) and `unread` are different questions; `unread` never approves a loss that `accept` must name.

Size: see ORDER.md; say in the plan if it can't hold.

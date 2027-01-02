# Row 8, part 2: the repo's settings are saved before the delete and compared

Read first: common.md; ORDER.md row 8 and its "notes for part 2" (binding, both lists); 385.md "Nothing may be left out silently", "What GitHub answers" and the lines about no. 5 (286, 686, 691, 860); 385-8-1a-review.md and 385-8-1b-review.md; smaller.md A1; stops.md (how a stop is added).

**Goal.** With the snapshot, scrub reads every setting of `READ_SETTINGS`, saves the answers in `snapshot.settings` with the names of branches and tags, and shows in the approval of the delete what will be missing afterwards. Right before the delete the same is read again and compared: new or different ends the approval, less keeps it, unread keeps it but refuses the call. After the new repo is there, `settings_diff` and `finish` compare what is there with what was saved.

**Rules**
1. One comparison for "is this still the same setting", used by the delete's last look and by the diff after it. Lists compare without GitHub's order. `null` (none), a left-out field (not said), `{}` (GitHub didn't say) and "unread" are four different answers.
2. What can't be written back yet (rows 18 to 24 do that) is named under "by hand" and never blocks `finish` as "to be restored".
3. The argument `unread` (part 3) isn't here. Until then a setting that can't be read refuses the delete and names the setting, the permission that is missing if one is, and nothing else.
4. The old short list, `settingsSnapshot` and `settingsDiff`, reads through `READ_SETTINGS`: no second reader stays for a setting the table has. The own ranking table `rank` goes; the one function of #557 answers it.
5. No value that may hold a removed name goes into a refusal, the log or the journal; names in the approval pass `escapeText`.
6. An earlier saved state without `snapshot.settings` loads; the delete then asks for a new snapshot.

**Not here:** writing anything back, `unread` as an argument, the switch to private, files and copies.

Size agreed for the plan: about 190 source, 400 test lines. Say so in the plan if it can't be done in that.

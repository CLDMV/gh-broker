# Review: #387 step 1, the argument list with its builders

Read: `4a31ea563bab6cde5052fb4d348a14679ebde6eb` (worktree clean), base `eddacd3a818e8dec6afd24ddfa69a56c9989c031`. By reading only, nothing was run.

**Result: three must-fixes, all small. What a call accepts, refuses and says is unchanged.**

## Must-fix

1. **The builders become public API of the published package.** `src/core/index.ts:52` has `export * from "./verbs/scrub/actions.ts"`, and that barrel is the package's `.` and `./core`. On the base the file exported only `SCRUB_*` names and `ScrubActionDecl`. Now `text`, `wholeNumber`, `flag`, `code`, `oneOf`, `listOf`, `mapOf`, `objectOf`, `anyValue`, `optional`, `helpSchema`, `SCRUB_LIST` and the types `Arg`, `Args`, `Case`, `Choice`, `ScrubEntry` are exported too. Consumers could then rely on them, steps 2 and 3 change them, and `wholeNumber` and the others are camelCase public names. Fix: move the builders and their types to a file of their own, e.g. `src/core/verbs/scrub/arguments.ts`, that the barrel doesn't list, and keep `SCRUB_LIST` and `helpSchema` off it as well (named exports for `actions.ts` in the barrel, or the list in that other file). A test that the barrel has none of these names keeps it so.
2. **The package name form has a second copy in core.** `src/core/verbs/report_dependents.ts:149`, `NAME_PATTERN`, accepts exactly the same names as `PACKAGE_NAME_RE` in `names.ts:17`; only the characters inside the brackets stand in another order. Fix: `report_dependents` uses `PACKAGE_NAME_RE`. Use the pattern, not `isPackageName`: that one also limits the length to 214, which would change what `report_dependents` accepts. The package form is not a scrub matter, so its best place is `npm-registry.ts`, beside `PACKAGE_NAME_MAX`. That file is in the barrel, so put it there only if the name may be public; otherwise leave it in `names.ts`.
3. **`isObject` in `actions.ts:63` is a copy of `isRecord` in `src/core/verbs/scrub/rest.ts:121`,** same folder, same check, arrays refused in both. `rest.ts` has only type imports, so importing it brings nothing along. Fix: import it. (Don't take the one in `src/scrub/narrow.ts`: it lets arrays through.)

## Should be fixed in this step

4. **One test compares the list with itself.** "is what the help serves" expects `SCRUB_ACTIONS[i].schema` to equal `helpSchema(entry)`, which is how it is made. It can fail only if `SCRUB_ACTIONS` stops using `helpSchema`, not if the help changes. The design wants the help compared with #406's. The required names are held by `scrub-help-arguments`, reserve's rules by the new test. Not held: relink's rule in its written form, the `enum` lists, `minItems`, and an item's schema. Add relink's rule and reserve's `items` schema as fixed values, as was done for reserve's rules.
5. **Nothing checks the list the other way round.** "names only arguments it has" checks that a named argument exists. It doesn't check that every argument is named in `common`, `takes` or `may`, nor that every value of `kind`, `step` and `field` has a case. An argument forgotten in `may` is harmless today, and in step 2 every call that sends it is refused. All are named today. Eight later pull requests add arguments, so the check belongs here.
6. The inner check, `JSON.stringify(items.schema)` contains `"name":`, also passes for a name that stands deeper in the schema. Read `items.items.properties` instead.

## Low

7. The header of `actions.ts` still says "This module is pure data".
8. `names.ts` has no file header, unlike its neighbours.

## For step 2, no fault now

`is` and `expected` aren't called anywhere yet, so none of these changes behavior in step 1. Left as they are, step 2 would differ from the design:

- `session` is `text()` instead of `SESSION_RE`, `packages` is `text()` instead of `isPackageName`, and `owner` and `repo` have no form (tests 18 and 24). `names.ts` is not used by the list yet.
- `code()` accepts any non-empty text, so `"abc"` would still reach the gate and count as a wrong code. The design wants six digits (table row `otp`, test 15). The comment "The gate judges the digits" says the opposite.
- `budgets` doesn't check the names. `mapOf`'s `keys` means exactly these keys; budgets need "any of these".
- `restore_waive.kind` is free text. The design wants the fixed kinds. That changes the help, so it was right to leave it out here.
- `accept: []` passes today and `listOf` refuses it. `pulls` with a second key beside `saved` passes today and `mapOf` refuses it. `pulls` with kind `npm_ack` is dropped today and will be refused. `accept` and `pulls` aren't in 387.md at all; add them to its table and to "Accepted today, refused afterwards".
- `acceptsTags` (`service.ts:1037`) has its own `"release.tags"` beside `LOSSES`. It should go, or read `LOSSES`, when the check comes.

For step 3: `SCRUB_LIST` is typed `readonly ScrubEntry[]` and `optional()` returns a plain `Arg<T>`, so the literal names and the optional mark are lost to the compiler, and `ScrubArgs<"relink">` can't be made from it. The design has `as const satisfies Record<…>`. Changing the shape now is cheaper than after eight pull requests have added to it; I recommend it, but step 1 as written doesn't ask for it.

## Checked and in order

- **Differences.** `service.ts` is not touched. The two patterns and `isPackageName` are moved unchanged and re-exported by `reservations.ts`. In the help, compared by eye entry by entry: same actions, order, budgets, descriptions, enums, required names and rules. The only difference is the order of keys inside some schema objects (`description` now stands last, for example), which shows in the JSON text and has no meaning.
- **The list against `service.ts`.** Every argument each handler reads is in its entry, and none is there that isn't read. Also the ones 387.md doesn't know yet: `accept` and `pulls` in reserve and in batch items, and `kind` in `placeholder_create`. `state` with `value` is still ignored by the service, as the design says.
- **Name forms.** `SESSION_RE` stands only in `names.ts`. The patterns in `npm_scaffold.ts:73` and `config.ts:29` are stricter (no leading `-` or `~`, and no scope in the second), so they answer another question and stay.
- **Casts.** No `as` but `as const`, no `!`, in source and new tests.
- **Core boundary.** `actions.ts` and `names.ts` import only from `src/core`.
- **The other new tests** (builders, inherited names, shared rule, reserve's rules) compare with fixed values and would fail for the right reason.

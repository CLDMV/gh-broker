# Row 12, first part: the broker makes the original private itself

Read first: common.md; private-first.md in full (its last paragraph overrides what stands above it: EVERY public fork is refused); ORDER.md lines 95, 272, 273, 277, 336 and the notes about 12; 385.md "What GitHub answers"; 385-8-2a/2b reviews; 387b's `checkCall`.

**The owner's words:** "the target repo should be private period… and can the token not do that itself?" So nobody is asked to click anything, and no issue leaves a repo that doesn't read as private.

**This part**
1. `ensurePrivate(chain, …)` beside `repoPrivacy` (which stays the only answer to "is it private now?"), called in the places of part 1 of the design: end of `session_open` and of a batch's opening draw, `settings_snapshot`, a further session, before every move out, before every move back. The last look before a request only refuses.
2. The note `private: { asked, at, approved }` on the chain, saved before the PATCH; the parser; the crash table of part 3, each line a row.
3. The approval: the sentences of part 2 for an opening, a further session and each batch line; what the code covers is saved on the chain in the save that uses the code; turned public after the reserve = refused before the code. "May the token do it?" at the reserve, with its two texts.
4. Every public fork refused at the first reserve (batch too), and asked again at the opening before the code: text at the end of private-first.md plus the way out. There is no way through for a fork without issues; every sentence of the design about that is void.
5. Branch protection: unread, or changed right before the switch = no note, no PATCH, nothing moves. `unread: ["rules.branch-protection"]` at the opening's reserve, the line under "lost", saved on the chain. The four points in private-first.md on `unread` say how it fits what is built.
6. A clear refusal (422, or a 403 that is no rate limit) with nothing moved ends the chain as `aborted` through `endChain`; in a batch the others go on; with something moved, #424's steps by hand.
7. The texts of part 6 of the design.

**The empty place:** between "snapshot saved" and "note saved" there is one function `copiesBeforePrivate(chain)` that a later piece fills (wiki, advisories). Here it REFUSES nothing and copies nothing, but a comment and a line in ORDER.md say that no release goes out before it is filled. Don't build anything of the copies.

**Second part, not here:** the one reading right after the switch ("changed by the switch") with the delete's comparison and its lines, retake of the snapshot keeping the "needs public" rows, taking over the note from an earlier scrub, `keptUntil`, `wasPublic`, the sentences of session_status, session_close and retire. If the first part can't be tested without one of them, say which.
Never built here: `publish`, setting branch protection again.

**Rules**
- One function per question. No second answer to: is it private, is it a fork, did this chain get the approval, has anything moved (`openMoves`, `movedOut`).
- Nothing waits after the write slots are taken.
- The PATCH goes only through `ownWrite`, to the repo whose id was compared in the read before it.
- "GitHub doesn't say" is never "private" and never "public".
- `at` only by the call that sent the request and read "private" afterwards.
- Existing tests: part 8 of the design lists those that change. Check with `git cat-file -e origin/next:<file>` which are on next. Don't change those: collect the exact lines before/after in scrub-designs/row12-test-lines.md, they go to the owner first. Prefer that the harness's stand-in says `private: true` only where a test needs it.

Rows: 1 to 9 and 13 of the design, as far as they belong to this part. A mutant for each refusal and for each step's order (note before PATCH, snapshot before note, look before each move).

Size: 200 source, 280 tests. Plan first, at most 70 lines: the calls and where each sits, the state after each crash, the texts word for word, what goes to part 2, the test lines on next that change, open questions with your proposal.

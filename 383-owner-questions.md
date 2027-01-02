# #383, second part: one case past rule 2, and the 10 minutes

Your rule 2: "while a move or delete has no answer from GitHub, nothing that depends on it runs, and the text names the way out." The build has it as one function that every action asks, and one test over all actions. The review found one action that doesn't ask it. The work on this part has stopped.

## 1. The case

1. A scrub is being canceled. The broker moves an issue back from the holding repo to the old repo and gets no answer from GitHub.
2. The move did arrive. The issue is in the old repo again, but the broker's list still says it is in the holding repo.
3. The agent starts moving issues out again. The broker finds that issue, writes it down a second time and moves it out again.

The list then can have the same issue twice. After the old repo is deleted, the scrub can't be finished, only given up. No text is lost; the issue is in the holding repo.

**Recommendation:** moving out asks the same function as everything else, so it waits. If the issue is on the list already, it is never written down a second time: the action refuses, says so, and names the way out, which is to run the cancel again; that puts the list right. The test over all actions gets this case with a real issue in the old repo, and says for each allowed case how it ends, so that a case like this can't hide again.

## 2. The 10 minutes

The broker counts a move as unanswered for 10 minutes. After that it goes on, although GitHub never answered. That was in the design, but it isn't your rule word for word, so it's yours to confirm. (For deletes the wait is a day, or your own command.)

If a move arrives later than that, the uncleaned original ends up in the new repo beside the cleaned copy. The broker notices: the next step stops, and the scrub can't be finished until someone has deleted the original by hand.

- **a) Stay with 10 minutes (recommended).** A request is given up after 10 seconds, so an answer 10 minutes later is very unlikely, and it is noticed. The message and the docs say plainly what can still happen and what to do: look for the original in the new repo before making it public, and delete it.
- **b) Wait until you release it yourself,** as for deletes. Nothing can arrive late unnoticed, but every lost answer stops the scrub until you type a command.

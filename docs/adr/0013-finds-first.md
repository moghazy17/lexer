# Finds are Published without trending, and the free check no longer stands in

Status: accepted (2027-01-01)

Lexer's goal is that a developer finds something to save and use. Trending and useful are different things: all 7 Stories the Admin would save were below the minimum bar, 6 of them far below. So a Find is Published when it passes the Relevance check and the Safety check and is among the best of the day. Only Big news must still cross the bar.

Haiku therefore sorts every new Story, not only those near the bar. The free check can tell tech from other subjects, but not a Find from an opinion piece, so it no longer decides when the $3 cap is reached or Haiku refuses twice. This replaces that part of ADR-0011. The rest of it stands.

## Consequences

- When the cap is reached, no new Story is Published until the next month, except Pinned ones. A long Haiku outage has the same effect, as before.
- Expected cost: about $0.90 a month for the check and $0.50 for summaries, within the same $3 cap.
- New GitHub repos reach readers with little attention from others first, so a Safety check is now required. It lowers the risk of harmful links; it can't remove it.
- Constitution V was amended to match (2.2.0).

## Considered Options

- Lower the minimum bar for everything: lets in opinion pieces and fake repos along with the Finds.
- Gemma sorts Stories when the cap is reached: free, but slow and untested. Worth a look if the cap is ever reached.
- Learn from what readers click: forbidden by Constitution VII.

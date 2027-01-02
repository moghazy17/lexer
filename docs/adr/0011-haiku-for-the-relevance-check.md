# Claude Haiku decides the Relevance check

Status: accepted (2026-12-27); the free check as a stand-in is replaced by ADR-0013

The free Relevance check compares embeddings with reference examples. On 316 labelled Items it rejected 41% of off-topic ones, against a target of 90%. Claude Haiku 5.5 rejected about 74% and lost 2% of on-topic ones. Haiku therefore judges each Story that comes near the minimum bar, before it can be Published. It shares the $3 monthly cap with summaries (ADR-0002).

The verdict is stored with the Story and reused, so a Story is paid for once unless something new joins it. When the cap is reached, the free check decides. When Haiku can't be reached, the Story is held until the next run.

## Consequences

- Publishing now depends on a paid model. A long Haiku outage means nothing new is Published except Pinned Stories, so the Admin is alerted after 3 runs without an answer.
- Expected cost: less than $0.10 a month at 20–30 Stories a day. No new service and no higher cap.
- The match stage stays free of network calls. The check runs after it, and Publishing is decided once the verdict is stored.

## Considered Options

- Better reference examples: 89 new ones were tried and did no better.
- Check every Item: more calls for Stories no reader would see.
- A larger Claude model: about 20 times the price, not needed until Haiku is shown to fall short.
- Decide with the free check during an outage: keeps Publishing, but lets most off-topic Stories through.

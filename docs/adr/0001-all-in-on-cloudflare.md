# All-in on Cloudflare

Lexer runs entirely on Cloudflare: Workers for the site and API, Cron Triggers for the 3-hourly ingest, D1 for storage, Queues to send each Channel separately, and AI Gateway in front of the LLM. The total budget is about $15/month, and the $5 Workers Paid plan covers compute, storage, queues and scheduling with no other vendors to run. We accept the lock-in. Moving to another host would mean rewriting the scheduling, queue and storage code. Email goes through Cloudflare Email Service too (ADR-0009, which supersedes ADR-0004), so there are no exceptions.

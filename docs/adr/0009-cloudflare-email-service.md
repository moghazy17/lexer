# Cloudflare Email Service sends email (supersedes ADR-0004)

Status: superseded by [ADR-0010](0010-amazon-ses-for-email.md) on 2026-12-25. Superseded
[ADR-0004](0004-amazon-ses-for-email.md) on 2026-12-11.

Digests and confirmation emails go through Cloudflare Email Service, called from a Worker through a
`send_email` binding (`env.EMAIL.send()`). No API keys, no AWS account, no SNS. Lexer is now
all-in on Cloudflare with no exceptions (ADR-0001).

What changed since ADR-0004: Email Sending left private beta (public beta April 2026) and gained
what Lexer needs. Checked against developers.cloudflare.com/email-service on 2026-12-11:

- **Headers:** `List-Unsubscribe` (HTTPS) and `List-Unsubscribe-Post: List-Unsubscribe=One-Click`
  are on the header allowlist, DKIM-signed per RFC 8058. `List-Id` is allowed too.
- **Bounces and complaints:** Cloudflare suppresses hard bounces and spam complaints by itself, per
  sending domain. Queues event subscriptions publish `message.bounced` and `message.complained` per
  sending domain, so a Worker consumer can delete the Subscription. This replaces SES → SNS.
- **DNS:** onboarding adds MX, SPF and DKIM on `cf-bounce.<domain>` and leaves the root domain's
  MX alone, so the Zoho mailbox on lexer.news keeps working. An existing `_dmarc` record is kept.
- **Pricing:** Workers Paid includes 3,000 emails a month, then $0.35 per 1,000. Sends to
  suppressed addresses aren't counted.

## Cost

| Subscribers (daily) | Emails/month | Cloudflare | SES (old) |
|---|---|---|---|
| ≤ 100 | ≤ 3,000 | $0 | ~$0.30 |
| 500 | ~15,000 | ~$4.20 | ~$1.50 |
| 10,000 | ~300,000 | ~$104 | ~$30 |

It's cheaper at launch and more expensive at scale. If paid sends push the monthly total past the
constitution's ceiling, write a new ADR for that change.

## Consequences

- **Transactional-only risk.** The Email Service FAQ says it isn't for marketing email. A Digest is
  opt-in content the reader asked for, with double opt-in and one-click unsubscribe, but it's still
  sent to a list. Before Feature 3 ships, ask Cloudflare (support or the Email Service Discord)
  whether opt-in Digests are allowed, and record the answer here. Asked 2026-12-12 in Cloudflare
  support case #02485557; answer pending. If not, fall back to SES
  (ADR-0004's setup still works) and record that in a new ADR.
- **No built-in spend cap.** Constitution V needs an enforced cap, so Feature 3 counts sends per
  month in D1 and stops paid sending at a configured limit. A Cloudflare budget alert is a second
  safety net.
- **Daily sending quota.** A new account starts with a small daily quota that grows as reputation
  builds. Digest fan-out through Queues must handle `E_DAILY_LIMIT_EXCEEDED` by retrying later,
  never by dropping silently.
- **Reputation.** Send Digests from a sending subdomain (e.g. `digest.lexer.news`) so they don't
  share reputation with the human Zoho mailbox on the root domain.
- **Retire SES.** Delete the `lexer-ses` IAM access key, the SES identity and its DKIM/MAIL FROM
  DNS records, and remove `SES_*` from `.dev.vars`, once Feature 3 sends through Cloudflare.

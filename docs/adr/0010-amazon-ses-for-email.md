# Amazon SES sends email (supersedes ADR-0009)

Status: accepted, 2026-12-25. Supersedes [ADR-0009](0009-cloudflare-email-service.md).

Digests and confirmation emails go through Amazon SES's HTTPS API, called from a Worker. SES is the
one non-Cloudflare part of the stack (see ADR-0001).

What changed since ADR-0009: Cloudflare's FAQ says its Email Service isn't for marketing email, and
support case #02485557 (asked 2026-12-12) had no recorded answer by 2026-12-25. We don't build the
email feature on a permission we may not get. SES also costs less once Lexer passes the free
Cloudflare allowance.

## Cost

Estimates carried over from ADR-0009:

| Subscribers (daily) | Emails/month | SES | Cloudflare |
|---|---|---|---|
| ≤ 100 | ≤ 3,000 | ~$0.30 | $0 |
| 500 | ~15,000 | ~$1.50 | ~$4.20 |
| 10,000 | ~300,000 | ~$30 | ~$104 |

## Consequences

- **AWS approval.** SES needs production access before it can send to the public. AWS
  refused the first request on 2026-10-31 without giving a reason. On 2027-01-02 we kept SES because it
  is the cheapest, and will ask again once the site is public and email works in the sandbox. The email feature can't ship without
  approval. If AWS refuses again, the fallback is Resend, which takes a new ADR.
- **Bounces and complaints.** An SES configuration set publishes both to SNS, which calls a Worker
  that deletes the Subscription. The Worker must verify the SNS signature. Sending pauses if bounce
  or complaint rates rise, as promised to AWS.
- **No built-in spend cap.** Constitution V needs an enforced cap, so the email feature counts sends
  per month in D1 and stops at a configured limit. An AWS budget alert is a second safety net.
- **Secrets.** The Worker holds an IAM access key that may only send from Lexer's SES identity.
- **Headers.** Every email carries RFC 8058 one-click unsubscribe headers. SPF, DKIM and DMARC must
  pass.
- **Cloudflare Email Service stays unused.** The `digest.lexer.news` onboarding does no harm and can
  be removed after the first SES Digest goes out.

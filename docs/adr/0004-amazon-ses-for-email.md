# Amazon SES sends email, the one exception to all-in Cloudflare

Status: superseded by [ADR-0009](0009-cloudflare-email-service.md) on 2026-12-11.

Digests and confirmation emails go through Amazon SES's HTTPS API, called from a Worker. This is the one non-Cloudflare part of the stack (see ADR-0001). Cloudflare Email Sending is in beta, aimed at transactional mail, and costs about $4/month extra at 500 Subscribers, rising to about $104 at 10k. SES costs about $1.50 rising to about $30. Resend is free up to 1k contacts, then jumps to $40/month.

## Consequences

- Needs AWS production-access approval before launch.
- Needs SPF, DKIM, DMARC and RFC 8058 one-click unsubscribe on lexer.news from day one.

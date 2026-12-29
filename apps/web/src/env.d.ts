/// <reference types="astro/client" />

declare namespace Cloudflare {
  interface Env {
    DB: D1Database;
    ACCESS_TEAM_DOMAIN?: string;
    ACCESS_ADMIN_AUD?: string;
    ADMIN_EMAIL?: string;
    WEB_ANALYTICS_TOKEN?: string;
  }
}

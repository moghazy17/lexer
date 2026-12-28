/// <reference types="astro/client" />

declare namespace Cloudflare {
  interface Env {
    DB: D1Database;
    WEB_ANALYTICS_TOKEN?: string;
  }
}

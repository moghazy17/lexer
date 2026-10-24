# Claude Haiku writes Story summaries

Story summaries come from Claude Haiku 5.5 through Cloudflare AI Gateway, with a hard monthly spend cap. Workers AI models such as gemma-4-26b and gpt-oss-20b would cost about $0 because they fit in the free daily allowance. We chose to pay roughly $1–2.50/month for better English, reliable structured output, and no training on our API data. The gateway lets us switch models without code changes.

## Considered Options

- Workers AI gemma / gpt-oss: about $0, weaker summaries
- Qwen / GLM / DeepSeek direct: cheap, but data is processed in China and rate limits vary
- Gemini free tier: trains on prompts and is reportedly restricted for commercial use

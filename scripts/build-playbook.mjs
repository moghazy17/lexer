// Builds docs/playbook.html from docs/PLAYBOOK.md. The markdown is the source; never edit the HTML.
//   npm run playbook            write docs/playbook.html
//   npm run playbook -- --check exit 1 if docs/playbook.html is out of date (used in CI)
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Marked } from 'marked';

const root = fileURLToPath(new URL('..', import.meta.url));
const SOURCE = `${root}docs/PLAYBOOK.md`;
const TARGET = `${root}docs/playbook.html`;

const slug = (text) => text.toLowerCase().replace(/<[^>]+>/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const escapeHtml = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function build(markdown) {
  const toc = [];
  let section = '';
  let title = 'Playbook';
  const marked = new Marked({ gfm: true });

  marked.use({
    renderer: {
      heading({ tokens, depth, text }) {
        const html = this.parser.parseInline(tokens);
        if (depth === 1) {
          title = text;
          return `<h1>${html}</h1>\n`;
        }
        const id = slug(text);
        if (depth === 2) section = text;
        // Steps are the h3s inside the Phase sections; only they get a checkbox.
        const isStep = depth === 3 && section.startsWith('Phase');
        if (depth <= 3) toc.push({ depth, id, text: html, isStep });
        if (!isStep) return `<h${depth} id="${id}">${html}</h${depth}>\n`;
        return `<h3 id="${id}" class="step"><label><input type="checkbox" data-step="${id}">`
          + `<span>${html}</span></label></h3>\n`;
      },
      paragraph({ tokens, raw }) {
        const html = this.parser.parseInline(tokens);
        if (!raw.startsWith('**When:**')) return `<p>${html}</p>\n`;
        const chips = html.split(' · ').map((part) => {
          const match = part.match(/^<strong>(\w+):<\/strong>\s*(.*)$/s);
          return match ? `<span class="chip chip-${match[1].toLowerCase()}"><b>${match[1]}</b> ${match[2]}</span>` : part;
        });
        return `<div class="meta">${chips.join('')}</div>\n`;
      },
      code({ text, lang }) {
        // Prompts are hard-wrapped in the markdown for review; join them so they read and paste as one line.
        text = text.split(/\n{2,}/).map((block) => block.replace(/\n/g, ' ')).join('\n\n');
        return `<div class="code"><button type="button" class="copy" aria-label="Copy">Copy</button>`
          + `<pre><code${lang ? ` class="lang-${escapeHtml(lang)}"` : ''}>${escapeHtml(text)}</code></pre></div>\n`;
      },
      table(token) {
        return `<div class="table-wrap">${this.constructor.prototype.table.call(this, token)}</div>`;
      },
    },
  });

  const body = marked.parse(markdown);
  const nav = toc.filter((entry) => entry.depth >= 2).map((entry) => entry.depth === 2
    ? `<li class="nav-h2"><a href="#${entry.id}">${entry.text}</a></li>`
    : `<li class="nav-h3${entry.isStep ? ' nav-step' : ''}"><a href="#${entry.id}" data-nav="${entry.id}">${entry.text}</a></li>`).join('\n');

  return TEMPLATE.replaceAll('{{TITLE}}', escapeHtml(title)).replace('{{NAV}}', () => nav).replace('{{BODY}}', () => body);
}

const TEMPLATE = `<!DOCTYPE html>
<!-- GENERATED from docs/PLAYBOOK.md by scripts/build-playbook.mjs. Do not edit; run: npm run playbook -->
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{{TITLE}}</title>
<style>
:root {
  --bg: #fbfaf7; --panel: #ffffff; --ink: #1d1d1b; --muted: #6b6a65; --line: #e6e3dc;
  --accent: #c2410c; --accent-soft: #fff1e8; --done: #15803d; --code: #f4f2ec;
  --when: #eef2ff; --when-ink: #3730a3; --where: #ecfdf5; --where-ink: #065f46; --who: #fdf4ff; --who-ink: #86198f;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #151513; --panel: #1d1d1b; --ink: #ecebe6; --muted: #9c9a93; --line: #2f2e2b;
    --accent: #fb923c; --accent-soft: #2a1b12; --done: #4ade80; --code: #252421;
    --when: #1e1b3a; --when-ink: #c7d2fe; --where: #0f2a22; --where-ink: #a7f3d0; --who: #2a1530; --who-ink: #f5d0fe;
  }
}
* { box-sizing: border-box; }
html { scroll-behavior: smooth; scroll-padding-top: 72px; }
body { margin: 0; background: var(--bg); color: var(--ink); font: 16px/1.6 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
header.bar { position: sticky; top: 0; z-index: 5; display: flex; align-items: center; gap: 16px; padding: 12px 24px;
  background: color-mix(in srgb, var(--bg) 88%, transparent); backdrop-filter: blur(8px); border-bottom: 1px solid var(--line); }
header.bar strong { font-size: 15px; letter-spacing: .01em; }
.progress { flex: 1; max-width: 360px; height: 8px; border-radius: 99px; background: var(--line); overflow: hidden; }
.progress > i { display: block; height: 100%; width: 0; background: var(--done); transition: width .25s ease; }
#progress-label { font-size: 13px; color: var(--muted); font-variant-numeric: tabular-nums; }
header.bar button { margin-left: auto; font: inherit; font-size: 13px; color: var(--muted); background: none; border: 1px solid var(--line); border-radius: 6px; padding: 4px 10px; cursor: pointer; }
header.bar button:hover { color: var(--ink); }
.layout { display: grid; grid-template-columns: 280px minmax(0, 1fr); max-width: 1200px; margin: 0 auto; }
nav { position: sticky; top: 53px; align-self: start; height: calc(100vh - 53px); overflow-y: auto; padding: 24px 16px 48px 24px; border-right: 1px solid var(--line); font-size: 14px; }
nav ul { list-style: none; margin: 0; padding: 0; }
nav a { display: block; color: var(--muted); text-decoration: none; padding: 3px 8px; border-radius: 6px; }
nav a:hover { color: var(--ink); background: var(--code); }
.nav-h2 { margin-top: 14px; } .nav-h2 a { color: var(--ink); font-weight: 600; }
.nav-h3 a { padding-left: 18px; }
.nav-step a::before { content: "○"; display: inline-block; width: 16px; margin-left: -14px; color: var(--muted); }
.nav-step a.done { color: var(--done); } .nav-step a.done::before { content: "●"; color: var(--done); }
main { padding: 32px 48px 120px; max-width: 860px; }
h1 { font-size: 34px; line-height: 1.2; margin: 0 0 12px; letter-spacing: -.02em; }
h2 { font-size: 24px; margin: 56px 0 12px; padding-top: 8px; border-top: 2px solid var(--ink); letter-spacing: -.01em; }
h3 { font-size: 18px; margin: 36px 0 8px; }
h4 { font-size: 16px; margin: 24px 0 6px; }
h3.step label { display: flex; gap: 10px; align-items: baseline; cursor: pointer; }
h3.step input { width: 18px; height: 18px; accent-color: var(--done); transform: translateY(3px); flex: none; }
h3.step.done span { color: var(--muted); text-decoration: line-through; text-decoration-color: var(--done); }
hr { display: none; }
a { color: var(--accent); }
p, li { max-width: 72ch; }
code { font: 13.5px/1.5 ui-monospace, "Cascadia Code", Consolas, monospace; background: var(--code); padding: 1px 5px; border-radius: 4px; }
.code { position: relative; margin: 12px 0 16px; }
.code pre { margin: 0; padding: 14px 76px 14px 16px; background: var(--code); border: 1px solid var(--line); border-radius: 8px; overflow-x: auto; white-space: pre-wrap; }
.code pre code { padding: 0; background: none; }
.copy { position: absolute; top: 8px; right: 8px; font: 12px ui-sans-serif, system-ui, sans-serif; color: var(--muted); background: var(--panel);
  border: 1px solid var(--line); border-radius: 6px; padding: 3px 9px; cursor: pointer; opacity: .75; }
.copy:hover, .copy:focus-visible { opacity: 1; color: var(--ink); }
.copy.ok { color: var(--done); border-color: var(--done); opacity: 1; }
.meta { display: flex; flex-wrap: wrap; gap: 8px; margin: 4px 0 14px; }
.chip { font-size: 13.5px; border-radius: 6px; padding: 3px 10px; line-height: 1.5; }
.chip b { font-weight: 600; margin-right: 2px; }
.chip-when { background: var(--when); color: var(--when-ink); }
.chip-where { background: var(--where); color: var(--where-ink); }
.chip-who { background: var(--who); color: var(--who-ink); }
.chip code { background: transparent; padding: 0; }
.table-wrap { overflow-x: auto; margin: 12px 0 20px; }
table { border-collapse: collapse; width: 100%; font-size: 14.5px; }
th, td { text-align: left; vertical-align: top; padding: 8px 12px; border-bottom: 1px solid var(--line); }
th { font-weight: 600; border-bottom: 2px solid var(--line); }
td strong { color: var(--accent); }
.source-note { font-size: 13px; color: var(--muted); }
@media (max-width: 900px) {
  .layout { grid-template-columns: 1fr; }
  nav { position: static; height: auto; border-right: 0; border-bottom: 1px solid var(--line); }
  main { padding: 24px 20px 80px; }
}
@media print { header.bar, nav, .copy { display: none; } .layout { display: block; } }
</style>
</head>
<body>
<header class="bar">
  <strong>{{TITLE}}</strong>
  <div class="progress" role="progressbar" aria-label="Steps done"><i id="progress-fill"></i></div>
  <span id="progress-label"></span>
  <button type="button" id="reset">Reset ticks</button>
</header>
<div class="layout">
<nav aria-label="Contents"><ul>
{{NAV}}
</ul></nav>
<main>
<p class="source-note">Generated from <code>docs/PLAYBOOK.md</code>. Edit the markdown, then run <code>npm run playbook</code>. Ticks are saved in this browser only.</p>
{{BODY}}
</main>
</div>
<script>
(() => {
  const KEY = 'lexer-playbook:';
  const boxes = [...document.querySelectorAll('input[data-step]')];
  const fill = document.getElementById('progress-fill');
  const label = document.getElementById('progress-label');
  const paint = () => {
    let done = 0;
    for (const box of boxes) {
      box.closest('h3').classList.toggle('done', box.checked);
      document.querySelector('[data-nav="' + box.dataset.step + '"]')?.classList.toggle('done', box.checked);
      if (box.checked) done++;
    }
    fill.style.width = (boxes.length ? (100 * done) / boxes.length : 0) + '%';
    label.textContent = done + ' / ' + boxes.length + ' steps';
  };
  for (const box of boxes) {
    box.checked = localStorage.getItem(KEY + box.dataset.step) === '1';
    box.addEventListener('change', () => {
      if (box.checked) localStorage.setItem(KEY + box.dataset.step, '1');
      else localStorage.removeItem(KEY + box.dataset.step);
      paint();
    });
  }
  document.getElementById('reset').addEventListener('click', () => {
    for (const box of boxes) { box.checked = false; localStorage.removeItem(KEY + box.dataset.step); }
    paint();
  });
  for (const button of document.querySelectorAll('.copy')) {
    button.addEventListener('click', async () => {
      const text = button.nextElementSibling.textContent;
      try { await navigator.clipboard.writeText(text); } catch {
        const area = Object.assign(document.createElement('textarea'), { value: text });
        document.body.append(area); area.select(); document.execCommand('copy'); area.remove();
      }
      button.textContent = 'Copied'; button.classList.add('ok');
      setTimeout(() => { button.textContent = 'Copy'; button.classList.remove('ok'); }, 1400);
    });
  }
  paint();
})();
</script>
</body>
</html>
`;

{
  const html = build(readFileSync(SOURCE, 'utf8').replace(/\r\n/g, '\n'));
  if (process.argv.includes('--check')) {
    const current = existsSync(TARGET) ? readFileSync(TARGET, 'utf8').replace(/\r\n/g, '\n') : '';
    if (current !== html) {
      console.error('docs/playbook.html is out of date with docs/PLAYBOOK.md. Run: npm run playbook');
      process.exit(1);
    }
    console.log('docs/playbook.html is up to date.');
  } else {
    writeFileSync(TARGET, html);
    console.log('Wrote docs/playbook.html');
  }
}

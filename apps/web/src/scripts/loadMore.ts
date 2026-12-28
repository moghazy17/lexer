import { attachLoadMore } from './loadMoreCore.js';

const list = document.querySelector('[data-story-list]');
const link = document.querySelector<HTMLAnchorElement>('a[data-load-more]');
const status = document.querySelector('[data-load-status]');

if (list && link && status) {
  attachLoadMore({ list, link, status }, {
    fetchPage: href => fetch(href),
    parseHtml: html => new DOMParser().parseFromString(html, 'text/html'),
    navigate: href => location.assign(href),
  });
}

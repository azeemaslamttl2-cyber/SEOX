// Title and "can this article be finished?" rules for the Content Writer's final step.
//
// The AI path fills the title box by lifting the generated article's <h1> out of the body. When someone writes the
// article themselves (for example from the Mega Prompt while the AI provider is unavailable) and pastes it in, nothing
// fills the title, and Finish Article used to stay disabled until one was typed. These helpers let a pasted article
// finish and save exactly like a generated one, without changing the pasted text.

import { htmlToPlainText } from './writerNlp.js';

const MAX_TITLE = 120;

const clipAtWord = (text, max) => {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return (space > max * 0.6 ? cut.slice(0, space) : cut).trim();
};

const firstTagText = (html, tag) => {
  const match = new RegExp(String.raw`<${tag}\b[^>]*>([\s\S]*?)</${tag}>`, 'i').exec(html);
  return match ? htmlToPlainText(match[1]).replace(/[.\s]+$/, '').trim() : '';
};

/** Visible text length of the article body (tags, scripts and blank markup do not count). */
export function articlePlainText(html) {
  return htmlToPlainText(html).replace(/^[.\s]+$/, '');
}

/**
 * A title taken from the article itself: the first <h1>, else the first <h2>/<h3>, else the first line of text.
 * Returns '' when the content has none (the caller decides on a fallback).
 */
export function deriveTitleFromContent(html) {
  const source = String(html ?? '');
  for (const tag of ['h1', 'h2', 'h3']) {
    const text = firstTagText(source, tag);
    if (text) return clipAtWord(text, MAX_TITLE);
  }
  const firstBlock = /<(p|div|li)\b[^>]*>([\s\S]*?)<\/\1>/i.exec(source);
  const line = htmlToPlainText(firstBlock ? firstBlock[2] : source).split(/(?<=[.!?])\s+/)[0] || '';
  return clipAtWord(line.replace(/[.\s]+$/, '').trim(), MAX_TITLE);
}

/**
 * What Finish Article should use as the title: the one typed, else one taken from the content, else the keyword.
 * The keyword is only a last resort and only when there is actually an article to save.
 */
export function titleForFinish({ articleTitle = '', content = '', mainKeyword = '' } = {}) {
  const typed = String(articleTitle).trim();
  if (typed) return typed;
  if (!articlePlainText(content)) return '';
  return deriveTitleFromContent(content) || String(mainKeyword).trim();
}

/** An article can be finished when it has a title, or it has content a title can be derived for. */
export const canFinishArticle = (state) => Boolean(titleForFinish(state));

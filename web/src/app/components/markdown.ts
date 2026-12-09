import { Component, computed, inject, input } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import DOMPurify from 'dompurify';
import { marked } from 'marked';

// Links in rendered text leave the dashboard: they open in a new tab and get no access to it.
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A' && node.getAttribute('href')) {
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer');
  }
});

/** GitHub-flavored Markdown as HTML. Texts from GitHub carry HTML of their own, so DOMPurify cleans the result. */
export function renderMarkdown(text: string): string {
  return DOMPurify.sanitize(marked.parse(text, { async: false, gfm: true, breaks: true }));
}

/** A text of the agent or from GitHub, rendered from Markdown. */
@Component({
  selector: 'app-markdown',
  host: { class: 'md', '[innerHTML]': 'html()' },
  template: '',
})
export class Markdown {
  readonly text = input.required<string>();
  private readonly sanitizer = inject(DomSanitizer);
  // DOMPurify already cleaned it; Angular's own sanitizer would also strip harmless parts such as `target`.
  protected readonly html = computed(() => this.sanitizer.bypassSecurityTrustHtml(renderMarkdown(this.text())));
}

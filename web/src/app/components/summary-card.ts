import { Component, input } from '@angular/core';
import { Markdown } from './markdown';

/** What the agent wrote about the PR, in full. */
@Component({
  selector: 'app-summary-card',
  imports: [Markdown],
  host: { class: 'card' },
  template: `
    <div class="send-row">
      <h2>{{ title() }}</h2>
      <span class="row-time">by the agent</span>
    </div>
    <app-markdown [text]="text() || 'No summary yet.'" />
  `,
  styles: `
    :host {
      display: block;
    }
  `,
})
export class SummaryCard {
  readonly title = input.required<string>();
  readonly text = input.required<string | null>();
}

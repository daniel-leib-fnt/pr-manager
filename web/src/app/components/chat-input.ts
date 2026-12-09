import { Component, input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { Draft } from '../pr-view';

/**
 * The one field for the agent, on every tab: a question or an instruction goes into the chat, which turns what we
 * agree on into a card. The text lives in the page's draft, so it survives a tab switch and a reload.
 */
@Component({
  selector: 'app-chat-input',
  imports: [FormsModule],
  host: { class: 'card panel' },
  template: `
    <h2>Chat with the agent</h2>
    @if (closed()) {
      <p class="muted small">A closed PR has no chat.</p>
    } @else {
      <textarea
        rows="3"
        aria-label="Message"
        placeholder="Ask about this PR or say what the agent should do"
        [(ngModel)]="draft().message"
        (ngModelChange)="changed.emit()"
        (keydown.control.enter)="submit()"
        (keydown.meta.enter)="submit()"
      ></textarea>
      <div class="send-row">
        <span>
          <span class="kbd">Ctrl</span>
          +
          <span class="kbd">Enter</span>
          sends
        </span>
        <button (click)="submit()" [disabled]="!draft().message.trim() || busy()">Send</button>
      </div>
    }
  `,
})
export class ChatInput {
  readonly draft = input.required<Draft>();
  readonly busy = input.required<boolean>();
  readonly closed = input.required<boolean>();
  /** The draft changed in place and has to be kept. */
  readonly changed = output<void>();
  readonly send = output<void>();

  protected submit() {
    if (this.draft().message.trim() && !this.busy()) this.send.emit();
  }
}

import { Component, input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { Draft } from '../pr-view';

/**
 * The one field for the agent: a question or an instruction goes into the chat, which turns what we agree on into a
 * card. In the side column of every tab but Chat; `docked` below the chat's messages on the Chat tab. The text lives
 * in the page's draft, so it survives a tab switch and a reload.
 */
@Component({
  selector: 'app-chat-input',
  imports: [FormsModule],
  host: { '[class]': "docked() ? 'composer' : 'card panel'" },
  template: `
    @if (!docked()) {
      <h2>Chat with the agent</h2>
    }
    @if (closed()) {
      <p class="muted small">A closed PR has no chat.</p>
    } @else {
      <div class="box">
        <textarea
          [rows]="docked() ? 2 : 3"
          aria-label="Message"
          placeholder="Ask about this PR or say what the agent should do"
          [(ngModel)]="draft().message"
          (ngModelChange)="changed.emit()"
          (keydown.enter)="enter($event)"
        ></textarea>
        <div class="send-row">
          @if (running()) {
            <span>The chat is answering…</span>
          } @else {
            <span>
              <span class="kbd">Enter</span>
              sends,
              <span class="kbd">Shift</span>
              +
              <span class="kbd">Enter</span>
              starts a new line
            </span>
          }
          <span class="buttons">
            @if (running()) {
              <button class="small" (click)="stop.emit()">Stop</button>
            }
            <button [class.small]="docked()" [class.primary]="docked()" (click)="submit()" [disabled]="!canSend()">Send</button>
          </span>
        </div>
      </div>
    }
  `,
  styles: `
    .buttons {
      display: flex;
      gap: 8px;
    }
    :host(.composer) {
      display: block;
      position: sticky;
      bottom: 0;
      padding: 12px 0 20px;
      background: var(--bg);
    }
    :host(.composer) .box {
      border: 1px solid var(--border-strong);
      border-radius: var(--radius);
      background: var(--surface);
      box-shadow: var(--shadow);
    }
    :host(.composer) .box:focus-within {
      border-color: var(--focus);
    }
    :host(.composer) textarea {
      display: block;
      padding: 12px 14px 4px;
      border: 0;
      border-radius: var(--radius) var(--radius) 0 0;
      background: transparent;
      resize: none;
    }
    :host(.composer) textarea:focus-visible {
      outline: none;
    }
    :host(.composer) .send-row {
      padding: 8px 10px 10px 14px;
      font-size: 12.5px;
    }
    :host(.panel) .send-row {
      margin-top: 12px;
    }
  `,
})
export class ChatInput {
  readonly draft = input.required<Draft>();
  readonly busy = input.required<boolean>();
  readonly closed = input.required<boolean>();
  /** Below the chat's messages instead of in the side column. */
  readonly docked = input(false);
  /** A chat turn runs: sending waits for it, and it can be stopped from here. */
  readonly running = input(false);
  /** The draft changed in place and has to be kept. */
  readonly changed = output<void>();
  readonly send = output<void>();
  readonly stop = output<void>();

  protected canSend() {
    return !!this.draft().message.trim() && !this.busy() && !this.running();
  }

  /** Enter alone sends; with Shift it breaks the line, and while an input method composes a word it confirms that. */
  protected enter(e: Event) {
    if ((e as KeyboardEvent).isComposing) return;
    e.preventDefault();
    this.submit();
  }

  protected submit() {
    if (this.canSend()) this.send.emit();
  }
}

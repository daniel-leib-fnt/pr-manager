import { Component, DestroyRef, computed, effect, inject, input, output, signal } from '@angular/core';
import { Api, type ChatCard, type ChatMessage } from './api';
import { Markdown } from './components/markdown';
import type { ActionRequest } from './pr-view';
import { type Entry, toEntry } from './transcript';

const CARD_STATE: Record<string, string> = { applied: 'Accepted', discarded: 'Discarded', stale: 'Out of date' };

/**
 * The Chat tab: my chat about the PR, with the turn that runs shown live, and the cards of what we agreed on.
 * Messages are sent from the chat field of the page; accepting a card changes the open decisions, sends the
 * instruction to the agent and ends the chat.
 */
@Component({
  selector: 'app-chat',
  imports: [Markdown],
  host: { class: 'card' },
  template: `
    <div class="send-row">
      <h2>Chat</h2>
      <span class="actions">
        @if (running()) {
          <button class="small" (click)="action.emit({ name: 'chat-stop' })">Stop</button>
        }
        @if (messages().length) {
          <button class="small" (click)="action.emit({ name: 'chat-end', confirm: 'End the chat? Its messages and cards are deleted.' })">
            End chat
          </button>
        }
      </span>
    </div>
    @if (!messages().length && !running()) {
      <p class="muted">
        Ask about this PR in the chat field. The chat reads the code and the current comments, but changes nothing. Once we agree, it shows
        a card: accepting it changes the open decisions and sends the instruction to the agent, which takes it up when it is next in line.
      </p>
    }
    <div class="messages">
      @for (m of messages(); track m.id) {
        @if (cardOf(m); as c) {
          <div class="agreement" [class.open]="m.card_state === 'open'">
            <div class="card-head">
              <strong>Agreement</strong>
              @if (m.card_state !== 'open') {
                <span class="tag small">{{ cardState(m) }}</span>
              }
            </div>
            <div class="part">
              <span class="muted small">Instruction to the agent</span>
              <app-markdown [text]="c.instruction" />
            </div>
            @for (i of c.items; track $index) {
              <div class="part">
                <span class="muted small">{{ i.label }}</span>
                <app-markdown [text]="i.text" />
              </div>
            }
            @if (m.card_state === 'open') {
              <div class="decide">
                <button class="primary" [disabled]="busy() || running()" (click)="action.emit({ name: 'chat-accept', body: { id: m.id } })">
                  Accept
                </button>
                <button [disabled]="busy()" (click)="action.emit({ name: 'chat-discard', body: { id: m.id } })">Discard</button>
              </div>
            }
          </div>
        } @else {
          <div class="msg" [class]="m.author">
            <app-markdown [text]="m.text" />
          </div>
        }
      }
      @if (running()) {
        <div class="msg agent live">
          @for (e of live(); track $index) {
            @for (b of e.blocks; track $index) {
              @if (b.kind === 'text' && e.role === 'assistant') {
                <app-markdown [text]="b.text" />
              } @else if (b.kind === 'tool') {
                <div class="tool">▸ {{ b.title }}</div>
              }
            }
          }
          <span class="muted small">The chat is answering…</span>
        </div>
      }
    </div>
  `,
  styles: `
    :host {
      display: block;
    }
    .actions {
      display: flex;
      gap: 8px;
    }
    .messages {
      display: flex;
      flex-direction: column;
      gap: 10px;
      margin-top: 12px;
    }
    .msg {
      max-width: 85%;
      padding: 8px 12px;
      border-radius: var(--radius);
    }
    .msg.me {
      align-self: flex-end;
      background: var(--mine-bg);
    }
    .msg.agent {
      align-self: flex-start;
      background: var(--surface-alt);
    }
    .msg.daemon {
      align-self: center;
      color: var(--muted);
      font-size: 12px;
    }
    .tool {
      font-family: var(--mono);
      font-size: 12px;
      color: var(--muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .agreement {
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding: 12px;
      border: 1px solid var(--border);
      border-radius: var(--radius);
    }
    .agreement.open {
      border-color: var(--primary-200);
      box-shadow: inset 3px 0 0 var(--primary-500);
    }
    .part {
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .decide {
      display: flex;
      gap: 8px;
    }
  `,
})
export class ChatTab {
  private readonly api = inject(Api);
  readonly prId = input.required<number>();
  readonly busy = input.required<boolean>();
  readonly action = output<ActionRequest>();

  protected readonly messages = signal<ChatMessage[]>([]);
  protected readonly running = signal(false);
  /** What the running turn did so far, as the SDK streams it. */
  protected readonly live = signal<Entry[]>([]);
  private readonly cards = computed(() => new Map(this.messages().map((m) => [m.id, m.card ? (JSON.parse(m.card) as ChatCard) : null])));

  constructor() {
    effect(() => {
      const id = this.prId();
      this.api.version();
      void this.api.chat(id).then((c) => {
        if (id !== this.prId()) return;
        this.messages.set(c.messages);
        this.running.set(c.running);
        if (!c.running) this.live.set([]);
      });
    });
    const sub = this.api.events.subscribe((e) => {
      if (e.type !== 'chat' || e.prId !== this.prId()) return;
      if (e.running !== undefined) {
        this.running.set(e.running);
        if (e.running) this.live.set([]);
      }
      const entry = e.message ? toEntry(e.message) : null;
      if (entry) this.live.update((list) => [...list, entry]);
    });
    inject(DestroyRef).onDestroy(() => sub.unsubscribe());
  }

  protected cardOf(m: ChatMessage) {
    return this.cards().get(m.id) ?? null;
  }

  protected cardState(m: ChatMessage) {
    return CARD_STATE[m.card_state ?? ''] ?? '';
  }
}

import { Component, DestroyRef, computed, effect, inject, input, output, signal } from '@angular/core';
import { Api, type ChatActivity, type ChatCard, type ChatLive, type ChatMessage } from './api';
import { ChatActivityView } from './chat-activity';
import { ChatInput } from './components/chat-input';
import { Markdown } from './components/markdown';
import type { ActionRequest, Draft } from './pr-view';

const CARD_STATE: Record<string, string> = { applied: 'Accepted', discarded: 'Discarded', stale: 'Out of date' };

/**
 * The Chat tab: my chat about the PR, with the turn that runs shown live, the cards of what we agreed on, and the
 * chat field below. Accepting a card changes the open decisions, sends the instruction to the agent and ends the chat.
 */
@Component({
  selector: 'app-chat',
  imports: [ChatActivityView, ChatInput, Markdown],
  template: `
    <div class="head">
      <h2>Chat</h2>
      @if (messages().length) {
        <button class="small" (click)="action.emit({ name: 'chat-end', confirm: 'End the chat? Its messages and cards are deleted.' })">
          End chat
        </button>
      }
    </div>
    @if (!messages().length && !live()) {
      <p class="muted">
        Ask about this PR in the field below. The chat reads the code and the current comments, but changes nothing. Once we agree, it shows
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
                <button class="primary" [disabled]="busy() || !!live()" (click)="action.emit({ name: 'chat-accept', body: { id: m.id } })">
                  Accept
                </button>
                <button [disabled]="busy()" (click)="action.emit({ name: 'chat-discard', body: { id: m.id } })">Discard</button>
              </div>
            }
          </div>
        } @else if (m.author === 'agent') {
          <div class="answer">
            @if (activityOf(m); as a) {
              <app-chat-activity [activity]="a" />
            }
            @if (m.text) {
              <app-markdown class="text" [text]="m.text" />
            }
          </div>
        } @else {
          <div class="msg" [class]="m.author">
            <app-markdown [text]="m.text" />
          </div>
        }
      }
      @if (live(); as l) {
        <div class="answer" aria-live="polite">
          <app-chat-activity [activity]="l.activity" />
          @if (l.text) {
            <app-markdown class="text" [text]="l.text" />
          }
        </div>
      }
    </div>
    <app-chat-input
      [docked]="true"
      [draft]="draft()"
      [busy]="busy()"
      [closed]="closed()"
      [running]="!!live()"
      (changed)="changed.emit()"
      (send)="send.emit()"
      (stop)="action.emit({ name: 'chat-stop' })"
    />
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: 12px;
      width: 100%;
      max-width: 880px;
      align-self: center;
    }
    .head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .messages {
      display: flex;
      flex-direction: column;
      gap: 16px;
    }
    .msg {
      max-width: 80%;
      padding: 8px 12px;
      border-radius: var(--radius);
    }
    .msg.me {
      align-self: flex-end;
      background: var(--mine-bg);
    }
    .answer {
      display: flex;
      flex-direction: column;
      gap: 10px;
      min-width: 0;
    }
    .answer .text {
      max-width: 80%;
      padding: 0 2px;
    }
    .msg.daemon {
      align-self: center;
      color: var(--muted);
      font-size: 12px;
    }
    .agreement {
      display: flex;
      flex-direction: column;
      gap: 12px;
      padding: 12px 14px;
      border: 1px solid var(--border);
      border-radius: var(--radius);
      background: var(--surface);
    }
    .agreement.open {
      border-color: var(--primary-200);
    }
    .card-head {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .agreement.open .card-head {
      margin: -12px -14px 0;
      padding: 10px 14px;
      border-bottom: 1px solid var(--primary-100);
      border-radius: var(--radius) var(--radius) 0 0;
      background: var(--mine-bg);
      color: var(--mine);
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
  readonly draft = input.required<Draft>();
  readonly closed = input.required<boolean>();
  readonly action = output<ActionRequest>();
  /** The draft changed in place and has to be kept. */
  readonly changed = output<void>();
  readonly send = output<void>();

  protected readonly messages = signal<ChatMessage[]>([]);
  /** The turn that runs, as the daemon reports it after each of its messages. */
  protected readonly live = signal<ChatLive | null>(null);
  private readonly cards = computed(() => new Map(this.messages().map((m) => [m.id, m.card ? (JSON.parse(m.card) as ChatCard) : null])));
  private readonly activities = computed(
    () => new Map(this.messages().map((m) => [m.id, m.activity ? (JSON.parse(m.activity) as ChatActivity) : null])),
  );

  constructor() {
    effect(() => {
      const id = this.prId();
      this.api.version();
      void this.api.chat(id).then((c) => {
        if (id !== this.prId()) return;
        // Messages and the running turn come together, so a finished turn turns into its answer without a gap.
        this.messages.set(c.messages);
        this.live.set(c.live);
      });
    });
    const sub = this.api.events.subscribe((e) => {
      if (e.type === 'chat' && e.prId === this.prId() && e.live) this.live.set(e.live);
    });
    inject(DestroyRef).onDestroy(() => sub.unsubscribe());
  }

  protected cardOf(m: ChatMessage) {
    return this.cards().get(m.id) ?? null;
  }

  protected activityOf(m: ChatMessage) {
    return this.activities().get(m.id) ?? null;
  }

  protected cardState(m: ChatMessage) {
    return CARD_STATE[m.card_state ?? ''] ?? '';
  }
}

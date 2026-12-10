import { Component, computed, effect, input, signal } from '@angular/core';
import type { ChatActivity, ChatStep } from './api';
import { plural } from './pr-view';

/** Steps a running turn shows before the earlier ones fold away. */
const RECENT = 3;

const times = (n: number) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);

/** "Read 3 files, searched once, ran 1 command": what a finished turn did, by kind of tool. */
function summary(steps: ChatStep[]): string {
  const count = (tools: string[]) => steps.filter((s) => tools.includes(s.tool)).length;
  const files = new Set(steps.filter((s) => s.tool === 'Read').map((s) => s.target)).size;
  const searches = count(['Grep', 'Glob']);
  const commands = count(['Bash']);
  const pages = count(['WebFetch', 'WebSearch']);
  const other = steps.length - count(['Read', 'Grep', 'Glob', 'Bash', 'WebFetch', 'WebSearch']);
  const text = [
    files && `read ${plural(files, 'file')}`,
    searches && `searched ${times(searches)}`,
    commands && `ran ${plural(commands, 'command')}`,
    pages && `looked up ${plural(pages, 'page')}`,
    other && plural(other, 'other step'),
  ]
    .filter(Boolean)
    .join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function duration(ms: number, clock: boolean): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (clock) return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

/**
 * The tool calls of one chat turn as one group: while the turn runs, the latest steps with their state and a
 * clock; once it ended, a single line that opens the full list.
 */
@Component({
  selector: 'app-chat-activity',
  template: `
    <div class="group" [class.working]="live()">
      <button class="head" [attr.aria-expanded]="open()" (click)="open.set(!open())">
        @if (live()) {
          <svg class="spin" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="8" cy="8" r="6" fill="none" class="track" stroke-width="2" />
            <path d="M8 2a6 6 0 0 1 6 6" fill="none" class="arc" stroke-width="2" stroke-linecap="round" />
          </svg>
          <span class="title">Working</span>
          <span class="muted">{{ steps().length ? plural(steps().length, 'step') + ' · ' : '' }}{{ elapsed() }}</span>
          <span class="spacer"></span>
          @if (hidden()) {
            <span class="muted">{{ open() ? 'Show fewer' : 'Show all steps' }}</span>
          }
        } @else {
          <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3.5 8.5l3 3 6-7" fill="none" class="ok" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          <span>{{ summary() }} · {{ elapsed() }}{{ failed() ? ' · ' + failed() + ' failed' : '' }}</span>
        }
        @if (!live() || hidden()) {
          <svg class="chevron" [class.up]="open()" width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        }
      </button>
      @if (shown().length) {
        <ol class="steps">
          @if (live() && hidden() && !open()) {
            <li class="muted">{{ plural(hidden(), 'earlier step') }}</li>
          }
          @for (s of shown(); track s.id) {
            <li class="step" [class]="s.state">
              @switch (s.state) {
                @case ('running') {
                  <svg class="spin" width="14" height="14" viewBox="0 0 16 16" aria-label="Running">
                    <circle cx="8" cy="8" r="5.5" fill="none" class="track" stroke-width="1.8" />
                    <path d="M8 2.5a5.5 5.5 0 0 1 5.5 5.5" fill="none" class="arc" stroke-width="1.8" stroke-linecap="round" />
                  </svg>
                }
                @case ('failed') {
                  <svg width="14" height="14" viewBox="0 0 16 16" aria-label="Failed">
                    <path d="M4.5 4.5l7 7m0-7l-7 7" fill="none" class="bad" stroke-width="1.8" stroke-linecap="round" />
                  </svg>
                }
                @default {
                  <svg width="14" height="14" viewBox="0 0 16 16" aria-label="Done">
                    <path d="M3.5 8.5l3 3 6-7" fill="none" class="ok" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
                  </svg>
                }
              }
              <span class="tool">{{ s.tool }}</span>
              <span class="target">{{ s.target }}</span>
            </li>
          }
        </ol>
      }
    </div>
  `,
  styles: `
    :host {
      display: block;
    }
    .group {
      display: inline-flex;
      flex-direction: column;
      max-width: 100%;
      border: 1px solid var(--hover);
      border-radius: var(--radius);
      background: var(--surface);
    }
    /* Not "live": that global class of the top bar centers its items. */
    .group.working {
      display: flex;
      border-color: var(--border);
    }
    .head {
      height: auto;
      justify-content: flex-start;
      gap: 8px;
      padding: 6px 10px;
      border: 0;
      border-radius: var(--radius);
      background: transparent;
      font-weight: 400;
      font-size: 12.5px;
      color: var(--muted);
      text-align: left;
      white-space: normal;
    }
    .working .head {
      gap: 10px;
      padding: 10px 12px;
      font-size: 13px;
    }
    .title {
      font-weight: 500;
      font-size: 14px;
      color: var(--text-strong);
    }
    .spacer {
      flex: 1;
    }
    .chevron.up {
      transform: rotate(180deg);
    }
    .steps {
      list-style: none;
      margin: 0;
      padding: 6px 12px 8px 32px;
      border-top: 1px solid var(--hover);
      display: flex;
      flex-direction: column;
      gap: 2px;
      font-size: 12.5px;
      line-height: 20px;
    }
    .working .steps {
      padding-left: 38px;
    }
    .step {
      display: flex;
      align-items: flex-start;
      gap: 8px;
      min-width: 0;
    }
    .step svg {
      flex: none;
      margin-top: 3px;
    }
    .tool {
      flex: none;
      font-weight: 500;
      color: var(--text);
    }
    .target {
      min-width: 0;
      overflow-wrap: anywhere;
      font-family: var(--mono);
      font-size: 12px;
      color: var(--muted);
    }
    .running .target {
      color: var(--text);
    }
    .track {
      stroke: var(--border);
    }
    .arc {
      stroke: var(--primary-500);
    }
    .ok {
      stroke: var(--ok);
    }
    .bad {
      stroke: var(--bad);
    }
    .spin {
      flex: none;
      animation: spin 0.9s linear infinite;
    }
    @keyframes spin {
      to {
        transform: rotate(360deg);
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .spin {
        animation: none;
      }
    }
  `,
})
export class ChatActivityView {
  readonly activity = input.required<ChatActivity>();
  protected readonly plural = plural;
  /** The full list: opened by me, closed by default. */
  protected readonly open = signal(false);
  private readonly now = signal(Date.now());

  protected readonly live = computed(() => this.activity().ended_at === null);
  protected readonly steps = computed(() => this.activity().steps);
  /** Steps of a running turn folded away until I open the list. */
  protected readonly hidden = computed(() => (this.live() ? Math.max(0, this.steps().length - RECENT) : 0));
  protected readonly shown = computed(() => {
    if (this.open()) return this.steps();
    return this.live() ? this.steps().slice(-RECENT) : [];
  });
  protected readonly summary = computed(() => summary(this.steps()));
  protected readonly failed = computed(() => this.steps().filter((s) => s.state === 'failed').length);
  protected readonly elapsed = computed(() => {
    const a = this.activity();
    const end = a.ended_at ? Date.parse(a.ended_at) : this.now();
    return duration(end - Date.parse(a.started_at), !a.ended_at);
  });

  constructor() {
    // The clock of a running turn ticks; a finished one needs no timer.
    effect((onCleanup) => {
      if (!this.live()) return;
      const timer = setInterval(() => this.now.set(Date.now()), 1000);
      onCleanup(() => clearInterval(timer));
    });
  }
}

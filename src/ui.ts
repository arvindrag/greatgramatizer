import { App, ItemView, MarkdownRenderer, Notice, WorkspaceLeaf } from "obsidian";
import type GramatizerPlugin from "../main";
import type { ToolExecutionEvent } from "./engine";

export const GRAMATIZER_VIEW_TYPE = "gramatizer-view";

// ─── Panel View ───────────────────────────────────────────────────────────────

export class GramatizerView extends ItemView {
  private plugin: GramatizerPlugin;
  private historyEl!: HTMLElement;
  private inputEl!: HTMLTextAreaElement;
  private spinnerEl!: HTMLElement;
  private pendingChoiceResolvers: Array<(answer: string | null) => void> = [];

  constructor(leaf: WorkspaceLeaf, plugin: GramatizerPlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType(): string {
    return GRAMATIZER_VIEW_TYPE;
  }

  getDisplayText(): string {
    return "Gramatizer";
  }

  getIcon(): string {
    return "pencil";
  }

  async onOpen(): Promise<void> {
    const container = this.containerEl.children[1] as HTMLElement;
    container.empty();
    container.addClass("gramatizer-container");

    this.historyEl = container.createDiv({ cls: "gramatizer-history" });

    // Spinner is parented under historyEl when shown so it sits below the
    // last message and scrolls with the conversation. U+270E (LOWER RIGHT
    // PENCIL) is monochrome by default so CSS color applies.
    this.spinnerEl = createDiv({ cls: "gramatizer-spinner-row" });
    this.spinnerEl.createSpan({ cls: "gramatizer-spinner", text: "✎" });

    const inputArea = container.createDiv({ cls: "gramatizer-input-area" });

    const toolbar = inputArea.createDiv({ cls: "gramatizer-toolbar" });
    const clearBtn = toolbar.createEl("button", {
      cls: "gramatizer-clear-btn",
      text: "Clear",
      attr: { "aria-label": "Clear conversation" },
    });
    clearBtn.addEventListener("click", () => this.clearConversation());

    this.inputEl = inputArea.createEl("textarea", {
      cls: "gramatizer-input",
      attr: {
        placeholder: "Ask Gramatizer… (Enter to send, Shift+Enter for newline)",
        rows: "3",
      },
    });

    this.inputEl.addEventListener("keydown", async (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        await this.handleSubmit();
      }
    });

    // Auto-resize textarea as user types
    this.inputEl.addEventListener("input", () => {
      this.inputEl.style.height = "auto";
      this.inputEl.style.height = Math.min(this.inputEl.scrollHeight, 200) + "px";
    });
  }

  async onClose(): Promise<void> {
    // Nothing to clean up
  }

  // ─── Submit handler ─────────────────────────────────────────────────────────

  private async handleSubmit(): Promise<void> {
    const message = this.inputEl.value.trim();
    if (!message) return;

    this.inputEl.value = "";
    this.inputEl.style.height = "auto";
    this.inputEl.disabled = true;
    this.showSpinner();

    try {
      await this.appendMessage("user", message);

      interface ResponseSlot {
        responseEl: HTMLElement;
        contentEl: HTMLElement;
        toolLogEl: HTMLElement;
        toolLogItems: Map<string, HTMLElement>;
        toolCallCount: number;
        streamBuffer: string;
      }

      let slot: ResponseSlot | null = null;

      const ensureSlot = (): ResponseSlot => {
        if (slot) return slot;
        const responseEl = this.historyEl.createDiv({
          cls: "gramatizer-message gramatizer-message-assistant gramatizer-message-streaming",
        });
        const contentEl = responseEl.createDiv({ cls: "gramatizer-message-content" });
        const toolLogEl = this.createToolLogContainer(responseEl);
        slot = {
          responseEl,
          contentEl,
          toolLogEl,
          toolLogItems: new Map(),
          toolCallCount: 0,
          streamBuffer: "",
        };
        return slot;
      };

      // Close out the current slot so the next streamed chunk / tool event
      // creates a fresh response bubble after whatever was just appended
      // (e.g. a choice card) — keeps new content below interactive widgets.
      const rotateSlot = () => {
        if (!slot) return;
        slot.responseEl.removeClass("gramatizer-message-streaming");
        if (slot.toolCallCount === 0) {
          slot.toolLogEl.addClass("gramatizer-tools-log-hidden");
        }
        slot = null;
      };

      await this.plugin.engine.ask(message, {
        askChoice: async (question, choices) => {
          rotateSlot();
          this.hideSpinner();
          try {
            return await this.askChoice(question, choices);
          } finally {
            this.showSpinner();
          }
        },
        onChunk: (chunk) => {
          const s = ensureSlot();
          s.streamBuffer += chunk;
          // Show raw text while streaming
          s.contentEl.textContent = s.streamBuffer;
          this.scrollToBottom();
        },

        onComplete: async (fullText) => {
          const s = ensureSlot();
          s.responseEl.removeClass("gramatizer-message-streaming");
          s.contentEl.empty();

          await MarkdownRenderer.render(
            this.app,
            fullText,
            s.contentEl,
            "",
            this
          );

          if (s.toolCallCount === 0) {
            s.toolLogEl.addClass("gramatizer-tools-log-hidden");
          }

          slot = null;
          this.scrollToBottom();
        },

        onToolEvent: (event: ToolExecutionEvent) => {
          const s = ensureSlot();
          s.toolCallCount += event.stage === "requested" ? 1 : 0;
          this.renderToolEvent(s.toolLogEl, s.toolLogItems, event);
          this.scrollToBottom();
        },

        onError: (err) => {
          const s = ensureSlot();
          s.responseEl.removeClass("gramatizer-message-streaming");
          s.contentEl.empty();
          s.contentEl.addClass("gramatizer-error");
          s.contentEl.textContent = err.message;
          new Notice(`Gramatizer: ${err.message}`);
          slot = null;
          this.scrollToBottom();
        },
      });
    } finally {
      this.hideSpinner();
      this.inputEl.disabled = false;
      this.inputEl.focus();
    }
  }

  // ─── Helpers ────────────────────────────────────────────────────────────────

  private showSpinner(): void {
    // appendChild moves the existing node to the end if already attached,
    // so subsequent calls keep it pinned below the latest message.
    this.historyEl.appendChild(this.spinnerEl);
    this.scrollToBottom();
  }

  private hideSpinner(): void {
    this.spinnerEl.remove();
  }

  private isSpinnerVisible(): boolean {
    return this.spinnerEl.parentElement === this.historyEl;
  }

  private clearConversation(): void {
    this.plugin.engine.clearHistory();
    for (const resolve of this.pendingChoiceResolvers.splice(0)) {
      resolve(null);
    }
    this.historyEl.empty();
    this.inputEl.disabled = false;
    this.inputEl.focus();
  }

  private askChoice(question: string, choices: string[]): Promise<string | null> {
    return new Promise((resolve) => {
      const cardEl = this.historyEl.createDiv({ cls: "gramatizer-choice-card" });
      cardEl.createDiv({
        cls: "gramatizer-choice-question",
        text: question,
      });
      const optionsEl = cardEl.createDiv({ cls: "gramatizer-choice-options" });

      const buttons: HTMLButtonElement[] = [];
      let settled = false;

      const customRow = cardEl.createDiv({ cls: "gramatizer-choice-custom" });
      const customInput = customRow.createEl("input", {
        cls: "gramatizer-choice-custom-input",
        type: "text",
        attr: { placeholder: "Or type something else…" },
      });
      const customSendBtn = customRow.createEl("button", {
        cls: "gramatizer-choice-custom-send",
        text: "Send",
      });

      const settle = (
        answer: string | null,
        selectedBtn: HTMLButtonElement | null,
        viaCustom: boolean
      ) => {
        if (settled) return;
        settled = true;
        const idx = this.pendingChoiceResolvers.indexOf(resolveOnce);
        if (idx >= 0) this.pendingChoiceResolvers.splice(idx, 1);
        for (const b of buttons) {
          b.disabled = true;
          if (b !== selectedBtn) b.addClass("gramatizer-choice-btn-dimmed");
        }
        selectedBtn?.addClass("gramatizer-choice-btn-selected");
        customInput.disabled = true;
        customSendBtn.disabled = true;
        if (viaCustom) {
          customRow.addClass("gramatizer-choice-custom-selected");
        } else {
          customRow.addClass("gramatizer-choice-custom-dimmed");
        }
        resolve(answer);
      };

      const resolveOnce = (answer: string | null) => settle(answer, null, false);
      this.pendingChoiceResolvers.push(resolveOnce);

      for (const choice of choices) {
        const btn = optionsEl.createEl("button", {
          cls: "gramatizer-choice-btn",
          text: choice,
        });
        btn.addEventListener("click", () => settle(choice, btn, false));
        buttons.push(btn);
      }

      const submitCustom = () => {
        const value = customInput.value.trim();
        if (!value) return;
        settle(value, null, true);
      };

      customInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          submitCustom();
        }
      });
      customSendBtn.addEventListener("click", submitCustom);

      this.scrollToBottom();
    });
  }

  private async appendMessage(role: "user" | "assistant", text: string): Promise<void> {
    const msgEl = this.historyEl.createDiv({
      cls: `gramatizer-message gramatizer-message-${role}`,
    });
    const contentEl = msgEl.createDiv({ cls: "gramatizer-message-content" });
    await MarkdownRenderer.render(this.app, text, contentEl, "", this);
    this.scrollToBottom();
  }

  private scrollToBottom(): void {
    // If the spinner is in the conversation, keep it pinned below any
    // content that was just appended.
    if (this.isSpinnerVisible()) {
      this.historyEl.appendChild(this.spinnerEl);
    }
    this.historyEl.scrollTop = this.historyEl.scrollHeight;
  }

  private createToolLogContainer(parent: HTMLElement): HTMLElement {
    const detailsEl = parent.createEl("details", {
      cls: "gramatizer-tools-log gramatizer-tools-log-hidden",
    });

    detailsEl.createEl("summary", {
      text: "Tool logs",
      cls: "gramatizer-tools-log-summary",
    });

    detailsEl.createDiv({ cls: "gramatizer-tools-log-list" });
    return detailsEl;
  }

  private renderToolEvent(
    detailsEl: HTMLElement,
    itemMap: Map<string, HTMLElement>,
    event: ToolExecutionEvent
  ): void {
    detailsEl.removeClass("gramatizer-tools-log-hidden");

    const summaryEl = detailsEl.querySelector(".gramatizer-tools-log-summary") as HTMLElement | null;
    if (summaryEl) {
      summaryEl.textContent = `Tool logs (${itemMap.size + (event.stage === "requested" && !itemMap.has(event.toolCallId) ? 1 : 0)})`;
    }

    const listEl = detailsEl.querySelector(".gramatizer-tools-log-list") as HTMLElement | null;
    if (!listEl) return;

    if (event.stage === "requested") {
      const itemEl = listEl.createDiv({ cls: "gramatizer-tools-log-item" });
      itemEl.createEl("div", {
        cls: "gramatizer-tools-log-item-title",
        text: `${event.toolName} (${event.toolCallId})`,
      });
      itemEl.createEl("pre", {
        cls: "gramatizer-tools-log-item-args",
        text: event.argumentsText,
      });
      itemEl.createEl("div", {
        cls: "gramatizer-tools-log-item-status",
        text: "Running...",
      });

      itemMap.set(event.toolCallId, itemEl);
      return;
    }

    const existing = itemMap.get(event.toolCallId);
    if (!existing) return;

    const statusEl = existing.querySelector(".gramatizer-tools-log-item-status") as HTMLElement | null;
    if (statusEl) statusEl.textContent = "Completed";

    existing.addClass("gramatizer-tools-log-item-complete");
    existing.createEl("pre", {
      cls: "gramatizer-tools-log-item-result",
      text: event.resultText ?? "",
    });
  }
}

// ─── UI manager ──────────────────────────────────────────────────────────────

export class GramatizerUI {
  private app: App;
  private plugin: GramatizerPlugin;
  private ribbonIconEl: HTMLElement | null = null;

  constructor(app: App, plugin: GramatizerPlugin) {
    this.app = app;
    this.plugin = plugin;
  }

  initialize(): void {
    this.plugin.registerView(
      GRAMATIZER_VIEW_TYPE,
      (leaf) => new GramatizerView(leaf, this.plugin)
    );

    this.ribbonIconEl = this.plugin.addRibbonIcon("pencil", "Gramatizer", async () => {
      new Notice("Opening Gramatizer...");
      await this.openPanel();
    });
  }

  async openPanel(): Promise<void> {
    const { workspace } = this.app;
    const existing = workspace.getLeavesOfType(GRAMATIZER_VIEW_TYPE);

    if (existing.length > 0) {
      workspace.revealLeaf(existing[0]);
      return;
    }

    const leaf = workspace.getRightLeaf(false);
    if (!leaf) return;

    await leaf.setViewState({ type: GRAMATIZER_VIEW_TYPE, active: true });
    workspace.revealLeaf(leaf);
  }

  destroy(): void {
    this.ribbonIconEl?.remove();
    this.ribbonIconEl = null;
    this.app.workspace.detachLeavesOfType(GRAMATIZER_VIEW_TYPE);
  }
}

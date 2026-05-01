import { App, ItemView, MarkdownRenderer, Modal, Notice, WorkspaceLeaf } from "obsidian";
import type GramatizerPlugin from "../main";
import type { ToolExecutionEvent } from "./engine";

export const GRAMATIZER_VIEW_TYPE = "gramatizer-view";

// ─── Question Modal ───────────────────────────────────────────────────────────

export class QuestionModal extends Modal {
  private question: string;
  private onAnswer: (answer: string) => void;

  constructor(app: App, question: string, onAnswer: (answer: string) => void) {
    super(app);
    this.question = question;
    this.onAnswer = onAnswer;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.createEl("h3", { text: "Gramatizer" });
    contentEl.createEl("p", { text: this.question });

    const input = contentEl.createEl("input", {
      type: "text",
      cls: "gramatizer-modal-input",
      attr: { style: "width:100%;margin-bottom:10px;" },
    });

    const submit = () => {
      this.onAnswer(input.value);
      this.close();
    };

    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") submit();
    });

    const btn = contentEl.createEl("button", { text: "Submit" });
    btn.addEventListener("click", submit);
    setTimeout(() => input.focus(), 50);
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

// ─── Panel View ───────────────────────────────────────────────────────────────

export class GramatizerView extends ItemView {
  private plugin: GramatizerPlugin;
  private historyEl!: HTMLElement;
  private inputEl!: HTMLTextAreaElement;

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

    const inputArea = container.createDiv({ cls: "gramatizer-input-area" });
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

    try {
      await this.appendMessage("user", message);

      // Create a container for the assistant's response
      const responseEl = this.historyEl.createDiv({
        cls: "gramatizer-message gramatizer-message-assistant gramatizer-message-streaming",
      });
      const contentEl = responseEl.createDiv({ cls: "gramatizer-message-content" });
      const toolLogEl = this.createToolLogContainer(responseEl);
      const toolLogItems = new Map<string, HTMLElement>();
      let toolCallCount = 0;
      let streamBuffer = "";

      await this.plugin.engine.ask(message, {
        onChunk: (chunk) => {
          streamBuffer += chunk;
          // Show raw text while streaming
          contentEl.textContent = streamBuffer;
          this.scrollToBottom();
        },

        onComplete: async (fullText) => {
          responseEl.removeClass("gramatizer-message-streaming");
          contentEl.empty();

          await MarkdownRenderer.render(
            this.app,
            fullText,
            contentEl,
            "",
            this
          );

          if (toolCallCount === 0) {
            toolLogEl.addClass("gramatizer-tools-log-hidden");
          }

          this.scrollToBottom();
        },

        onToolEvent: (event: ToolExecutionEvent) => {
          toolCallCount += event.stage === "requested" ? 1 : 0;
          this.renderToolEvent(toolLogEl, toolLogItems, event);
          this.scrollToBottom();
        },

        onError: (err) => {
          responseEl.removeClass("gramatizer-message-streaming");
          contentEl.empty();
          contentEl.addClass("gramatizer-error");
          contentEl.textContent = err.message;
          new Notice(`Gramatizer: ${err.message}`);
          this.scrollToBottom();
        },
      });
    } finally {
      this.inputEl.disabled = false;
      this.inputEl.focus();
    }
  }

  // ─── Helpers ────────────────────────────────────────────────────────────────

  private async appendMessage(role: "user" | "assistant", text: string): Promise<void> {
    const msgEl = this.historyEl.createDiv({
      cls: `gramatizer-message gramatizer-message-${role}`,
    });
    const contentEl = msgEl.createDiv({ cls: "gramatizer-message-content" });
    await MarkdownRenderer.render(this.app, text, contentEl, "", this);
    this.scrollToBottom();
  }

  private scrollToBottom(): void {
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

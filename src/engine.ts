import { App, normalizePath } from "obsidian";
import type GramatizerPlugin from "../main";
import {
  createBuiltinToolRegistry,
  DeepSeekToolCall,
  ToolRegistry,
} from "./tools";

// ─── Vault state ─────────────────────────────────────────────────────────────

interface VaultState {
  promptKey: string;
  fileCount: number;
  folders: string[];
  recentFiles: string[];
  currentFile: string | undefined;
}

// ─── Ask callbacks ────────────────────────────────────────────────────────────

export interface AskCallbacks {
  /** Called for each text chunk from the model */
  onChunk: (chunk: string) => void;
  /** Called once the assistant reaches a final text response */
  onComplete: (fullText: string) => void;
  /** Called whenever a tool call is requested/completed */
  onToolEvent?: (event: ToolExecutionEvent) => void;
  /** Called on any error */
  onError: (err: Error) => void;
  /** Render a multiple-choice question in the panel and resolve with the user's pick (or null if cancelled). */
  askChoice?: (question: string, choices: string[]) => Promise<string | null>;
}

export interface ToolExecutionEvent {
  stage: "requested" | "completed";
  toolCallId: string;
  toolName: string;
  argumentsText: string;
  resultText?: string;
}

// ─── Engine ───────────────────────────────────────────────────────────────────

export class GramatizerEngine {
  private app: App;
  private plugin: GramatizerPlugin;
  private tools: ToolRegistry;
  private abortController: AbortController | null = null;
  private conversationHistory: Array<Record<string, unknown>> = [];
  private readonly maxHistoryMessages = 60;

  private state: VaultState = {
    promptKey: "default",
    fileCount: 0,
    folders: [],
    recentFiles: [],
    currentFile: undefined,
  };

  constructor(app: App, plugin: GramatizerPlugin) {
    this.app = app;
    this.plugin = plugin;
    this.tools = createBuiltinToolRegistry(app);
  }

  /** Initialize: compute initial state and ensure prompts folder exists */
  async initialize(): Promise<void> {
    await this.compute_state();
    await this.ensurePromptsFolder();
  }

  /**
   * Compute vault state.
   * The exact matching logic for promptKey is TBD — defaults to "default".
   * Extend this method to derive promptKey from active file, tags, etc.
   */
  private async compute_state(): Promise<void> {
    const files = this.app.vault.getFiles();
    const folders = new Set<string>();

    for (const file of files) {
      if (file.parent && file.parent.path !== "/") {
        folders.add(file.parent.path);
      }
    }

    const recentFiles = [...files]
      .sort((a, b) => b.stat.mtime - a.stat.mtime)
      .slice(0, 10)
      .map((f) => f.path);

    this.state = {
      promptKey: "default", // TODO: derive from state for multi-prompt routing
      fileCount: files.length,
      folders: Array.from(folders),
      recentFiles,
      currentFile: this.app.workspace.getActiveFile()?.path,
    };
  }

  /** Read the system prompt for the current state.promptKey, fall back to default.txt */
  private async getSystemPrompt(): Promise<string> {
    const pluginDir = this.plugin.manifest.dir;
    const candidates = [
      normalizePath(`${pluginDir}/prompts/${this.state.promptKey}.txt`),
      normalizePath(`${pluginDir}/prompts/default.txt`),
    ];

    for (const path of candidates) {
      try {
        const content = await this.app.vault.adapter.read(path);
        return content.replace("{{vault_state}}", JSON.stringify(this.state, null, 2));
      } catch {
        // try next candidate
      }
    }

    // Hard-coded fallback if prompt files are missing
    return "You are Gramatizer, an AI writing assistant integrated into Obsidian. Help the user with their writing.";
  }

  /**
   * Send a message to DeepSeek using OpenAI-compatible tools/tool_calls.
   * The loop executes all returned tool calls and continues until final prose.
   */
  async ask(message: string, callbacks: AskCallbacks): Promise<void> {
    const { deepseekApiKey, deepseekBaseUrl, model } = this.plugin.settings;

    if (!deepseekApiKey) {
      callbacks.onError(
        new Error("DeepSeek API key is not configured. Go to Settings → Gramatizer to add it.")
      );
      return;
    }

    await this.compute_state();
    const systemPrompt = await this.getSystemPrompt();

    this.abortController?.abort();
    this.abortController = new AbortController();

    try {
      const messages: Array<Record<string, unknown>> = [
        { role: "system", content: systemPrompt },
        ...this.conversationHistory,
        { role: "user", content: message },
      ];

      const maxTurns = 8;
      for (let turn = 0; turn < maxTurns; turn++) {
        const completion = await this.createChatCompletion(
          deepseekBaseUrl,
          deepseekApiKey,
          model,
          messages
        );

        const assistantMessage = completion?.choices?.[0]?.message;
        if (!assistantMessage) {
          throw new Error("DeepSeek response missing assistant message");
        }

        const toolCalls = this.extractToolCalls(assistantMessage.tool_calls);
        messages.push(this.toAssistantHistoryMessage(assistantMessage, toolCalls));

        if (toolCalls.length > 0) {
          for (const toolCall of toolCalls) {
            const toolCallId = toolCall.id ?? toolCall.function?.name ?? "unknown_tool";
            const toolName = toolCall.function?.name ?? "unknown_tool";
            const argumentsText = toolCall.function?.arguments ?? "{}";

            callbacks.onToolEvent?.({
              stage: "requested",
              toolCallId,
              toolName,
              argumentsText,
            });

            const toolResult = await this.tools.executeToolCall(toolCall, {
              askChoice: callbacks.askChoice,
            });

            callbacks.onToolEvent?.({
              stage: "completed",
              toolCallId,
              toolName,
              argumentsText,
              resultText: toolResult,
            });

            messages.push({
              role: "tool",
              tool_call_id: toolCallId,
              content: toolResult,
            });
          }
          continue;
        }

        const finalText = this.messageContentToText(assistantMessage.content);
        if (finalText) callbacks.onChunk(finalText);

        this.conversationHistory = this.trimHistory(messages.slice(1));
        callbacks.onComplete(finalText);
        return;
      }

      throw new Error("Tool loop exceeded maximum turns without a final answer");
    } catch (err) {
      if ((err as Error).name === "AbortError") return;
      callbacks.onError(err instanceof Error ? err : new Error(String(err)));
    }
  }

  /** Cancel any in-flight request */
  dispose(): void {
    this.abortController?.abort();
    this.abortController = null;
  }

  /** Reset conversation history and abort any in-flight request */
  clearHistory(): void {
    this.abortController?.abort();
    this.abortController = null;
    this.conversationHistory = [];
  }

  // ─── Private helpers ────────────────────────────────────────────────────────

  private async ensurePromptsFolder(): Promise<void> {
    const pluginDir = this.plugin.manifest.dir;
    const promptsPath = normalizePath(`${pluginDir}/prompts`);

    try {
      await this.app.vault.adapter.stat(promptsPath);
    } catch {
      // Folder doesn't exist — nothing we can do from the plugin without Node fs
      // The prompts folder is bundled with the plugin at build time
    }
  }

  private async createChatCompletion(
    deepseekBaseUrl: string,
    deepseekApiKey: string,
    model: string,
    messages: Array<Record<string, unknown>>
  ): Promise<any> {
    const response = await fetch(`${deepseekBaseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${deepseekApiKey}`,
      },
      body: JSON.stringify({
        model,
        messages,
        tools: this.tools.toApiJson(),
        tool_choice: "auto",
        stream: false,
      }),
      signal: this.abortController?.signal,
    });

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new Error(`DeepSeek API error ${response.status}: ${body}`);
    }

    return response.json();
  }

  private extractToolCalls(rawToolCalls: unknown): DeepSeekToolCall[] {
    if (!Array.isArray(rawToolCalls)) return [];
    return rawToolCalls.filter((item) => !!item && typeof item === "object") as DeepSeekToolCall[];
  }

  private toAssistantHistoryMessage(
    message: Record<string, unknown>,
    toolCalls: DeepSeekToolCall[]
  ): Record<string, unknown> {
    const historyMessage: Record<string, unknown> = {
      role: "assistant",
      content: message.content ?? "",
    };

    if (toolCalls.length > 0) {
      historyMessage.tool_calls = toolCalls;
    }

    return historyMessage;
  }

  private messageContentToText(content: unknown): string {
    if (typeof content === "string") return content;

    if (Array.isArray(content)) {
      return content
        .map((part) => {
          if (typeof part === "string") return part;
          if (part && typeof part === "object") {
            const text = (part as Record<string, unknown>).text;
            if (typeof text === "string") return text;
          }
          return "";
        })
        .join("");
    }

    return "";
  }

  private trimHistory(messages: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
    if (messages.length <= this.maxHistoryMessages) return messages;
    return messages.slice(messages.length - this.maxHistoryMessages);
  }
}

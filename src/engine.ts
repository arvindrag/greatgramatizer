import { App, normalizePath } from "obsidian";
import type GramatizerPlugin from "../main";
import { Action, ActionParser, executeAction } from "./parser";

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
  /** Called for each streamed text chunk from the model */
  onChunk: (chunk: string) => void;
  /**
   * Called once streaming is complete.
   * isJson=true means the response was parsed as JSON actions (already executed).
   * isJson=false means fullText is a prose response (caller renders it).
   */
  onComplete: (fullText: string, isJson: boolean) => void;
  /** Called for each action that produces UI side-effects (stream_text, ask_question) */
  onAction: (action: Action) => Promise<void>;
  /** Called on any error */
  onError: (err: Error) => void;
}

// ─── Engine ───────────────────────────────────────────────────────────────────

export class GramatizerEngine {
  private app: App;
  private plugin: GramatizerPlugin;
  private parser: ActionParser;
  private abortController: AbortController | null = null;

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
    this.parser = new ActionParser();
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
   * Send a message to DeepSeek and stream the response back.
   * If the complete response is valid JSON it is parsed as actions and executed.
   * Otherwise the streamed text is handed back to the caller as prose.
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

    let buffer = "";

    try {
      const response = await fetch(`${deepseekBaseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${deepseekApiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: message },
          ],
          stream: true,
        }),
        signal: this.abortController.signal,
      });

      if (!response.ok) {
        const body = await response.text().catch(() => "");
        throw new Error(`DeepSeek API error ${response.status}: ${body}`);
      }

      const reader = response.body?.getReader();
      if (!reader) throw new Error("Response body is not readable");

      const decoder = new TextDecoder();

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        const rawChunk = decoder.decode(value, { stream: true });
        const lines = rawChunk.split("\n");

        for (const line of lines) {
          if (!line.startsWith("data: ")) continue;
          const data = line.slice(6).trim();
          if (data === "[DONE]") continue;

          try {
            const parsed = JSON.parse(data);
            const content: string | undefined =
              parsed?.choices?.[0]?.delta?.content;
            if (content) {
              buffer += content;
              callbacks.onChunk(content);
            }
          } catch {
            // skip malformed SSE chunk
          }
        }
      }

      // Decide: JSON actions or prose?
      const trimmed = buffer.trim();
      const looksLikeJson = trimmed.startsWith("{") || trimmed.startsWith("[");

      if (looksLikeJson) {
        const actions = this.parser.parse(trimmed);
        if (actions.length > 0) {
          callbacks.onComplete(buffer, true);
          for (const action of actions) {
            // UI-side actions go through onAction callback; file ops are handled here
            if (action.type === "stream_text" || action.type === "ask_question") {
              await callbacks.onAction(action);
            } else {
              await executeAction(
                action,
                this.app,
                (text) => callbacks.onAction({ type: "stream_text", payload: { text } }),
                (question, cb) =>
                  callbacks.onAction({ type: "ask_question", payload: { question } }).then(() =>
                    cb("")
                  )
              );
            }
          }
          return;
        }
      }

      // Not JSON (or empty actions) — treat as prose
      callbacks.onComplete(buffer, false);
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
}

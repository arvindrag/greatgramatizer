import { App, normalizePath, TFile } from "obsidian";

// ─── Action type definitions ────────────────────────────────────────────────

export type Action =
  | { type: "create_folder"; payload: { path: string } }
  | { type: "create_file"; payload: { path: string; content: string } }
  | { type: "edit_file"; payload: { path: string; content: string } }
  | { type: "ask_question"; payload: { question: string } }
  | { type: "invoke_action"; payload: Action }
  | { type: "stream_text"; payload: { text: string } };

const KNOWN_TYPES = new Set([
  "create_folder",
  "create_file",
  "edit_file",
  "ask_question",
  "invoke_action",
  "stream_text",
]);

// ─── Parser ─────────────────────────────────────────────────────────────────

export class ActionParser {
  /**
   * Parse a JSON string into an array of Actions.
   * Accepts three shapes:
   *   { "actions": [...] }
   *   [...]
   *   { "type": "...", "payload": {...} }   (single action)
   * Returns [] on any parse/validation error (never throws).
   */
  parse(jsonStr: string): Action[] {
    let data: unknown;
    try {
      data = JSON.parse(jsonStr);
    } catch {
      return [];
    }

    if (Array.isArray(data)) {
      return data.flatMap((item) => this.parseOne(item));
    }

    if (data && typeof data === "object") {
      const obj = data as Record<string, unknown>;
      if (Array.isArray(obj.actions)) {
        return obj.actions.flatMap((item) => this.parseOne(item));
      }
      return this.parseOne(obj);
    }

    return [];
  }

  private parseOne(item: unknown): Action[] {
    if (!item || typeof item !== "object") return [];
    const obj = item as Record<string, unknown>;
    const type = obj.type;

    if (typeof type !== "string" || !KNOWN_TYPES.has(type)) {
      console.warn("Gramatizer: unknown action type, skipping:", type);
      return [];
    }

    const payload = (obj.payload ?? {}) as Record<string, unknown>;
    return [{ type, payload } as Action];
  }
}

// ─── Executor ────────────────────────────────────────────────────────────────

export async function executeAction(
  action: Action,
  app: App,
  onText: (text: string) => void,
  onQuestion: (question: string, callback: (answer: string) => void) => void
): Promise<void> {
  switch (action.type) {
    case "create_folder": {
      const path = normalizePath(action.payload.path);
      try {
        await app.vault.createFolder(path);
      } catch (e) {
        // Folder may already exist — not a fatal error
        console.warn("Gramatizer: createFolder:", e);
      }
      break;
    }

    case "create_file": {
      const path = normalizePath(action.payload.path);
      const content = action.payload.content ?? "";
      try {
        await app.vault.create(path, content);
      } catch (e) {
        console.error("Gramatizer: createFile:", e);
        throw e;
      }
      break;
    }

    case "edit_file": {
      const path = normalizePath(action.payload.path);
      const file = app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) {
        throw new Error(`Gramatizer: file not found for edit: ${path}`);
      }
      await app.vault.modify(file, action.payload.content ?? "");
      break;
    }

    case "ask_question": {
      await new Promise<void>((resolve) => {
        onQuestion(action.payload.question, (_answer: string) => {
          resolve();
        });
      });
      break;
    }

    case "invoke_action": {
      await executeAction(action.payload, app, onText, onQuestion);
      break;
    }

    case "stream_text": {
      onText(action.payload.text ?? "");
      break;
    }
  }
}

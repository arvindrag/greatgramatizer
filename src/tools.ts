import { App, normalizePath, TFile } from "obsidian";

type JsonObject = Record<string, unknown>;

export interface ToolContext {
  /** Render a multiple-choice question in the panel and resolve with the user's pick (or null if cancelled). */
  askChoice?: (question: string, choices: string[]) => Promise<string | null>;
}

export interface DeepSeekToolCall {
  id?: string;
  type?: string;
  function?: {
    name?: string;
    arguments?: string;
  };
}

export interface ApiToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: JsonObject;
  };
}

type ToolRunner = (args: JsonObject, context: ToolContext) => Promise<string>;

type PrimitiveParamType = "string" | "number" | "boolean";
type ParamType = PrimitiveParamType | "array";

interface ParamOptions {
  required?: boolean;
  itemType?: PrimitiveParamType;
}

export class Param {
  readonly name: string;
  readonly description: string;
  readonly type: ParamType;
  readonly required: boolean;
  readonly itemType?: PrimitiveParamType;

  constructor(name: string, description: string, type: ParamType, options: ParamOptions = {}) {
    this.name = name;
    this.description = description;
    this.type = type;
    this.required = options.required === true;
    this.itemType = options.itemType;
  }

  toApiJson(): JsonObject {
    const schema: JsonObject = {
      type: this.type,
      description: this.description,
    };
    if (this.type === "array" && this.itemType) {
      schema.items = { type: this.itemType };
    }
    return {
      name: this.name,
      required: this.required,
      schema,
    };
  }
}

export function stringParam(name: string, description: string, options: ParamOptions = {}): Param {
  return new Param(name, description, "string", options);
}

export function numberParam(name: string, description: string, options: ParamOptions = {}): Param {
  return new Param(name, description, "number", options);
}

export function booleanParam(name: string, description: string, options: ParamOptions = {}): Param {
  return new Param(name, description, "boolean", options);
}

export function stringArrayParam(name: string, description: string, options: ParamOptions = {}): Param {
  return new Param(name, description, "array", { ...options, itemType: "string" });
}

export class Tool {
  readonly name: string;
  readonly description: string;
  readonly parameters: Param[];
  private readonly runner: ToolRunner;

  constructor(name: string, description: string, parameters: Param[], runner: ToolRunner) {
    this.name = name;
    this.description = description;
    this.parameters = parameters;
    this.runner = runner;
  }

  toApiJson(): ApiToolDefinition {
    return {
      type: "function",
      function: {
        name: this.name,
        description: this.description,
        parameters: this.buildParametersSchema(),
      },
    };
  }

  private buildParametersSchema(): JsonObject {
    const properties: JsonObject = {};
    const required: string[] = [];

    for (const param of this.parameters) {
      const paramJson = param.toApiJson() as {
        name: string;
        required: boolean;
        schema: JsonObject;
      };
      properties[paramJson.name] = paramJson.schema;
      if (paramJson.required) {
        required.push(paramJson.name);
      }
    }

    const base: JsonObject = {
      type: "object",
      properties,
      additionalProperties: false,
    };

    if (required.length > 0) {
      base.required = required;
    }

    return base;
  }

  async run(rawArguments: string | JsonObject | undefined, context: ToolContext): Promise<string> {
    const args = this.parseArguments(rawArguments);
    return this.runner(args, context);
  }

  private parseArguments(rawArguments: string | JsonObject | undefined): JsonObject {
    if (rawArguments == null) return {};
    if (typeof rawArguments === "string") {
      const trimmed = rawArguments.trim();
      if (!trimmed) return {};
      const parsed = JSON.parse(trimmed);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("Tool arguments must be a JSON object");
      }
      return parsed as JsonObject;
    }
    if (typeof rawArguments === "object" && !Array.isArray(rawArguments)) {
      return rawArguments;
    }
    throw new Error("Invalid tool arguments");
  }
}

export class ToolRegistry {
  private readonly tools = new Map<string, Tool>();

  constructor(tools: Tool[]) {
    for (const tool of tools) {
      this.tools.set(tool.name, tool);
    }
  }

  toApiJson(): ApiToolDefinition[] {
    return Array.from(this.tools.values()).map((tool) => tool.toApiJson());
  }

  async executeToolCall(toolCall: DeepSeekToolCall, context: ToolContext): Promise<string> {
    const toolName = toolCall.function?.name;
    if (!toolName) {
      return JSON.stringify({ error: "Tool call missing function.name" });
    }

    const tool = this.tools.get(toolName);
    if (!tool) {
      return JSON.stringify({ error: `Unknown tool: ${toolName}` });
    }

    try {
      return await tool.run(toolCall.function?.arguments, context);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return JSON.stringify({ error: `Tool ${toolName} failed: ${message}` });
    }
  }
}

export function createBuiltinToolRegistry(app: App): ToolRegistry {
  const listFiles = new Tool(
    "list_files",
    "List all files in the vault, optionally scoped to a path prefix.",
    [stringParam("path", "Optional folder path prefix to filter file paths.")],
    async (args) => {
      const maybePath = typeof args.path === "string" ? args.path : "";
      const normalized = normalizePath(maybePath || "");

      const files = app.vault
        .getFiles()
        .map((file) => file.path)
        .filter((filePath) => {
          if (!normalized) return true;
          return filePath === normalized || filePath.startsWith(`${normalized}/`);
        })
        .sort((a, b) => a.localeCompare(b));

      return JSON.stringify({ path: normalized, files }, null, 2);
    }
  );

  const readFile = new Tool(
    "read_file",
    "Read the full text content of a file in the vault.",
    [stringParam("path", "Path to the file in the vault.", { required: true })],
    async (args) => {
      const path = getRequiredStringArg(args, "path");
      const normalized = normalizePath(path);
      const file = app.vault.getAbstractFileByPath(normalized);

      if (!(file instanceof TFile)) {
        throw new Error(`File not found: ${normalized}`);
      }

      return app.vault.read(file);
    }
  );

  const writeFile = new Tool(
    "write_file",
    "Write text to a file, creating it and parent folders if needed.",
    [
      stringParam("path", "Path to the file in the vault.", { required: true }),
      stringParam("content", "Text content to write.", { required: true }),
    ],
    async (args) => {
      const path = normalizePath(getRequiredStringArg(args, "path"));
      const content = getRequiredStringArg(args, "content");

      await ensureParentFolders(app, path);

      const existing = app.vault.getAbstractFileByPath(path);
      if (existing instanceof TFile) {
        await app.vault.modify(existing, content);
      } else {
        await app.vault.create(path, content);
      }

      return JSON.stringify({ ok: true, path, bytes: content.length });
    }
  );

  const appendToFile = new Tool(
    "append_to_file",
    "Append text to an existing file, or create the file if it does not exist.",
    [
      stringParam("path", "Path to the file in the vault.", { required: true }),
      stringParam("content", "Text content to append.", { required: true }),
    ],
    async (args) => {
      const path = normalizePath(getRequiredStringArg(args, "path"));
      const content = getRequiredStringArg(args, "content");

      await ensureParentFolders(app, path);

      const existing = app.vault.getAbstractFileByPath(path);
      if (existing instanceof TFile) {
        const current = await app.vault.read(existing);
        await app.vault.modify(existing, current + content);
      } else {
        await app.vault.create(path, content);
      }

      return JSON.stringify({ ok: true, path, appendedBytes: content.length });
    }
  );

  const askQuestion = new Tool(
    "ask_question",
    "Ask the user a multiple-choice question. The question and each choice are rendered as buttons in the chat panel; the user's selection is returned. Use this when you need the user to pick between specific options before continuing.",
    [
      stringParam("question", "The question to display to the user.", { required: true }),
      stringArrayParam(
        "choices",
        "The list of choices the user can pick from. Provide between 2 and 6 short, distinct options.",
        { required: true }
      ),
    ],
    async (args, context) => {
      const question = getRequiredStringArg(args, "question");
      const choices = getRequiredStringArrayArg(args, "choices");

      if (choices.length < 2) {
        throw new Error("ask_question requires at least 2 choices");
      }

      if (!context.askChoice) {
        return JSON.stringify({ error: "ask_question is unavailable in this context" });
      }

      const answer = await context.askChoice(question, choices);

      if (answer === null) {
        return JSON.stringify({ ok: false, cancelled: true });
      }

      return JSON.stringify({ ok: true, answer });
    }
  );

  return new ToolRegistry([listFiles, readFile, writeFile, appendToFile, askQuestion]);
}

function getRequiredStringArg(args: JsonObject, key: string): string {
  const value = args[key];
  if (typeof value !== "string") {
    throw new Error(`Missing required string argument: ${key}`);
  }
  return value;
}

function getRequiredStringArrayArg(args: JsonObject, key: string): string[] {
  const value = args[key];
  if (!Array.isArray(value)) {
    throw new Error(`Missing required string[] argument: ${key}`);
  }
  for (const item of value) {
    if (typeof item !== "string") {
      throw new Error(`Argument ${key} must be an array of strings`);
    }
  }
  return value as string[];
}

async function ensureParentFolders(app: App, filePath: string): Promise<void> {
  const parts = filePath.split("/");
  parts.pop();

  if (parts.length === 0) return;

  let current = "";
  for (const part of parts) {
    current = current ? `${current}/${part}` : part;
    try {
      await app.vault.createFolder(current);
    } catch {
      // Folder already exists.
    }
  }
}
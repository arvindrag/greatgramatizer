# Gramatizer Plugin - Developer Guide

## Overview
**Gramatizer** is an Obsidian plugin that acts as an AI writing assistant powered by DeepSeek. It provides a conversational interface within Obsidian where users can ask questions, and the AI can perform vault operations (create files, edit content, etc.) based on templated prompts.

**Current Version:** 1.0.0  
**Author:** arvindrag  
**Requirements:** Obsidian 1.4.0+

## Architecture

### Core Components

```
gramatizer/
├── main.ts                 # Plugin entry point & lifecycle management
├── src/
│   ├── engine.ts          # AI logic & state computation
│   ├── ui.ts              # UI components & views
│   ├── parser.ts          # JSON action parser & executor
│   ├── settings.ts        # Plugin settings & configuration
├── prompts/               # System prompts for different contexts
│   └── default.txt        # Default system prompt
├── styles.css             # UI styling
├── esbuild.config.mjs      # Build configuration
└── manifest.json          # Plugin metadata
```

### Component Responsibilities

#### **main.ts** - Plugin Host
- Plugin lifecycle: `onload()`, `onunload()`, `reload()`
- Manages engine and UI instances
- Provides plugin context to subcomponents
- Registers commands (e.g., "Reload Gramatizer")
- Manages settings persistence

#### **engine.ts** - GramatizerEngine
Core business logic for AI interactions:

**Key Methods:**
- `initialize()` - Computes initial vault state and ensures prompts folder exists
- `compute_state()` - Analyzes vault structure and current context
  - Collects file count, folders, recent files, active file
  - Derives `promptKey` for system prompt selection (currently hardcoded to "default")
  - State is injected into system prompts via `{{vault_state}}` placeholder
- `ask(message, callbacks)` - Main API for handling user messages
  - Selects system prompt based on `promptKey`
  - Sends request to DeepSeek API
  - Streams response text to UI
  - Attempts JSON parsing; if successful, executes actions
  - Falls back to rendering raw prose if not valid JSON

**State Model:**
```typescript
interface VaultState {
  promptKey: string;        // Which system prompt to use
  fileCount: number;
  folders: string[];
  recentFiles: string[];
  currentFile: string | undefined;
}
```

#### **ui.ts** - GramatizerUI
User interface components:

**Components:**
- `QuestionModal` - Modal dialog for actions that request user input
- `GramatizerView` - Right-panel sidebar view with:
  - **History area** - Scrollable chat-like display (top)
  - **Input area** - Textarea for user prompts (bottom)
  
**Key Methods:**
- `initialize()` - Creates ribbon button and registers view
- `destroy()` - Cleans up UI elements
- `handleSubmit()` - Sends user message to engine, renders response

**User Interactions:**
- **Enter** - Send message
- **Shift+Enter** - Add newline
- Textarea auto-resizes as user types (max 200px)

#### **parser.ts** - ActionParser & Action Executor
Handles JSON-based AI responses:

**Action Types:**
```typescript
| "create_folder"   // Create directory
| "create_file"     // Create file with content
| "edit_file"       // Modify existing file
| "ask_question"    // Show modal and wait for user input
| "invoke_action"   // Recursively call another action
| "stream_text"     // Send text to UI
```

**JSON Shape Flexibility:**
```json
// Shape 1: Wrapped in "actions" key
{ "actions": [...] }

// Shape 2: Bare array
[...]

// Shape 3: Single action
{ "type": "create_file", "payload": {...} }
```

#### **settings.ts** - GramatizerSettings
Plugin configuration:

**Settings:**
- `deepseekApiKey` - API key for authentication
- `deepseekBaseUrl` - API endpoint (default: https://api.deepseek.com/v1)
- `model` - Model identifier (default: deepseek-chat)

Settings are persisted to `data.json` and editable via Obsidian settings tab.

## System Prompt System

**Prompts Folder:** `prompts/` directory in plugin root

**File Naming Convention:** `{promptKey}.txt`
- Default fallback: `default.txt`

**Template Variables:**
- `{{vault_state}}` - Replaced with current vault state JSON

**Example System Prompt:**
```
You are Gramatizer, an AI writing assistant for Obsidian.
Current vault state:
{{vault_state}}

When responding:
1. If the request requires vault changes, respond with JSON actions
2. Otherwise, provide helpful prose
```

## Development Workflow

### Setup
```bash
npm install
```

### Commands

**Development Mode (Hot Reload):**
```bash
npm run dev
```
- Watches TypeScript files
- Rebuilds on changes
- Plugin automatically reloads

**Production Build:**
```bash
npm run build
```
- Type-checks code (`tsc -noEmit`)
- Produces minified `main.js`

### Adding/Modifying Features

**Registering New Commands:**
```typescript
// In main.ts
this.addCommand({
  id: "gramatizer-custom-command",
  name: "My Custom Command",
  callback: () => { /* ... */ }
});
```

**Adding New System Prompts:**
1. Create file `prompts/mycontext.txt`
2. Modify `compute_state()` logic to derive `promptKey`
3. Add conditional: `if (someCondition) promptKey = "mycontext"`

**Adding New Action Types:**
1. Update `Action` union type in `parser.ts`
2. Add handler in `executeAction()` switch statement
3. Update system prompts to reference new action type

## API Flows

### User Asks a Question

```
1. User types in textarea → hits Enter
2. UI.handleSubmit() sends message to Engine.ask()
3. Engine.compute_state() refreshes vault context
4. Engine loads system prompt (default.txt)
5. Request sent to DeepSeek API with [system_prompt, user_message]
6. Response streamed chunk-by-chunk
7. Parser attempts JSON.parse():
   - If valid JSON action(s): executeAction() runs them, renders result
   - If not JSON: render response text as markdown
8. History area updates in real-time
```

### AI Modifies Vault

```
1. DeepSeek returns JSON actions
2. Parser validates & extracts actions
3. For each action:
   - create_file/edit_file → vault.create() / vault.modify()
   - create_folder → vault.createFolder()
   - ask_question → QuestionModal shown, waits for response
   - stream_text → appended to history
   - invoke_action → recursive execution
```

## Settings & Configuration

**Settings Tab:** Obsidian Settings → Gramatizer

**Default Configuration:**
```typescript
{
  deepseekApiKey: "",
  deepseekBaseUrl: "https://api.deepseek.com/v1",
  model: "deepseek-chat"
}
```

## Known TODOs & Open Items

1. **Multi-Prompt Routing** (`engine.ts:86-87`)
   - Currently: `promptKey` always "default"
   - TODO: Derive `promptKey` from active file tags, vault structure, user preferences
   - Impact: Would enable different AI behaviors for different contexts

2. **Error Handling**
   - Limited user-facing error messages
   - Network failures may not be clearly communicated
   - Suggestion: Add toast notifications for errors

3. **Streaming Performance**
   - Real-time streaming is implemented but UI rendering could be optimized
   - Consider: Batch DOM updates for faster chunks

4. **State Scope**
   - Current state is vault-wide only
   - Could extend to: workspace state, user preferences, active file metadata

## Important Patterns

### Error Handling
- Parser silently returns `[]` on JSON errors (intentional — prose response fallback)
- File operations throw errors (propagate to UI)
- Uses `console.warn/error` for debugging

### Async Flow
- All vault operations are async (Obsidian API requirement)
- Callbacks (`onChunk`, `onComplete`, `onAction`) enable streaming
- AbortController available for cancellation (future use)

### UI Rendering
- Markdown rendered via Obsidian's `MarkdownRenderer`
- History items appended incrementally during streaming
- Input cleared after submission; textarea auto-focuses

## Dependencies

**Runtime:**
- `obsidian` - Obsidian SDK
- `tslib` - TypeScript runtime

**Dev:**
- `typescript` 4.7.4
- `esbuild` 0.21.3
- `@types/node` 16.11.6

## File Structure Reference

| File | Purpose | Key Exports |
|------|---------|-------------|
| main.ts | Plugin entry | `GramatizerPlugin` class |
| engine.ts | AI logic | `GramatizerEngine`, `AskCallbacks` |
| ui.ts | UI components | `GramatizerView`, `QuestionModal` |
| parser.ts | Action parsing | `ActionParser`, `executeAction()`, `Action` type |
| settings.ts | Configuration | `GramatizerSettings`, `GramatizerSettingTab` |
| styles.css | Theming | `.gramatizer-*` classes |

## Extending the Plugin

### Example: Add File Metadata to State
```typescript
// In engine.ts compute_state()
const activeFile = this.app.workspace.getActiveFile();
if (activeFile) {
  this.state.currentFileMetadata = {
    name: activeFile.name,
    path: activeFile.path,
    created: activeFile.stat.ctime,
    modified: activeFile.stat.mtime,
  };
}
```

### Example: Add Custom System Prompt Logic
```typescript
// In engine.ts compute_state()
const hasTemplates = folders.some(f => f.includes('templates'));
if (hasTemplates) {
  this.state.promptKey = 'template-aware';
}
```

### Example: Add Button to UI
```typescript
// In ui.ts GramatizerView.onOpen()
const settingsBtn = container.createEl('button', { text: 'Settings' });
settingsBtn.addEventListener('click', () => {
  // Show settings modal
});
```

## Testing & Debugging

**View Plugin Logs:**
- Obsidian developer console: `Ctrl+Shift+I` (or `Cmd+Option+I` on Mac)
- All `console.log/warn/error` visible here

**Manual Testing:**
1. Load plugin in dev mode: `npm run dev`
2. Create test vault
3. Configure API key in settings
4. Open Gramatizer view (pen icon in ribbon)
5. Test action: Ask AI to "create a file called test.md with content 'hello'"
6. Verify file appears in vault

## Performance Considerations

- **State Computation:** O(n) where n = number of files (runs on every ask)
- **History Rendering:** DOM-heavy; consider virtualization if chat gets long
- **API Streaming:** Chunks processed synchronously; consider offloading to worker
- **Prompt Loading:** Blocking read from vault; could cache

## License
MIT

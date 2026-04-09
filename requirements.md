We need to create a plugin obisidan for obisidan called Gramatizer.

Use patterns from github public repos. We need to start from scratch

This plugin should satisfy the following needs:

## Architecture
* The plugin should have both ability to build and the ability to do 'dev' mode where with hot reload, changes in code cause the plugin to rebuild
* The plugin should have a class UI that manages UI (see below)
* Internally the plugin has a class called gramatizer-engine
* Both are initialized when plugin loads and can be recreated by calling plugin's reload() method
* There is a folder in the plugin called 'prompts' containing text files

## gramatizer-engine
* has an internal 'compute_state' method
  * This method takes all existing files and somehow computes a 'state'
  * The exact logic is tbd (leave open with default)
* has an ask() method that receives a string message
    * it uses state to lookup matching system prompt in prompts folder
    * when a message comes in it uses deepseek api to send looked up system prompt and incoming message
    * IF the response is in json form it is parsed via a parser module into some actions. Supported actions:
      * Create a folder
      * Create a file
      * Edit a file
      * Ask a question (pops up a modal in the UI)
      * Invoke another action
      * Send some text streamed to UI
    * Otherwise Response is streamed back raw to UI

## UI
* Creates a button on the left hand ribbon with a pen icon (let's call it pen button)
* Clicking this pen button opens up a right hand panel (let's call it the 'app' panel)
* The app panel
    * Should have a input text box down below
    * The area above the input should be a scrollable 'history area'
    * When user hits the enter key, the contents of the input box are rendered into the history area (with markdown formatting)
    * They are also sent to gramatizer-engine's ask() method
    * The gramatizer-engine streams response text back to UI and this is rendered with markdown formatting

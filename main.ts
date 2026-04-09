import { Plugin } from "obsidian";
import { GramatizerEngine } from "./src/engine";
import { GramatizerUI } from "./src/ui";
import {
  DEFAULT_SETTINGS,
  GramatizerSettings,
  GramatizerSettingTab,
} from "./src/settings";

export default class GramatizerPlugin extends Plugin {
  settings!: GramatizerSettings;
  engine!: GramatizerEngine;
  ui!: GramatizerUI;

  async onload(): Promise<void> {
    await this.loadSettings();
    this.addSettingTab(new GramatizerSettingTab(this.app, this));
    await this.reload();
    this.addCommand({
      id: "gramatizer-reload",
      name: "Reload Gramatizer",
      callback: () => this.reload(),
    });
  }

  async reload(): Promise<void> {
    this.ui?.destroy();
    this.engine?.dispose();

    this.engine = new GramatizerEngine(this.app, this);
    await this.engine.initialize();

    this.ui = new GramatizerUI(this.app, this);
    this.ui.initialize();
  }

  async loadSettings(): Promise<void> {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  onunload(): void {
    this.ui?.destroy();
    this.engine?.dispose();
  }
}

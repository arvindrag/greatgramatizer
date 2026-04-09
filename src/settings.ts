import { App, PluginSettingTab, Setting } from "obsidian";
import type GramatizerPlugin from "../main";

export interface GramatizerSettings {
  deepseekApiKey: string;
  deepseekBaseUrl: string;
  model: string;
}

export const DEFAULT_SETTINGS: GramatizerSettings = {
  deepseekApiKey: "",
  deepseekBaseUrl: "https://api.deepseek.com/v1",
  model: "deepseek-chat",
};

export class GramatizerSettingTab extends PluginSettingTab {
  plugin: GramatizerPlugin;

  constructor(app: App, plugin: GramatizerPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl("h2", { text: "Gramatizer Settings" });

    new Setting(containerEl)
      .setName("DeepSeek API key")
      .setDesc("Your DeepSeek API key (starts with sk-)")
      .addText((text) =>
        text
          .setPlaceholder("sk-...")
          .setValue(this.plugin.settings.deepseekApiKey)
          .onChange(async (value) => {
            this.plugin.settings.deepseekApiKey = value.trim();
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("API base URL")
      .setDesc("Base URL for the DeepSeek API")
      .addText((text) =>
        text
          .setPlaceholder("https://api.deepseek.com/v1")
          .setValue(this.plugin.settings.deepseekBaseUrl)
          .onChange(async (value) => {
            this.plugin.settings.deepseekBaseUrl = value.trim();
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Model")
      .setDesc("DeepSeek model to use")
      .addText((text) =>
        text
          .setPlaceholder("deepseek-chat")
          .setValue(this.plugin.settings.model)
          .onChange(async (value) => {
            this.plugin.settings.model = value.trim();
            await this.plugin.saveSettings();
          })
      );
  }
}

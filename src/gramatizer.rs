use serde_json::json;

use crate::ai::AI;
use std::{env, vec};

use std::path::PathBuf;

pub struct Gramatizer {
    pub path: PathBuf,
    ai: AI,
}

impl Gramatizer {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            ai: AI::new(),
        }
    }

    pub fn state(&self) -> Vec<String> {
        vec!["Something".to_string()]
    }

    pub fn ask(&mut self, msg: &str, tx: std::sync::mpsc::Sender<Result<String, String>>) {
        let prompt = "You are a helpful robot that can use tools".to_string();
        let tools = json!(
            {
                "tools": [
                    {
                        "type": "function",
                        "function": {
                            "name": "get_weather",
                            "description": "Get weather of a location, the user should supply a location first.",
                            "parameters": {
                                "type": "object",
                                "properties": {
                                    "location": {
                                        "type": "string",
                                        "description": "The city and state, e.g. San Francisco, CA",
                                    }
                                },
                                "required": ["location"]
                            },
                        }
                    },
                ]
            }
        );
        let t = self.ai.fetch(msg, prompt, Some(tools));
        tx.send(t).unwrap();
    }

    fn tool(&self) -> String {
        format!(
            "Tool: Gramatizer\nDescription: A tool to check grammar of the given text.\nInput: A string of text.\nOutput: A string of corrected text."
        )
    }
}

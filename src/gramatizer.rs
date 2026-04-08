use std::env;
use std::io::{BufRead, BufReader};
use std::sync::mpsc;

pub struct Gramatizer {
    api_key: String,
    api_url: String,
}

impl Gramatizer {
    pub fn new() -> Self {
        Self {
            api_key: env::var("DEEPSEEK_API_KEY").unwrap_or_default(),
            api_url: "https://api.deepseek.com/chat/completions".to_string(),
        }
    }

    pub fn state(&self) -> Vec<String> {
        if self.api_key.is_empty() {
            vec!["DEEPSEEK_API_KEY not set".to_string()]
        } else {
            vec!["Ready".to_string()]
        }
    }

    pub fn ask(&mut self, msg: &str, tx: mpsc::Sender<Result<String, String>>) {
        let api_url = self.api_url.clone();
        let api_key = self.api_key.clone();
        let msg = msg.to_string();
        std::thread::spawn(move || {
            let body = serde_json::json!({
                "model": "deepseek-chat",
                "stream": true,
                "messages": [
                    {"role": "system", "content": "You are a terse robot who answers in 10 words or less."},
                    {"role": "user", "content": msg}
                ]
            });

            let body_bytes = serde_json::to_vec(&body).unwrap();
            let resp = ureq::post(&api_url)
                .header("Authorization", &format!("Bearer {}", api_key))
                .header("Content-Type", "application/json")
                .send(&body_bytes);

            let reader = match resp {
                Ok(r) => BufReader::new(r.into_body().into_reader()),
                Err(e) => {
                    let _ = tx.send(Err(format!("API request failed: {}", e)));
                    return;
                }
            };

            for line in reader.lines() {
                let line = match line {
                    Ok(l) => l,
                    Err(_) => break,
                };
                let Some(data) = line.strip_prefix("data: ") else {
                    continue;
                };
                if data == "[DONE]" {
                    break;
                }
                if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(data) {
                    if let Some(content) = parsed["choices"][0]["delta"]["content"].as_str() {
                        if tx.send(Ok(content.to_string())).is_err() {
                            break;
                        }
                    }
                }
            }
        });
    }
}

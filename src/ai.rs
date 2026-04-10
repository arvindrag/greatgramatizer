use std::io::{BufRead, BufReader};
use std::sync::mpsc;

pub struct AI {
    api_key: String,
    api_url: String,
}

impl AI {
    pub fn new() -> Self {
        Self {
            api_key: std::env::var("DEEPSEEK_API_KEY").unwrap_or_default(),
            api_url: "https://api.deepseek.com/chat/completions".to_string(),
        }
    }

    pub fn stream(
        &mut self,
        msg: &str,
        system: String,
        extra: Option<serde_json::Value>,
        tx: mpsc::Sender<Result<String, String>>,
    ) {
        let api_url = self.api_url.clone();
        let api_key = self.api_key.clone();
        let msg = msg.to_string();
        std::thread::spawn(move || {
            let body = serde_json::json!({
                "model": "deepseek-chat",
                "stream": true,
                "messages": [
                    {"role": "system", "content": system},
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
                match line {
                    Ok(line) => {
                        if let Some(data) = line.strip_prefix("data: ") {
                            if data == "[DONE]" {
                                break;
                            }
                            if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(data) {
                                if let Some(content) =
                                    parsed["choices"][0]["delta"]["content"].as_str()
                                {
                                    if tx.send(Ok(content.to_string())).is_err() {
                                        break;
                                    }
                                }
                            }
                        } else {
                            continue;
                        };
                    }
                    Err(_) => break,
                };
            }
        });
    }
}

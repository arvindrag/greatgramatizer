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

    pub fn fetch(
        &self,
        msg: &str,
        system: String,
        extra: Option<serde_json::Value>,
    ) -> Result<String, String> {
        let mut body = serde_json::json!({
            "model": "deepseek-chat",
            "stream": false,
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": msg}
            ]
        });

        if let Some(extra) = extra {
            if let (Some(obj), Some(extra_obj)) = (body.as_object_mut(), extra.as_object()) {
                obj.extend(extra_obj.iter().map(|(k, v)| (k.clone(), v.clone())));
            }
        }

        let body_bytes = serde_json::to_vec(&body).unwrap();
        let resp = ureq::post(&self.api_url)
            .header("Authorization", &format!("Bearer {}", self.api_key))
            .header("Content-Type", "application/json")
            .send(&body_bytes)
            .map_err(|e| format!("API request failed: {}", e))?;

        let parsed: serde_json::Value = serde_json::from_reader(resp.into_body().into_reader())
            .map_err(|e| format!("Failed to parse response: {}", e))?;

        parsed["choices"][0]["message"]["content"]
            .as_str()
            .map(|s| s.to_string())
            .ok_or_else(|| "No content in response".to_string())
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

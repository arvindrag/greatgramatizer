use crossterm::event::{self, Event, KeyCode, KeyModifiers, MouseEvent, MouseEventKind};
use ratatui::{
    Frame, Terminal,
    layout::{Constraint, Layout},
    prelude::CrosstermBackend,
    style::{Color, Modifier, Style},
    text::{Line, Span},
    widgets::{Block, Borders, Paragraph, Wrap},
};
use std::env;
use std::io::{self, BufRead, BufReader};
use std::sync::mpsc::{self, Receiver};
use std::time::{Duration, Instant};

enum Msg {
    User(String),
    Command(String),
    System(String),
    Intro(String),
}

pub struct App {
    input: String,
    cursor: usize,
    messages: Vec<Msg>,
    scroll_offset: u16,
    should_quit: bool,
    animation: Option<(usize, Instant)>,
    stream_rx: Option<(usize, Receiver<Result<String, String>>)>,
}

impl App {
    pub fn new() -> Self {
        Self {
            input: String::new(),
            cursor: 0,
            messages: vec![
                Msg::Intro("Welcome to ".into()),
                Msg::Intro("┌The Great Gramatizer!───────────┐".into()),
                Msg::Intro("│        ▗▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▖       │".into()),
                Msg::Intro("│        ▐▌╔═══════════╗▐▌       │".into()),
                Msg::Intro("│        ▐▌║ ≈ ≈ ≈ ≈ ≈ ║▐▌       │".into()),
                Msg::Intro("│       ▗▟▌╚═══════════╝▐▙▖      │".into()),
                Msg::Intro("│      ▗█▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀█▖     │".into()),
                Msg::Intro("│      ▐█▗▖▗▖▗▖▗▖▗▖▗▖▗▖▗▖ █▌     │".into()),
                Msg::Intro("│      ▐█▝▘▝▘▝▘▝▘▝▘▝▘▝▘▝▘ █▌     │".into()),
                Msg::Intro("│      ▝▜▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▛▘     │".into()),
                Msg::Intro("└────────────────────────────────┘".into()),
                Msg::Intro("Let's get started writing!".into()),
            ],
            scroll_offset: 0,
            should_quit: false,
            animation: None,
            stream_rx: None,
        }
    }
    fn tell(&mut self, msg: &str) {
        let idx = self.messages.len();
        self.messages.push(Msg::System("⠋ Thinking...".into()));
        self.animation = Some((idx, Instant::now()));

        let (tx, rx) = mpsc::channel();
        self.stream_rx = Some((idx, rx));

        let user_input = msg.to_string();
        std::thread::spawn(move || {
            let api_key = env::var("DEEPSEEK_API_KEY").unwrap_or_default();
            let body = serde_json::json!({
                "model": "deepseek-chat",
                "stream": true,
                "messages": [
                    {"role": "system", "content": "You are a terse robot who answers in 10 words or less."},
                    {"role": "user", "content": user_input}
                ]
            });

            let body_bytes = serde_json::to_vec(&body).unwrap();
            let resp = ureq::post("https://api.deepseek.com/chat/completions")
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

    fn tick_animation(&mut self) {
        // Drain any streamed tokens
        if let Some((idx, ref rx)) = self.stream_rx {
            let mut got_token = false;
            while let Ok(result) = rx.try_recv() {
                match result {
                    Ok(token) => {
                        if !got_token && self.animation.is_some() {
                            // First token: replace the spinner with it
                            self.messages[idx] = Msg::System(token);
                            self.animation = None;
                            got_token = true;
                        } else {
                            if let Msg::System(ref mut s) = self.messages[idx] {
                                s.push_str(&token);
                            }
                            got_token = true;
                        }
                    }
                    Err(e) => {
                        self.messages[idx] = Msg::System(e);
                        self.animation = None;
                        self.stream_rx = None;
                        return;
                    }
                }
            }
            // Check if channel is closed (sender dropped) and no animation running
            if !got_token && self.animation.is_none() {
                // Channel might be closed — check by seeing if sender is gone
                if rx.try_recv().is_err() {
                    // Disconnected or empty; if animation is already gone, stream is done
                }
            }
        }

        // Spin the animation if still waiting for first token
        if let Some((idx, started)) = self.animation {
            let elapsed = started.elapsed();
            const FRAMES: &[&str] = &["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
            let frame = FRAMES[(elapsed.as_millis() / 100) as usize % FRAMES.len()];
            self.messages[idx] = Msg::System(format!("{} Thinking...", frame));
        }
    }
    fn command(&mut self, cmd: &str) {
        match cmd {
            "/exit" => self.should_quit = true,
            _ => {}
        }
    }

    fn submit(&mut self) {
        if !self.input.is_empty() {
            let msgstring: String = self.input.drain(..).collect();
            if msgstring.starts_with("/") {
                self.messages.push(Msg::Command(msgstring.clone()));
                self.command(msgstring.as_str());
            } else {
                self.messages.push(Msg::User(msgstring.clone()));
                self.tell(msgstring.as_str());
            };
            self.cursor = 0;
        }
    }

    fn scroll_up(&mut self, amount: u16) {
        self.scroll_offset = self.scroll_offset.saturating_add(amount);
    }

    fn scroll_down(&mut self, amount: u16) {
        self.scroll_offset = self.scroll_offset.saturating_sub(amount);
    }

    fn handle_event(&mut self, ev: Event) {
        match ev {
            Event::Key(key) => match (key.modifiers, key.code) {
                (KeyModifiers::CONTROL, KeyCode::Char('c')) => self.should_quit = true,
                (_, KeyCode::Enter) => {
                    self.submit();
                    self.scroll_offset = 0;
                }
                (_, KeyCode::Backspace) => {
                    if self.cursor > 0 {
                        self.cursor -= 1;
                        self.input.remove(self.cursor);
                    }
                }
                (_, KeyCode::Delete) => {
                    if self.cursor < self.input.len() {
                        self.input.remove(self.cursor);
                    }
                }
                (_, KeyCode::Left) => {
                    if self.cursor > 0 {
                        self.cursor -= 1;
                    }
                }
                (_, KeyCode::Right) => {
                    if self.cursor < self.input.len() {
                        self.cursor += 1;
                    }
                }
                (_, KeyCode::Up) => self.scroll_up(1),
                (_, KeyCode::Down) => self.scroll_down(1),
                (_, KeyCode::PageUp) => self.scroll_up(10),
                (_, KeyCode::PageDown) => self.scroll_down(10),
                (_, KeyCode::Home) => self.cursor = 0,
                (_, KeyCode::End) => self.cursor = self.input.len(),
                (_, KeyCode::Char(c)) => {
                    self.input.insert(self.cursor, c);
                    self.cursor += 1;
                }
                _ => {}
            },
            Event::Mouse(MouseEvent { kind, .. }) => match kind {
                MouseEventKind::ScrollUp => self.scroll_up(3),
                MouseEventKind::ScrollDown => self.scroll_down(3),
                _ => {}
            },
            _ => {}
        }
    }

    fn draw(&self, frame: &mut Frame) {
        let chunks =
            Layout::vertical([Constraint::Min(1), Constraint::Length(3)]).split(frame.area());

        // --- Main content area ---
        let content: Vec<Line> = self
            .messages
            .iter()
            .map(|m| match m {
                Msg::User(s) => Line::from(Span::styled(
                    format!("> {}", s),
                    Style::default().fg(Color::White),
                )),
                Msg::Command(s) => {
                    Line::from(Span::styled(s.as_str(), Style::default().fg(Color::Green)))
                }
                Msg::System(s) => {
                    Line::from(Span::styled(s.as_str(), Style::default().fg(Color::Gray)))
                }
                Msg::Intro(s) => {
                    Line::from(Span::styled(s.as_str(), Style::default().fg(Color::Cyan)))
                }
            })
            .collect();

        let content_block = Block::default()
            .title(" TheGreatGrammatizator 0.0.1 ")
            .title_style(
                Style::default()
                    .fg(Color::Cyan)
                    .add_modifier(Modifier::BOLD),
            )
            .borders(Borders::ALL)
            .border_style(Style::default().fg(Color::DarkGray));

        let viewport_height = chunks[0].height.saturating_sub(2) as usize;
        let max_scroll = self.messages.len().saturating_sub(viewport_height) as u16;
        let base_scroll = max_scroll;
        let scroll = base_scroll
            .saturating_sub(self.scroll_offset)
            .min(max_scroll);

        let content_widget = Paragraph::new(content)
            .block(content_block)
            .wrap(Wrap { trim: false })
            .scroll((scroll, 0));

        frame.render_widget(content_widget, chunks[0]);

        // --- Input box ---
        let input_block = Block::default()
            .title(" > ")
            .title_style(Style::default().fg(Color::Green).bold())
            .borders(Borders::ALL)
            .border_style(Style::default().fg(Color::DarkGray));

        let input_line = Line::from(vec![
            Span::raw(&self.input[..self.cursor]),
            Span::styled(
                if self.cursor < self.input.len() {
                    &self.input[self.cursor..self.cursor + 1]
                } else {
                    " "
                },
                Style::default().bg(Color::White).fg(Color::Black),
            ),
            Span::raw(if self.cursor < self.input.len() {
                &self.input[self.cursor + 1..]
            } else {
                ""
            }),
        ]);

        let input_widget = Paragraph::new(input_line).block(input_block);
        frame.render_widget(input_widget, chunks[1]);
    }

    pub fn run(&mut self, mut terminal: Terminal<CrosstermBackend<io::Stdout>>) -> io::Result<()> {
        loop {
            terminal.draw(|frame| self.draw(frame))?;

            if self.should_quit {
                break;
            }

            if event::poll(Duration::from_millis(50))? {
                let ev = event::read()?;
                self.handle_event(ev);
            }

            self.tick_animation();
        }
        Ok(())
    }
}

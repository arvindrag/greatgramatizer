use crossterm::event::{self, Event, KeyCode, KeyModifiers, MouseEvent, MouseEventKind};
use ratatui::{
    Frame, Terminal,
    layout::{Constraint, Layout},
    prelude::CrosstermBackend,
    style::{Color, Modifier, Style},
    text::{Line, Span},
    widgets::{Block, Borders, Paragraph, Wrap},
};
use std::io;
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
        }
    }
    fn tell(&mut self, _msg: &str) {
        let idx = self.messages.len();
        self.messages.push(Msg::System("⠋ Thinking...".into()));
        self.animation = Some((idx, Instant::now()));
    }

    fn tick_animation(&mut self) {
        if let Some((idx, started)) = self.animation {
            let elapsed = started.elapsed();
            if elapsed >= Duration::from_secs(3) {
                self.messages[idx] = Msg::System("not found".into());
                self.animation = None;
            } else {
                const FRAMES: &[&str] = &["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
                let frame = FRAMES[(elapsed.as_millis() / 100) as usize % FRAMES.len()];
                self.messages[idx] = Msg::System(format!("{} Thinking...", frame));
            }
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

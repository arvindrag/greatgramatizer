mod app;

use app::App;
use std::io;

use crossterm::{
    ExecutableCommand,
    event::EnableMouseCapture,
    terminal::{EnterAlternateScreen, LeaveAlternateScreen, disable_raw_mode, enable_raw_mode},
};
use ratatui::{Terminal, backend::CrosstermBackend};

fn main() -> io::Result<()> {
    io::stdout()
        .execute(EnterAlternateScreen)?
        .execute(EnableMouseCapture)?;
    enable_raw_mode()?;

    let backend = CrosstermBackend::new(io::stdout());
    let terminal = Terminal::new(backend)?;
    let mut app = App::new();
    let result = app.run(terminal);

    disable_raw_mode()?;
    io::stdout()
        .execute(crossterm::event::DisableMouseCapture)?
        .execute(LeaveAlternateScreen)?;

    result
}

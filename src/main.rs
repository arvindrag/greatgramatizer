mod ai;
mod app;
mod gramatizer;

use app::App;
use std::io;
use std::path::PathBuf;

use crossterm::{
    ExecutableCommand,
    event::EnableMouseCapture,
    terminal::{EnterAlternateScreen, LeaveAlternateScreen, disable_raw_mode, enable_raw_mode},
};
use ratatui::{Terminal, backend::CrosstermBackend};

fn main() -> io::Result<()> {
    let path: PathBuf = std::env::args()
        .nth(1)
        .map(PathBuf::from)
        .unwrap_or_else(|| std::env::current_dir().expect("cannot determine working directory"));

    io::stdout()
        .execute(EnterAlternateScreen)?
        .execute(EnableMouseCapture)?;
    enable_raw_mode()?;

    let backend = CrosstermBackend::new(io::stdout());
    let terminal = Terminal::new(backend)?;
    let mut app = App::new(path);
    let result = app.run(terminal);

    disable_raw_mode()?;
    io::stdout()
        .execute(crossterm::event::DisableMouseCapture)?
        .execute(LeaveAlternateScreen)?;

    result
}

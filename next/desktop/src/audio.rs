use std::ffi::{CString, c_char};

unsafe extern "C" {
    fn audio_start(url: *const c_char, muted: bool);
    fn audio_stop();
    fn audio_volume(level: f32);
    fn audio_pause(paused: bool);
    fn audio_duration() -> f64;
    fn audio_time() -> f64;
    fn audio_seek(seconds: f64);
    fn audio_state() -> i32;
}

#[derive(Debug, PartialEq, Clone, Copy)]
pub enum State {
    Ready,
    Loading,
    Playing,
    Paused,
    Failed,
    Ended,
}

pub fn start(url: &str) -> State {
    let Ok(url) = CString::new(url) else {
        return State::Failed;
    };
    unsafe { audio_start(url.as_ptr(), std::env::var_os("PLYR_MUTED").is_some()) };
    State::Loading
}

pub fn stop() {
    unsafe { audio_stop() }
}
pub fn pause(paused: bool) {
    unsafe { audio_pause(paused) }
}
pub fn seek(seconds: f64) {
    unsafe { audio_seek(seconds) }
}

pub fn snapshot() -> (State, f64, f64) {
    unsafe {
        let time = audio_time().max(0.);
        let duration = audio_duration().max(0.);
        let state = classify(audio_state(), time, duration);
        (state, time, duration)
    }
}

fn classify(status: i32, time: f64, duration: f64) -> State {
    match status {
        1 if duration.is_finite() && duration > 0. && time >= duration => State::Ended,
        1 => State::Playing,
        0 => State::Loading,
        2 if duration > 0. && time >= duration - 0.05 => State::Ended,
        2 => State::Paused,
        _ => State::Failed,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn advance_when_playback_clock_runs_past_end_after_seek() {
        assert_eq!(classify(1, 203., 198.96), State::Ended);
        assert_eq!(classify(1, 198.95, 198.96), State::Playing);
        assert_eq!(classify(1, 1., 0.), State::Playing);
        assert_eq!(classify(1, 1., f64::INFINITY), State::Playing);
    }

    #[test]
    fn only_advance_at_end() {
        assert_eq!(classify(2, 0., 0.), State::Paused);
        assert_eq!(classify(2, 5., 30.), State::Paused);
        assert_eq!(classify(0, 30., 30.), State::Loading);
        assert_eq!(classify(2, 30., 30.), State::Ended);
        assert_eq!(classify(-1, 30., 30.), State::Failed);
    }
}

pub fn volume(level: f32) {
    unsafe { audio_volume(level) }
}

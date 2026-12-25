// SPDX-License-Identifier: AGPL-3.0-or-later
//! Turns presses of the dictation key into recordings. Hold it to talk, or tap it twice to
//! talk hands-free until the next tap. Knows nothing about audio or the real clock.

use std::time::{Duration, Instant};

/// Shorter presses are taps, not speech.
const TAP: Duration = Duration::from_millis(250);
/// How soon the second tap has to follow the first.
const DOUBLE_TAP: Duration = Duration::from_millis(400);

/// What the recorder has to do.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    Start,
    /// Keep recording, now without the key.
    HandsFree,
    /// Stop and type what was said.
    Finish,
    /// Stop and throw the recording away.
    Cancel,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum State {
    Off,
    Holding {
        since: Instant,
    },
    /// Recording already, so that no words are lost if the second tap comes.
    Tapped {
        at: Instant,
    },
    HandsFree {
        since: Instant,
    },
}

#[derive(Debug)]
pub struct Gesture {
    state: State,
    /// Some systems repeat the press while a key is held.
    down: bool,
    /// Hands-free recordings end by themselves after this long.
    limit: Duration,
}

impl Gesture {
    pub fn new(limit: Duration) -> Self {
        Self {
            state: State::Off,
            down: false,
            limit,
        }
    }

    /// The key went down or came up. `at` is when that happened, which can be a while ago:
    /// opening a microphone takes time. Call [`Gesture::tick`] with the same time first.
    pub fn key(&mut self, down: bool, at: Instant) -> Option<Action> {
        if std::mem::replace(&mut self.down, down) == down {
            return None;
        }
        let (state, action) = match (self.state, down) {
            (State::Off, true) => (State::Holding { since: at }, Action::Start),
            (State::Tapped { .. }, true) => (State::HandsFree { since: at }, Action::HandsFree),
            (State::HandsFree { .. }, true) => (State::Off, Action::Finish),
            (State::Holding { since }, false) if at.duration_since(since) < TAP => {
                self.state = State::Tapped { at };
                return None;
            }
            (State::Holding { .. }, false) => (State::Off, Action::Finish),
            _ => return None,
        };
        self.state = state;
        Some(action)
    }

    /// Time passed without a key.
    pub fn tick(&mut self, now: Instant) -> Option<Action> {
        let action = match self.state {
            State::Tapped { at } if now.duration_since(at) > DOUBLE_TAP => Action::Cancel,
            State::HandsFree { since } if now.duration_since(since) >= self.limit => Action::Finish,
            _ => return None,
        };
        self.state = State::Off;
        Some(action)
    }

    /// The recording could not start.
    pub fn reset(&mut self) {
        self.state = State::Off;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Plays key events, given in milliseconds, and then lets time pass until `end`.
    fn play(keys: &[(u64, bool)], end: u64) -> Vec<(u64, Action)> {
        let start = Instant::now();
        let mut gesture = Gesture::new(Duration::from_secs(60));
        let mut actions = Vec::new();
        for ms in 0..=end {
            let now = start + Duration::from_millis(ms);
            actions.extend(gesture.tick(now).map(|a| (ms, a)));
            for &(_, down) in keys.iter().filter(|(at, _)| *at == ms) {
                actions.extend(gesture.key(down, now).map(|a| (ms, a)));
            }
        }
        actions
    }

    #[test]
    fn holding_records_until_release() {
        assert_eq!(
            play(&[(0, true), (900, false)], 2000),
            [(0, Action::Start), (900, Action::Finish)]
        );
    }

    #[test]
    fn a_single_tap_types_nothing() {
        assert_eq!(
            play(&[(0, true), (100, false)], 2000),
            [(0, Action::Start), (501, Action::Cancel)]
        );
    }

    #[test]
    fn two_taps_record_until_the_next_one() {
        let keys = [
            (0, true),
            (100, false),
            (300, true),
            (400, false),
            (9000, true),
            (9100, false),
        ];
        assert_eq!(
            play(&keys, 12_000),
            [
                (0, Action::Start),
                (300, Action::HandsFree),
                (9000, Action::Finish)
            ]
        );
    }

    #[test]
    fn two_slow_taps_are_two_single_taps() {
        let keys = [(0, true), (100, false), (700, true), (800, false)];
        assert_eq!(
            play(&keys, 2000),
            [
                (0, Action::Start),
                (501, Action::Cancel),
                (700, Action::Start),
                (1201, Action::Cancel)
            ]
        );
    }

    #[test]
    fn key_repeat_does_not_end_hands_free() {
        let keys = [
            (0, true),
            (100, false),
            (300, true),
            (800, true),
            (830, true),
        ];
        assert_eq!(
            play(&keys, 2000),
            [(0, Action::Start), (300, Action::HandsFree)]
        );
    }

    #[test]
    fn a_forgotten_recording_ends_by_itself() {
        let keys = [(0, true), (100, false), (300, true), (400, false)];
        assert_eq!(play(&keys, 70_000).last(), Some(&(60_300, Action::Finish)));
    }

    #[test]
    fn a_failed_start_does_not_arm_the_double_tap() {
        let now = Instant::now();
        let mut gesture = Gesture::new(Duration::from_secs(60));
        assert_eq!(gesture.key(true, now), Some(Action::Start));
        gesture.reset();
        assert_eq!(gesture.key(false, now), None);
        assert_eq!(gesture.key(true, now), Some(Action::Start));
    }
}

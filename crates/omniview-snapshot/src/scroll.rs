//! The course of a scrolling capture: when the screen area is looked at, when the wheel is
//! turned for the user, and when it is over. Time and frames are handed in; nothing here knows
//! a window system.
//!
//! While it runs, the area is looked at several times a second. With the pointer inside it the
//! wheel is turned a notch at a time, and only the frame seen just before each notch goes into
//! the picture: by then whatever the notch before set in motion has come to rest. Without the
//! pointer inside, or where the wheel cannot be turned for the user, a frame goes in once the
//! area has come to rest by itself, so that scrolling by hand is followed too.

use crate::stitch::{StitchOutcome, Stitcher, MAX_STITCH_PIXELS};
use omniview_core::AppError;

/// After starting or continuing, the area is first looked at this many milliseconds later:
/// whatever covered it has to be gone from the screen.
pub const SETTLE_MS: u64 = 300;
/// Milliseconds between two looks at the area.
pub const WATCH_MS: u64 = 212;
/// Milliseconds between two notches of the wheel.
pub const WHEEL_MS: u64 = 850;
/// Milliseconds from starting, continuing or the pointer entering the area to the next notch.
pub const WHEEL_DELAY_MS: u64 = 500;
/// The end is reached when this many notches in a row moved nothing.
const NOTCHES_WITHOUT_MOVE: u32 = 2;
/// An area that does not come to rest goes into the picture every this many looks.
const RESTLESS_LOOKS: u32 = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScrollState {
    /// The area is being looked at and, with the pointer inside it, scrolled.
    Running,
    /// Stopped by the user, or not started yet.
    Paused,
    /// Stopped by itself: turning the wheel moves nothing any more.
    AtEnd,
    /// Stopped by itself: the picture is as long as it may get.
    Full,
}

/// What a step asks for and reports.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ScrollStep {
    /// Turn the wheel one notch down now.
    pub wheel: bool,
    /// The picture grew or the state changed.
    pub changed: bool,
}

/// A scrolling capture of a screen area of a fixed size.
pub struct ScrollCapture {
    stitcher: Stitcher,
    state: ScrollState,
    /// The wheel cannot be turned for the user: the picture follows scrolling by hand only.
    manual: bool,
    /// The latest look at the area, and the one before it.
    frame: Vec<u8>,
    previous: Vec<u8>,
    looked: bool,
    /// What the latest look showed is in the picture.
    taken: bool,
    /// Looks in a row that differed from the one before.
    restless: u32,
    next_look_at: u64,
    next_wheel_at: u64,
    pointer_was_inside: bool,
    /// Notches since something last moved.
    idle_notches: u32,
    revision: u64,
}

impl ScrollCapture {
    /// A capture of an area of `width` by `height` pixels, not running yet. `manual`: the
    /// wheel is never turned, see [`ScrollCapture::step`].
    pub fn new(width: u32, height: u32, manual: bool) -> Result<Self, AppError> {
        Self::with_limit(width, height, manual, MAX_STITCH_PIXELS)
    }

    /// As [`ScrollCapture::new`], with another limit for the size of the picture.
    pub fn with_limit(
        width: u32,
        height: u32,
        manual: bool,
        max_pixels: u64,
    ) -> Result<Self, AppError> {
        let stitcher = Stitcher::with_limit(width, height, max_pixels)?;
        let frame_bytes = (width as usize) * (height as usize) * 4;
        Ok(Self {
            stitcher,
            state: ScrollState::Paused,
            manual,
            frame: vec![0; frame_bytes],
            previous: vec![0; frame_bytes],
            looked: false,
            taken: false,
            restless: 0,
            next_look_at: 0,
            next_wheel_at: 0,
            pointer_was_inside: false,
            idle_notches: 0,
            revision: 0,
        })
    }

    pub fn state(&self) -> ScrollState {
        self.state
    }

    pub fn manual(&self) -> bool {
        self.manual
    }

    /// Width of the picture: that of the area.
    pub fn width(&self) -> u32 {
        self.stitcher.width()
    }

    /// Height of the picture so far; 0 before the first look.
    pub fn height(&self) -> u32 {
        self.stitcher.height()
    }

    /// Counts up whenever the picture or the state changes.
    pub fn revision(&self) -> u64 {
        self.revision
    }

    /// The picture so far, made smaller to fit; see [`Stitcher::preview`].
    pub fn preview(
        &self,
        max_width: u32,
        max_height: u32,
    ) -> Result<Option<(u32, u32, Vec<u8>)>, AppError> {
        self.stitcher.preview(max_width, max_height)
    }

    /// The picture so far: top-down RGBA rows.
    pub fn rgba(&self) -> &[u8] {
        self.stitcher.rgba()
    }

    /// The finished picture: width, height and top-down RGBA rows.
    pub fn into_picture(self) -> (u32, u32, Vec<u8>) {
        self.stitcher.into_picture()
    }

    /// Starts or continues at the time `now`, in milliseconds. A full picture cannot go on.
    pub fn resume(&mut self, now: u64) {
        if matches!(self.state, ScrollState::Running | ScrollState::Full) {
            return;
        }
        self.state = ScrollState::Running;
        self.next_look_at = now + SETTLE_MS;
        self.next_wheel_at = now + WHEEL_DELAY_MS;
        // The delay above is the one a pointer that is inside already waits for.
        self.pointer_was_inside = true;
        self.idle_notches = 0;
        self.restless = 0;
        self.revision += 1;
    }

    /// Fills `self.frame` with what the area shows now and notes whether that is new.
    fn look(
        &mut self,
        look: impl FnOnce(&mut [u8]) -> Result<(), AppError>,
    ) -> Result<bool, AppError> {
        std::mem::swap(&mut self.frame, &mut self.previous);
        if let Err(err) = look(&mut self.frame) {
            // The buffer may be half written: it must not pass for the area at rest.
            self.looked = false;
            return Err(err);
        }
        let same = self.looked && self.frame == self.previous;
        self.looked = true;
        if same {
            self.restless = 0;
        } else {
            self.restless += 1;
            self.taken = false;
        }
        Ok(same)
    }

    /// Puts the latest look into the picture. Returns what that did.
    fn take(&mut self) -> Result<StitchOutcome, AppError> {
        let outcome = self.stitcher.push(&self.frame)?;
        self.taken = true;
        self.restless = 0;
        if outcome == StitchOutcome::Full {
            self.state = ScrollState::Full;
        }
        Ok(outcome)
    }

    /// Stops a running capture. The area is looked at once more, so that the picture ends
    /// with what is on screen. Returns whether anything changed.
    pub fn pause(
        &mut self,
        look: impl FnOnce(&mut [u8]) -> Result<(), AppError>,
    ) -> Result<bool, AppError> {
        if self.state != ScrollState::Running {
            return Ok(false);
        }
        self.state = ScrollState::Paused;
        self.revision += 1;
        self.look(look)?;
        if !self.taken {
            self.take()?;
        }
        Ok(true)
    }

    /// One step of a running capture at the time `now`, in milliseconds; to be called a few
    /// times as often as the area is looked at. `pointer_inside`: the pointer is over the
    /// area, which is what lets the wheel turn. `look` fills a buffer with the area as
    /// top-down RGBA; it is called only when a look is due.
    pub fn step(
        &mut self,
        now: u64,
        pointer_inside: bool,
        look: impl FnOnce(&mut [u8]) -> Result<(), AppError>,
    ) -> Result<ScrollStep, AppError> {
        let mut step = ScrollStep::default();
        if self.state != ScrollState::Running || now < self.next_look_at {
            return Ok(step);
        }
        self.next_look_at = now + WATCH_MS;
        let same = self.look(look)?;

        let turning = !self.manual && pointer_inside;
        if turning && !self.pointer_was_inside {
            self.next_wheel_at = self.next_wheel_at.max(now + WHEEL_DELAY_MS);
        }
        self.pointer_was_inside = pointer_inside;
        let wheel_due = turning && now >= self.next_wheel_at;

        // Between two notches the area is in motion or about to be: its frames wait.
        let wanted = if self.stitcher.height() == 0 || wheel_due {
            true
        } else {
            !turning && (same || self.restless >= RESTLESS_LOOKS)
        };
        if wanted && !self.taken {
            let outcome = self.take()?;
            if outcome.moved() {
                self.idle_notches = 0;
            }
            step.changed = matches!(
                outcome,
                StitchOutcome::Started
                    | StitchOutcome::Moved(_)
                    | StitchOutcome::Jumped
                    | StitchOutcome::Full
            );
        }

        if wheel_due && self.state == ScrollState::Running {
            if self.idle_notches >= NOTCHES_WITHOUT_MOVE {
                self.state = ScrollState::AtEnd;
                step.changed = true;
            } else {
                step.wheel = true;
                self.idle_notches += 1;
                self.next_wheel_at = now + WHEEL_MS;
            }
        }
        // While the wheel is being turned, only the frame before the next notch counts.
        if turning && self.next_wheel_at > now {
            self.next_look_at = self.next_wheel_at;
        }
        if step.changed {
            self.revision += 1;
        }
        Ok(step)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::stitch::testing::{assert_picture, frame, rows, WIDTH};

    const HEIGHT: usize = 80;
    /// What one notch of the wheel scrolls the page by.
    const NOTCH: usize = 30;
    /// The steps of the capture are this far apart.
    const STEP_MS: u64 = 53;

    /// A page in a window, and a capture watching it.
    struct Desk {
        capture: ScrollCapture,
        /// How far the page is scrolled, and how far it can be.
        offset: usize,
        max_offset: usize,
        now: u64,
        pointer_inside: bool,
        /// When the wheel was turned.
        wheels: Vec<u64>,
        looks: usize,
    }

    impl Desk {
        fn new(page_rows: usize, manual: bool) -> Self {
            Self {
                capture: ScrollCapture::new(WIDTH as u32, HEIGHT as u32, manual).expect("capture"),
                offset: 0,
                max_offset: page_rows - HEIGHT,
                now: 0,
                pointer_inside: true,
                wheels: Vec::new(),
                looks: 0,
            }
        }

        /// Lets `ms` milliseconds pass.
        fn run(&mut self, ms: u64) {
            let until = self.now + ms;
            while self.now < until {
                self.now += STEP_MS;
                let offset = self.offset;
                let looks = &mut self.looks;
                let step = self
                    .capture
                    .step(self.now, self.pointer_inside, |buffer| {
                        *looks += 1;
                        buffer.copy_from_slice(&frame(offset, HEIGHT));
                        Ok(())
                    })
                    .expect("step");
                if step.wheel {
                    self.wheels.push(self.now);
                    self.offset = (self.offset + NOTCH).min(self.max_offset);
                }
            }
        }

        fn pause(&mut self) -> bool {
            let offset = self.offset;
            self.capture
                .pause(|buffer| {
                    buffer.copy_from_slice(&frame(offset, HEIGHT));
                    Ok(())
                })
                .expect("pause")
        }
    }

    #[test]
    fn scrolls_a_page_to_its_end_and_stops_by_itself() {
        let mut desk = Desk::new(400, false);
        assert_eq!(desk.capture.state(), ScrollState::Paused);
        desk.run(1000);
        assert_eq!(
            (desk.looks, desk.capture.height()),
            (0, 0),
            "not started yet"
        );

        let started = desk.now;
        desk.capture.resume(started);
        desk.run(250);
        assert_eq!(
            desk.looks, 0,
            "the area is left alone until it is uncovered"
        );
        desk.run(100);
        assert_eq!((desk.looks, desk.capture.height()), (1, 80));
        assert!(desk.wheels.is_empty());

        desk.run(20_000);
        assert_eq!(desk.capture.state(), ScrollState::AtEnd);
        // The whole page, pixel for pixel.
        assert_eq!((desk.capture.width(), desk.capture.height()), (64, 400));
        assert_picture(desk.capture.rgba(), &rows(0, 400));
        // Eleven notches reach the end (ten whole ones and a rest), two more show it.
        assert_eq!(desk.wheels.len(), 13);
        let first = desk.wheels[0] - started;
        assert!(
            (WHEEL_DELAY_MS..WHEEL_DELAY_MS + STEP_MS).contains(&first),
            "{first}"
        );
        for pair in desk.wheels.windows(2) {
            let apart = pair[1] - pair[0];
            assert!((WHEEL_MS..WHEEL_MS + STEP_MS).contains(&apart), "{apart}");
        }
        // One look per notch, the first one, and the one that found the end.
        assert_eq!(desk.looks, 15);
        // Nothing happens after the end.
        let (looks, revision) = (desk.looks, desk.capture.revision());
        desk.run(3000);
        assert_eq!((desk.looks, desk.capture.revision()), (looks, revision));

        // Continuing at the end stops again after two notches.
        desk.capture.resume(desk.now);
        desk.run(5000);
        assert_eq!(desk.capture.state(), ScrollState::AtEnd);
        assert_eq!(desk.wheels.len(), 15);
        let (width, height, picture) = desk.capture.into_picture();
        assert_eq!((width, height), (64, 400));
        assert_picture(&picture, &rows(0, 400));
    }

    #[test]
    fn turns_the_wheel_only_while_the_pointer_is_inside() {
        let mut desk = Desk::new(1000, false);
        desk.pointer_inside = false;
        desk.capture.resume(0);
        desk.run(3000);
        assert!(desk.wheels.is_empty());
        assert_eq!(desk.capture.height(), 80);

        // Scrolled by hand meanwhile: taken once the area has come to rest.
        desk.offset = 45;
        desk.run(1000);
        assert_picture(desk.capture.rgba(), &rows(0, 125));
        assert!(desk.wheels.is_empty());

        // The pointer comes in: the first notch follows half a second after that is seen.
        desk.pointer_inside = true;
        let entered = desk.now;
        desk.run(3000);
        let first = desk.wheels[0] - entered;
        assert!(
            (WHEEL_DELAY_MS..WHEEL_DELAY_MS + WATCH_MS + 2 * STEP_MS).contains(&first),
            "{first}"
        );
        assert_eq!(desk.wheels.len(), 3);

        // It leaves: no more notches, and what the last one moved is still taken.
        desk.pointer_inside = false;
        desk.run(3000);
        assert_eq!(desk.wheels.len(), 3);
        assert_eq!(desk.offset, 135);
        assert_picture(desk.capture.rgba(), &rows(0, 215));
        assert_eq!(desk.capture.state(), ScrollState::Running);
    }

    #[test]
    fn follows_scrolling_by_hand_where_the_wheel_cannot_be_turned() {
        let mut desk = Desk::new(1000, true);
        assert!(desk.capture.manual());
        desk.capture.resume(0);
        for _ in 0..6 {
            desk.run(700);
            desk.offset += 37;
        }
        desk.run(1500);
        assert!(desk.wheels.is_empty());
        // Never taken for the end, however long nothing moves.
        assert_eq!(desk.capture.state(), ScrollState::Running);
        assert_picture(desk.capture.rgba(), &rows(0, 80 + 6 * 37));

        // A page that never comes to rest is taken every few looks all the same.
        let before = desk.capture.height();
        for _ in 0..12 {
            desk.offset += 5;
            desk.run(WATCH_MS);
        }
        desk.run(1500);
        assert_eq!(desk.capture.height(), before + 60);
        assert_picture(desk.capture.rgba(), &rows(0, 80 + 6 * 37 + 60));
    }

    #[test]
    fn pausing_takes_what_is_on_screen_and_continuing_picks_up_from_there() {
        let mut desk = Desk::new(1000, false);
        desk.capture.resume(0);
        desk.run(1500);
        assert_eq!(desk.wheels.len(), 2);
        // The second notch has moved the page, but its frame has not been taken yet.
        assert_eq!((desk.offset, desk.capture.height()), (60, 110));
        let revision = desk.capture.revision();
        assert!(desk.pause());
        assert_eq!(desk.capture.state(), ScrollState::Paused);
        assert_picture(desk.capture.rgba(), &rows(0, 140));
        assert!(desk.capture.revision() > revision);
        assert!(!desk.pause(), "already paused");

        // Paused: nothing is looked at, nothing scrolls.
        let looks = desk.looks;
        desk.offset = 100;
        desk.run(3000);
        assert_eq!((desk.looks, desk.wheels.len()), (looks, 2));

        // Continuing finds the page where it was left: what it shows by the time of the next
        // notch goes into the picture, and on it scrolls.
        let resumed = desk.now;
        desk.capture.resume(resumed);
        desk.run(450);
        assert_eq!((desk.wheels.len(), desk.capture.height()), (2, 140));
        desk.run(300);
        assert_picture(desk.capture.rgba(), &rows(0, 180));
        assert_eq!(desk.wheels.len(), 3);
        assert!(desk.wheels[2] - resumed >= WHEEL_DELAY_MS);
    }

    #[test]
    fn stops_when_the_picture_is_as_long_as_it_may_get() {
        // Room for 200 rows.
        let mut desk = Desk::new(1000, false);
        desk.capture = ScrollCapture::with_limit(WIDTH as u32, HEIGHT as u32, false, 64 * 200)
            .expect("capture");
        desk.capture.resume(0);
        desk.run(10_000);
        assert_eq!(desk.capture.state(), ScrollState::Full);
        assert_eq!(desk.capture.height(), 200);
        assert_picture(desk.capture.rgba(), &rows(0, 200));
        // Four notches fit; the fifth was turned before its frame showed there is no room.
        assert_eq!(desk.wheels.len(), 5);
        // A full picture does not go on.
        desk.capture.resume(desk.now);
        assert_eq!(desk.capture.state(), ScrollState::Full);
        desk.run(3000);
        assert_eq!(desk.wheels.len(), 5);

        assert!(ScrollCapture::new(0, 80, false).is_err());
    }

    #[test]
    fn a_look_that_fails_is_reported_and_not_taken_for_the_area() {
        let mut capture = ScrollCapture::new(WIDTH as u32, HEIGHT as u32, false).expect("capture");
        capture.resume(0);
        let failed = capture.step(400, true, |_| Err(AppError::internal("no screen")));
        assert!(failed.is_err());
        assert_eq!(capture.height(), 0);
        // The next look works and starts the picture.
        let step = capture
            .step(700, true, |buffer| {
                buffer.copy_from_slice(&frame(0, HEIGHT));
                Ok(())
            })
            .expect("step");
        assert!(step.changed);
        assert_eq!(capture.height(), 80);
    }
}

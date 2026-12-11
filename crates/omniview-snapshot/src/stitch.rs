//! Stitching of a scrolling capture: frames of the same screen area, taken while its content
//! scrolls up, are joined into one long picture.
//!
//! Consecutive frames are compared row by row. Rows that stay where they are at the top and at
//! the bottom (a sticky header, a status bar) are left alone; between them the content of the
//! new frame is looked for further up in the frame before, and the rows that came into view
//! are added to the picture. What is in the picture is never painted over: a frame that only
//! changed in place, as a blinking caret or a playing video does, adds nothing. Nothing here
//! knows how the frames were made.

use crate::scale::resize_rgba;
use omniview_core::AppError;

/// Each row is fingerprinted in this many bands from left to right, and a band of a row is the
/// unit of evidence. Content in a narrow column then still counts for all it shows, and what
/// moves on its own in a narrow strip, such as the thumb of a scroll bar, spoils little.
const BANDS: usize = 8;
/// A row has kept its place when no more than this many of its bands changed: the thumb of a
/// scroll bar passes through rows that otherwise stand still.
const BANDS_THAT_MAY_CHANGE: usize = 1;
/// Square of the number of standard deviations by which the share of agreeing evidence is
/// lowered before shifts are compared: little evidence that agrees fully must not beat a lot
/// that agrees mostly. With 16, full agreement needs 16 pieces to be believed at all.
const CAUTION: f64 = 16.0;
/// A shift is believed when at least this share of the evidence, lowered as above, agrees.
/// The rest may differ: the row under the pointer is often highlighted, a sticky bar stays.
const SHARE_TO_BELIEVE: f64 = 0.5;
/// Less agreement is enough for a shift that stands alone: one with this share at least, and
/// `LONE_PEAK_FACTOR` times the share of every shift that is not right next to it. A picture
/// that plays while the page scrolls spoils much of the evidence, but favours no other shift;
/// the rows of a list that look alike favour several.
const SHARE_OF_A_LONE_PEAK: f64 = 0.25;
const LONE_PEAK_FACTOR: f64 = 3.0;
/// Shifts this close to the best one are not held against it.
const PEAK_WIDTH: usize = 2;
/// A shift without a single disagreement, with at least this share after lowering, is
/// preferred to any shift with disagreements.
const SHARE_TO_PREFER_EXACT: f64 = 0.9;
/// With this much evidence in rows that kept their place, a frame whose remaining rows cannot
/// be found in the frame before is taken as changed in place rather than as scrolled out of
/// sight.
const EVIDENCE_OF_STANDING_STILL: usize = 64;

/// The largest long picture, in pixels: 160 MB of RGBA.
pub const MAX_STITCH_PIXELS: u64 = 40_000_000;
/// Also bound the row index and preview work for very narrow selections.
const MAX_HEIGHT: usize = 32_768;

type RowPrint = [u64; BANDS];

/// What a frame did to the picture.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StitchOutcome {
    /// The first frame: the picture begins with it.
    Started,
    /// The content moved up by this many rows, which were added.
    Moved(u32),
    /// Nothing changed since the frame before.
    Still,
    /// Something changed without moving: an animation, a caret, a picture that finished
    /// loading. Nothing was added; later frames are compared with this one.
    Changed,
    /// The frame shares nothing with the one before, as after scrolling too far at once. Its
    /// moving part was added whole: nothing is repeated, but something in between is missing.
    Jumped,
    /// The picture is as long as it may get; the frame was not added.
    Full,
}

impl StitchOutcome {
    /// Whether the content moved, by a known distance or out of sight.
    pub fn moved(self) -> bool {
        matches!(self, StitchOutcome::Moved(_) | StitchOutcome::Jumped)
    }
}

/// Joins the frames of a scrolling capture. All frames have the size given at the start.
pub struct Stitcher {
    width: usize,
    height: usize,
    /// The picture so far: top-down RGBA rows.
    picture: Vec<u8>,
    /// Fingerprints of the rows of the latest frame.
    last: Vec<RowPrint>,
    max_pixels: u64,
}

fn fingerprint(row: &[u8], width: usize) -> RowPrint {
    let mut print = [0u64; BANDS];
    for (band, slot) in print.iter_mut().enumerate() {
        let from = width * band / BANDS * 4;
        let to = width * (band + 1) / BANDS * 4;
        // FNV-1a over whole pixels: cheap, and a changed pixel changes the result.
        let mut hash: u64 = 0xCBF2_9CE4_8422_2325;
        for px in row[from..to].as_chunks::<4>().0 {
            hash = (hash ^ u64::from(u32::from_le_bytes(*px))).wrapping_mul(0x0000_0100_0000_01B3);
        }
        *slot = hash;
    }
    print
}

fn changed_bands(a: &RowPrint, b: &RowPrint) -> usize {
    a.iter().zip(b).filter(|(x, y)| x != y).count()
}

/// The bands in which a row differs from the row above it, as bits. Only they tell where a
/// row came from: runs of equal rows (blank space, a flat background) fit anywhere.
fn telling_bands(row: &RowPrint, above: &RowPrint) -> u8 {
    row.iter()
        .zip(above)
        .enumerate()
        .fold(0, |bits, (band, (x, y))| bits | (u8::from(x != y) << band))
}

fn equal_bands(a: &RowPrint, b: &RowPrint) -> u8 {
    a.iter()
        .zip(b)
        .enumerate()
        .fold(0, |bits, (band, (x, y))| bits | (u8::from(x == y) << band))
}

/// The rows between those that kept their place at the top and at the bottom, as a range:
/// empty when every row kept its place.
fn moving_rows(before: &[RowPrint], after: &[RowPrint], may_change: usize) -> (usize, usize) {
    let height = after.len();
    let kept = |y: usize| changed_bands(&before[y], &after[y]) <= may_change;
    let top = (0..height).take_while(|&y| kept(y)).count();
    if top == height {
        return (height, height);
    }
    let below = (0..height - top)
        .take_while(|&i| kept(height - 1 - i))
        .count();
    (top, height - below)
}

/// The share of agreeing evidence, lowered the more the less evidence there is (the lower
/// end of a Wilson interval).
fn lowered_share(agreed: usize, told: usize) -> f64 {
    let n = told as f64;
    let share = agreed as f64 / n;
    let spread = (CAUTION * (share * (1.0 - share) / n + CAUTION / (4.0 * n * n))).sqrt();
    (share + CAUTION / (2.0 * n) - spread) / (1.0 + CAUTION / n)
}

/// How far the rows `top..bottom` moved up from `before` to `after`, if that can be told.
fn find_shift(before: &[RowPrint], after: &[RowPrint], top: usize, bottom: usize) -> Option<usize> {
    let span = bottom - top;
    let telling: Vec<u8> = (top..bottom)
        .map(|y| {
            if y > top {
                telling_bands(&after[y], &after[y - 1])
            } else {
                0
            }
        })
        .collect();
    // The lowered share of agreeing evidence for every shift; index 0 stands for a shift of 1.
    let mut shares = vec![0f64; span.saturating_sub(1)];
    // (exact and well founded, lowered share, shift)
    let mut best: Option<(bool, f64, usize)> = None;
    for (slot, shift) in shares.iter_mut().zip(1..span) {
        let mut told = 0usize;
        let mut agreed = 0usize;
        let now = &after[top..bottom - shift];
        let then = &before[top + shift..bottom];
        for ((&tells, row), old) in telling.iter().zip(now).zip(then) {
            if tells != 0 {
                told += tells.count_ones() as usize;
                agreed += (tells & equal_bands(row, old)).count_ones() as usize;
            }
        }
        if told == 0 {
            continue;
        }
        let share = lowered_share(agreed, told);
        *slot = share;
        let exact = agreed == told && share >= SHARE_TO_PREFER_EXACT;
        let better = match best {
            None => true,
            Some((best_exact, best_share, _)) => {
                (exact && !best_exact) || (exact == best_exact && share > best_share)
            }
        };
        if better {
            best = Some((exact, share, shift));
        }
    }
    let (_, share, shift) = best?;
    if share >= SHARE_TO_BELIEVE {
        return Some(shift);
    }
    let alone = shares
        .iter()
        .zip(1..span)
        .all(|(&other, at)| at.abs_diff(shift) <= PEAK_WIDTH || other * LONE_PEAK_FACTOR <= share);
    (share >= SHARE_OF_A_LONE_PEAK && alone).then_some(shift)
}

/// How much the rows outside `top..bottom` tell: bands that differ from the row above.
fn evidence_outside(prints: &[RowPrint], top: usize, bottom: usize) -> usize {
    (1..prints.len())
        .filter(|&y| y < top || y >= bottom)
        .map(|y| telling_bands(&prints[y], &prints[y - 1]).count_ones() as usize)
        .sum()
}

impl Stitcher {
    /// A stitcher for frames of `width` by `height`.
    pub fn new(width: u32, height: u32) -> Result<Self, AppError> {
        Self::with_limit(width, height, MAX_STITCH_PIXELS)
    }

    /// As [`Stitcher::new`], with another limit for the size of the picture.
    pub fn with_limit(width: u32, height: u32, max_pixels: u64) -> Result<Self, AppError> {
        if width == 0 || height == 0 {
            return Err(AppError::internal("a scrolling capture needs a frame size"));
        }
        if height as usize > MAX_HEIGHT
            || u64::from(width) * u64::from(height) > max_pixels.min(MAX_STITCH_PIXELS)
        {
            return Err(AppError::internal(
                "the frame is larger than the long picture may get",
            ));
        }
        Ok(Self {
            width: width as usize,
            height: height as usize,
            picture: Vec::new(),
            last: Vec::new(),
            max_pixels: max_pixels.min(MAX_STITCH_PIXELS),
        })
    }

    pub fn width(&self) -> u32 {
        self.width as u32
    }

    /// Height of the frames.
    pub fn frame_height(&self) -> u32 {
        self.height as u32
    }

    /// Height of the picture so far.
    pub fn height(&self) -> u32 {
        (self.picture.len() / (self.width * 4)) as u32
    }

    /// The picture so far: top-down RGBA rows.
    pub fn rgba(&self) -> &[u8] {
        &self.picture
    }

    /// The finished picture: width, height and top-down RGBA rows.
    pub fn into_picture(self) -> (u32, u32, Vec<u8>) {
        let (width, height) = (self.width(), self.height());
        (width, height, self.picture)
    }

    fn fits(&self, more_rows: usize) -> bool {
        let rows = self.picture.len() / (self.width * 4) + more_rows;
        rows <= MAX_HEIGHT && (rows as u64) * (self.width as u64) <= self.max_pixels
    }

    /// Ends the picture with `rows`, in place of its last `replaced` rows.
    fn append(&mut self, replaced: usize, rows: &[u8]) {
        let keep = self.picture.len() - replaced * self.width * 4;
        self.picture.truncate(keep);
        let free = self.picture.capacity() - self.picture.len();
        if free < rows.len() {
            // Grows by a quarter at a time: doubling would hold twice a long picture.
            let step = (self.picture.len() / 4).max(self.width * self.height * 4);
            self.picture.reserve_exact(rows.len().max(step));
        }
        self.picture.extend_from_slice(rows);
    }

    /// Takes the next frame (top-down RGBA) and adds what is new in it to the picture.
    pub fn push(&mut self, rgba: &[u8]) -> Result<StitchOutcome, AppError> {
        let row_bytes = self.width * 4;
        if rgba.len() != row_bytes * self.height {
            return Err(AppError::internal("frame size differs from the stitcher's"));
        }
        let prints: Vec<RowPrint> = rgba
            .chunks_exact(row_bytes)
            .map(|row| fingerprint(row, self.width))
            .collect();
        if self.last.is_empty() {
            self.append(0, rgba);
            self.last = prints;
            return Ok(StitchOutcome::Started);
        }

        let height = self.height;
        let (mut top, mut bottom) = moving_rows(&self.last, &prints, BANDS_THAT_MAY_CHANGE);
        // Rows that changed in a single band everywhere: a narrow column of content that
        // moved, or something small that changed where it is. Looked at band by band.
        let narrow = top == height;
        if narrow {
            if self.last == prints {
                return Ok(StitchOutcome::Still);
            }
            (top, bottom) = moving_rows(&self.last, &prints, 0);
        }

        if let Some(shift) = find_shift(&self.last, &prints, top, bottom) {
            if !self.fits(shift) {
                return Ok(StitchOutcome::Full);
            }
            // The picture ends with the rows that kept their place at the bottom. The rows
            // that came into view go in above them; the frame's own bottom rows follow again.
            self.append(height - bottom, &rgba[(bottom - shift) * row_bytes..]);
            self.last = prints;
            return Ok(StitchOutcome::Moved(shift as u32));
        }

        // No shift can be told. Scrolled out of sight of the frame before, the frame is new
        // from its first moving row on. That is only believed when most of the frame changed
        // and little that tells anything stood still; everything else changed in place.
        let moving = bottom - top;
        let in_place = narrow
            || moving * 2 < height
            || evidence_outside(&prints, top, bottom) >= EVIDENCE_OF_STANDING_STILL;
        if in_place {
            self.last = prints;
            return Ok(StitchOutcome::Changed);
        }
        if !self.fits(moving) {
            return Ok(StitchOutcome::Full);
        }
        self.append(height - bottom, &rgba[top * row_bytes..]);
        self.last = prints;
        Ok(StitchOutcome::Jumped)
    }

    /// The picture so far, made smaller to fit into `max_width` by `max_height`; never larger
    /// than it is. `None` while there is no picture.
    pub fn preview(
        &self,
        max_width: u32,
        max_height: u32,
    ) -> Result<Option<(u32, u32, Vec<u8>)>, AppError> {
        let (width, height) = (self.width(), self.height());
        if height == 0 || max_width == 0 || max_height == 0 {
            return Ok(None);
        }
        // The smaller of the two ratios, kept as a fraction so that no rounding piles up.
        let (num, den) = if u64::from(max_width) * u64::from(height)
            <= u64::from(max_height) * u64::from(width)
        {
            (u64::from(max_width), u64::from(width))
        } else {
            (u64::from(max_height), u64::from(height))
        };
        if num >= den {
            return Ok(Some((width, height, self.picture.clone())));
        }
        let scaled_width = ((u64::from(width) * num + den / 2) / den).max(1) as u32;
        let scaled_height = ((u64::from(height) * num + den / 2) / den).max(1) as u32;
        let rgba = resize_rgba(&self.picture, width, height, scaled_width, scaled_height)?;
        Ok(Some((scaled_width, scaled_height, rgba)))
    }
}

#[cfg(test)]
pub(crate) mod testing {
    //! A long page to scroll over, for the tests of this crate.

    pub(crate) const WIDTH: usize = 64;

    /// A row of the page: every row has its own pixels, and they differ from band to band.
    pub(crate) fn page_row(y: usize) -> Vec<u8> {
        (0..WIDTH)
            .flat_map(|x| {
                let v = (y * 37 + x * 11 + (x * y) % 29) as u8;
                [v, v.wrapping_mul(3), (y % 251) as u8, 255]
            })
            .collect()
    }

    pub(crate) fn flat_row(value: u8) -> Vec<u8> {
        (0..WIDTH)
            .flat_map(|_| [value, value, value, 255])
            .collect()
    }

    pub(crate) fn rows(from: usize, to: usize) -> Vec<u8> {
        (from..to).flat_map(page_row).collect()
    }

    /// The part of the page a window of `height` rows shows when scrolled to `offset`.
    pub(crate) fn frame(offset: usize, height: usize) -> Vec<u8> {
        rows(offset, offset + height)
    }

    /// Fails when two pictures of the page's width differ, naming the first row that does
    /// instead of printing megabytes of pixels.
    #[track_caller]
    pub(crate) fn assert_picture(actual: &[u8], expected: &[u8]) {
        let row = WIDTH * 4;
        assert_eq!(actual.len(), expected.len(), "pixel buffer length");
        assert_eq!(
            actual.len() / row,
            expected.len() / row,
            "rows in the picture"
        );
        let differing = actual
            .chunks_exact(row)
            .zip(expected.chunks_exact(row))
            .position(|(a, b)| a != b);
        assert_eq!(differing, None, "first row that differs");
    }
}

#[cfg(test)]
mod tests {
    use super::testing::*;
    use super::*;

    fn stitch(height: usize, frames: &[Vec<u8>]) -> (Vec<StitchOutcome>, Stitcher) {
        let mut stitcher = Stitcher::new(WIDTH as u32, height as u32).expect("stitcher");
        let outcomes = frames
            .iter()
            .map(|frame| stitcher.push(frame).expect("push"))
            .collect();
        (outcomes, stitcher)
    }

    #[test]
    fn joins_frames_scrolled_by_known_steps_into_the_page_itself() {
        // Steps of different sizes, as a wheel with smooth scrolling gives them.
        let offsets = [0usize, 30, 60, 100, 101, 140, 199];
        let frames: Vec<_> = offsets.iter().map(|&o| frame(o, 80)).collect();
        let (outcomes, stitcher) = stitch(80, &frames);
        assert_eq!(
            outcomes,
            vec![
                StitchOutcome::Started,
                StitchOutcome::Moved(30),
                StitchOutcome::Moved(30),
                StitchOutcome::Moved(40),
                StitchOutcome::Moved(1),
                StitchOutcome::Moved(39),
                StitchOutcome::Moved(59),
            ]
        );
        // Pixel for pixel the page from its top to the bottom of the last frame.
        assert_eq!(stitcher.height(), 279);
        assert_picture(stitcher.rgba(), &rows(0, 279));
        assert_eq!(stitcher.frame_height(), 80);
        let (width, height, picture) = stitcher.into_picture();
        assert_eq!((width, height, picture.len()), (64, 279, 64 * 279 * 4));
    }

    #[test]
    fn a_frame_that_did_not_move_adds_nothing() {
        let frames = vec![frame(0, 60), frame(25, 60), frame(25, 60), frame(25, 60)];
        let (outcomes, stitcher) = stitch(60, &frames);
        assert_eq!(
            outcomes,
            vec![
                StitchOutcome::Started,
                StitchOutcome::Moved(25),
                StitchOutcome::Still,
                StitchOutcome::Still,
            ]
        );
        assert_picture(stitcher.rgba(), &rows(0, 85));
        assert!(StitchOutcome::Moved(25).moved() && StitchOutcome::Jumped.moved());
        assert!(!StitchOutcome::Still.moved() && !StitchOutcome::Changed.moved());
    }

    #[test]
    fn keeps_a_fixed_header_and_footer_once_and_stitches_what_moves_between_them() {
        // 10 rows of header and 6 of footer stay; 64 rows of the page scroll between them.
        let header: Vec<u8> = (0..10).flat_map(|i| flat_row(200 + i)).collect();
        let footer: Vec<u8> = (0..6).flat_map(|i| flat_row(10 + i * 7)).collect();
        let window = |offset: usize| -> Vec<u8> {
            [header.clone(), frame(offset, 64), footer.clone()].concat()
        };
        let frames = vec![window(0), window(20), window(55), window(55), window(70)];
        let (outcomes, stitcher) = stitch(80, &frames);
        assert_eq!(
            outcomes,
            vec![
                StitchOutcome::Started,
                StitchOutcome::Moved(20),
                StitchOutcome::Moved(35),
                StitchOutcome::Still,
                StitchOutcome::Moved(15),
            ]
        );
        let expected = [header, rows(0, 134), footer].concat();
        assert_eq!(stitcher.height(), 150);
        assert_picture(stitcher.rgba(), &expected);
    }

    #[test]
    fn a_frame_scrolled_out_of_sight_of_the_last_one_is_added_whole() {
        // 50 rows high, scrolled by 50 and by 70: nothing in common with the frame before.
        let frames = vec![frame(0, 50), frame(50, 50), frame(120, 50), frame(130, 50)];
        let (outcomes, stitcher) = stitch(50, &frames);
        assert_eq!(
            outcomes,
            vec![
                StitchOutcome::Started,
                StitchOutcome::Jumped,
                StitchOutcome::Jumped,
                StitchOutcome::Moved(10),
            ]
        );
        // Nothing twice; rows 100..120 of the page were never seen.
        let expected = [rows(0, 100), rows(120, 180)].concat();
        assert_picture(stitcher.rgba(), &expected);
    }

    #[test]
    fn tolerates_a_highlighted_row_and_a_moving_scroll_bar() {
        // A strip at the right edge changes in every frame, like the thumb of a scroll bar, and
        // the rows under the pointer are tinted: other rows of the page each time.
        let disturbed = |offset: usize, mark: u8| -> Vec<u8> {
            let mut pixels = frame(offset, 90);
            for y in 0..90 {
                for x in WIDTH - 4..WIDTH {
                    pixels[(y * WIDTH + x) * 4] = mark.wrapping_add(y as u8);
                }
            }
            for y in 40..46 {
                for x in 0..WIDTH {
                    pixels[(y * WIDTH + x) * 4 + 1] ^= 0x55;
                }
            }
            pixels
        };
        let frames = vec![disturbed(0, 1), disturbed(33, 90), disturbed(70, 170)];
        let (outcomes, stitcher) = stitch(90, &frames);
        assert_eq!(
            outcomes,
            vec![
                StitchOutcome::Started,
                StitchOutcome::Moved(33),
                StitchOutcome::Moved(37),
            ]
        );
        // The page, but for the strip and the rows that were tinted in the first frame: rows
        // that come into view are taken from the bottom of a frame, away from the pointer.
        assert_eq!(stitcher.height(), 160);
        let clean = (WIDTH - 4) * 4;
        for (y, row) in stitcher
            .rgba()
            .as_chunks::<{ WIDTH * 4 }>()
            .0
            .iter()
            .enumerate()
        {
            if !(40..46).contains(&y) {
                assert_eq!(row[..clean], page_row(y)[..clean], "row {y}");
            }
        }
    }

    #[test]
    fn is_not_fooled_by_blank_space_around_a_little_content() {
        // A page that is blank but for a few lines: only those lines can tell how far it moved.
        let sparse = |y: usize| -> Vec<u8> {
            if (y / 4) % 9 == 3 {
                page_row(y)
            } else {
                flat_row(255)
            }
        };
        let window =
            |offset: usize| -> Vec<u8> { (offset..offset + 100).flat_map(sparse).collect() };
        let frames = vec![window(0), window(23), window(60)];
        let (outcomes, stitcher) = stitch(100, &frames);
        assert_eq!(
            outcomes,
            vec![
                StitchOutcome::Started,
                StitchOutcome::Moved(23),
                StitchOutcome::Moved(37),
            ]
        );
        let expected: Vec<u8> = (0..160).flat_map(sparse).collect();
        assert_picture(stitcher.rgba(), &expected);
    }

    #[test]
    fn follows_content_that_fills_a_narrow_column_only() {
        // Short lines at the left edge of a wide, otherwise blank area: one band of eight.
        let narrow = |y: usize| -> Vec<u8> {
            let mut row = flat_row(255);
            if y % 5 != 4 {
                row[..6 * 4].copy_from_slice(&page_row(y)[..6 * 4]);
            }
            row
        };
        let window =
            |offset: usize| -> Vec<u8> { (offset..offset + 70).flat_map(narrow).collect() };
        let frames = vec![window(0), window(18), window(18), window(49)];
        let (outcomes, stitcher) = stitch(70, &frames);
        assert_eq!(
            outcomes,
            vec![
                StitchOutcome::Started,
                StitchOutcome::Moved(18),
                StitchOutcome::Still,
                StitchOutcome::Moved(31),
            ]
        );
        let expected: Vec<u8> = (0..119).flat_map(narrow).collect();
        assert_picture(stitcher.rgba(), &expected);
    }

    #[test]
    fn what_changes_in_place_adds_nothing() {
        // Rows 30 to 60 of the page are a picture that plays: other pixels every time.
        let playing = |offset: usize, picture: usize| -> Vec<u8> {
            (offset..offset + 80)
                .flat_map(|y| {
                    if (30..60).contains(&y) {
                        page_row(5000 + picture * 100 + y)
                    } else {
                        page_row(y)
                    }
                })
                .collect()
        };
        let mut stitcher = Stitcher::new(WIDTH as u32, 80).expect("stitcher");
        assert_eq!(
            stitcher.push(&playing(0, 0)).expect("push"),
            StitchOutcome::Started
        );
        assert_eq!(
            stitcher.push(&playing(0, 1)).expect("push"),
            StitchOutcome::Changed
        );
        assert_eq!(
            stitcher.push(&playing(0, 2)).expect("push"),
            StitchOutcome::Changed
        );
        // Still the first frame: what is in the picture is not painted over.
        assert_picture(stitcher.rgba(), &playing(0, 0));
        // It keeps playing while the page scrolls on. More than half of what both frames show
        // differs, but the rest fits one shift only.
        assert_eq!(
            stitcher.push(&playing(26, 3)).expect("push"),
            StitchOutcome::Moved(26)
        );
        assert_eq!(stitcher.height(), 106);
        assert_picture(&stitcher.rgba()[80 * WIDTH * 4..], &rows(80, 106));

        // A caret blinking on an empty page: nothing to go by, and nothing is added.
        let caret = |on: bool| -> Vec<u8> {
            let mut pixels = flat_row(255).repeat(60);
            if on {
                for y in 20..34 {
                    pixels[(y * WIDTH + 9) * 4..(y * WIDTH + 10) * 4]
                        .copy_from_slice(&[0, 0, 0, 255]);
                }
            }
            pixels
        };
        let (outcomes, stitcher) = stitch(60, &[caret(true), caret(false), caret(true)]);
        assert_eq!(
            outcomes,
            vec![
                StitchOutcome::Started,
                StitchOutcome::Changed,
                StitchOutcome::Changed,
            ]
        );
        assert_eq!(stitcher.height(), 60);

        // A line appearing at the top of a blank frame cannot be placed either.
        let mut odd = flat_row(255).repeat(40);
        odd[..WIDTH * 4].copy_from_slice(&page_row(7));
        let (outcomes, stitcher) = stitch(40, &[flat_row(255).repeat(40), odd]);
        assert_eq!(
            outcomes,
            vec![StitchOutcome::Started, StitchOutcome::Changed]
        );
        assert_eq!(stitcher.height(), 40);
    }

    #[test]
    fn tells_rows_of_a_list_apart_that_differ_in_a_detail_only() {
        // Entries ten rows high that look alike but for a mark in one band of two rows.
        let entry_row = |y: usize| -> Vec<u8> {
            let mut row = page_row(y % 10);
            if y % 10 == 3 || y % 10 == 4 {
                let mark = page_row(900 + y / 10);
                row[24 * 4..30 * 4].copy_from_slice(&mark[24 * 4..30 * 4]);
            }
            row
        };
        let window =
            |offset: usize| -> Vec<u8> { (offset..offset + 100).flat_map(entry_row).collect() };
        // Three entries per step: one entry further up fits almost as well, but not exactly.
        let frames = vec![window(0), window(30), window(60), window(70)];
        let (outcomes, stitcher) = stitch(100, &frames);
        assert_eq!(
            outcomes,
            vec![
                StitchOutcome::Started,
                StitchOutcome::Moved(30),
                StitchOutcome::Moved(30),
                StitchOutcome::Moved(10),
            ]
        );
        let expected: Vec<u8> = (0..170).flat_map(entry_row).collect();
        assert_picture(stitcher.rgba(), &expected);
    }

    #[test]
    fn stops_adding_when_the_picture_is_as_long_as_it_may_get() {
        // Room for 100 rows of 64 pixels.
        let mut stitcher = Stitcher::with_limit(64, 40, 6400).expect("stitcher");
        assert_eq!(
            stitcher.push(&frame(0, 40)).expect("push"),
            StitchOutcome::Started
        );
        assert_eq!(
            stitcher.push(&frame(30, 40)).expect("push"),
            StitchOutcome::Moved(30)
        );
        assert_eq!(
            stitcher.push(&frame(60, 40)).expect("push"),
            StitchOutcome::Moved(30)
        );
        assert_eq!(stitcher.height(), 100);
        assert_eq!(
            stitcher.push(&frame(61, 40)).expect("push"),
            StitchOutcome::Full
        );
        assert_eq!(
            stitcher.push(&frame(200, 40)).expect("push"),
            StitchOutcome::Full
        );
        assert_eq!(stitcher.height(), 100);
        // A frame that did not move is still just that.
        assert_eq!(
            stitcher.push(&frame(60, 40)).expect("push"),
            StitchOutcome::Still
        );

        assert!(Stitcher::new(0, 40).is_err());
        assert!(Stitcher::with_limit(64, 40, 100).is_err());
        assert!(stitcher.push(&frame(0, 39)).is_err());
    }

    #[test]
    fn makes_a_preview_that_fits_without_enlarging() {
        let (_, stitcher) = stitch(60, &[frame(0, 60), frame(40, 60)]);
        assert_eq!((stitcher.width(), stitcher.height()), (64, 100));
        // Limited by the height: half the size.
        let (w, h, rgba) = stitcher.preview(200, 50).expect("preview").expect("some");
        assert_eq!((w, h, rgba.len()), (32, 50, 32 * 50 * 4));
        // Limited by the width.
        let (w, h, _) = stitcher.preview(16, 500).expect("preview").expect("some");
        assert_eq!((w, h), (16, 25));
        // Room enough: the picture as it is.
        let (w, h, rgba) = stitcher.preview(64, 100).expect("preview").expect("some");
        assert_eq!((w, h), (64, 100));
        assert_picture(&rgba, stitcher.rgba());
        // Nothing to show before the first frame, or into no room.
        assert_eq!(
            Stitcher::new(64, 60)
                .expect("stitcher")
                .preview(10, 10)
                .expect("preview"),
            None
        );
        assert_eq!(stitcher.preview(0, 10).expect("preview"), None);
    }

    /// Opt-in, measures only:
    /// `cargo test --release -p omniview-snapshot -- --ignored --nocapture timing_probe`.
    #[test]
    #[ignore = "prints how long a large area takes"]
    fn timing_probe_for_a_large_area() {
        use std::time::{Duration, Instant};

        let (width, height, notch, notches) = (2560usize, 1400usize, 120usize, 100usize);
        let row = |y: usize| -> Vec<u8> {
            (0..width)
                .flat_map(|x| {
                    let v = (y * 37 + x * 11 + (x * y) % 29) as u8;
                    [v, v.wrapping_mul(3), (y % 251) as u8, 255]
                })
                .collect()
        };
        let page: Vec<Vec<u8>> = (0..height + notches * notch).map(row).collect();
        let mut stitcher = Stitcher::new(width as u32, height as u32).expect("stitcher");
        let (mut worst, mut total) = (Duration::ZERO, Duration::ZERO);
        for step in 0..=notches {
            let frame = page[step * notch..step * notch + height].concat();
            let started = Instant::now();
            let outcome = stitcher.push(&frame).expect("push");
            let took = started.elapsed();
            worst = worst.max(took);
            total += took;
            assert!(step == 0 || outcome == StitchOutcome::Moved(notch as u32));
        }
        assert_eq!(stitcher.height() as usize, height + notches * notch);
        let started = Instant::now();
        let (w, h, _) = stitcher.preview(360, 1300).expect("preview").expect("some");
        eprintln!(
            "probe: {width}x{height} frames, push {:?} on average, {worst:?} at worst; \
             preview {w}x{h} of {}x{} in {:?}",
            total / (notches as u32 + 1),
            stitcher.width(),
            stitcher.height(),
            started.elapsed()
        );
    }
}

//! The name a saved snapshot is offered under.

use std::time::{SystemTime, UNIX_EPOCH};

/// A moment on the wall clock, in whatever time zone it was read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct ClockTime {
    year: u16,
    month: u16,
    day: u16,
    hour: u16,
    minute: u16,
    second: u16,
}

/// The file name the save dialog starts with, such as `OmniView_20261210_093012.png`: the
/// product name and the local time of saving. It holds no word that would need translating.
pub(crate) fn default_file_name() -> String {
    file_name_for(local_now())
}

fn file_name_for(time: ClockTime) -> String {
    format!(
        "OmniView_{:04}{:02}{:02}_{:02}{:02}{:02}.png",
        time.year, time.month, time.day, time.hour, time.minute, time.second
    )
}

/// The local time where the system tells it, otherwise the time in UTC.
fn local_now() -> ClockTime {
    #[cfg(target_os = "windows")]
    if let Some(time) = win32::local_time() {
        return time;
    }
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs());
    utc_from_unix(secs)
}

/// Date and time of day of a Unix timestamp, in UTC.
fn utc_from_unix(secs: u64) -> ClockTime {
    let second_of_day = secs % 86_400;
    // Days since 0000-03-01, a calendar whose years end with February: the leap day comes last.
    let days = (secs / 86_400) as i64 + 719_468;
    let era = days.div_euclid(146_097);
    let day_of_era = days.rem_euclid(146_097);
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_from_march = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_from_march + 2) / 5 + 1;
    let month = if month_from_march < 10 {
        month_from_march + 3
    } else {
        month_from_march - 9
    };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    ClockTime {
        year: year.clamp(0, 9_999) as u16,
        month: month as u16,
        day: day as u16,
        hour: (second_of_day / 3_600) as u16,
        minute: (second_of_day % 3_600 / 60) as u16,
        second: (second_of_day % 60) as u16,
    }
}

#[cfg(target_os = "windows")]
mod win32 {
    use super::ClockTime;

    /// Win32 `SYSTEMTIME`.
    #[repr(C)]
    #[derive(Default)]
    struct SystemTime {
        year: u16,
        month: u16,
        day_of_week: u16,
        day: u16,
        hour: u16,
        minute: u16,
        second: u16,
        milliseconds: u16,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GetLocalTime(time: *mut SystemTime);
    }

    pub(super) fn local_time() -> Option<ClockTime> {
        let mut time = SystemTime::default();
        unsafe {
            GetLocalTime(&mut time);
        }
        // The call cannot report failure; a date that was never filled in is not used.
        if time.year == 0 || time.month == 0 || time.day == 0 {
            return None;
        }
        Some(ClockTime {
            year: time.year,
            month: time.month,
            day: time.day,
            hour: time.hour,
            minute: time.minute,
            second: time.second,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(year: u16, month: u16, day: u16, hour: u16, minute: u16, second: u16) -> ClockTime {
        ClockTime {
            year,
            month,
            day,
            hour,
            minute,
            second,
        }
    }

    #[test]
    fn names_the_file_after_the_product_and_the_moment() {
        assert_eq!(
            file_name_for(at(2026, 12, 9, 9, 35, 39)),
            "OmniView_20261209_093539.png"
        );
        assert_eq!(
            file_name_for(at(2027, 1, 2, 0, 0, 5)),
            "OmniView_20270102_000005.png"
        );
    }

    #[test]
    fn converts_unix_time_to_a_utc_date() {
        assert_eq!(utc_from_unix(0), at(1970, 1, 1, 0, 0, 0));
        assert_eq!(utc_from_unix(86_399), at(1970, 1, 1, 23, 59, 59));
        // The leap day of a year divisible by 400, and the day after.
        assert_eq!(utc_from_unix(951_782_400), at(2000, 2, 29, 0, 0, 0));
        assert_eq!(utc_from_unix(951_868_800), at(2000, 3, 1, 0, 0, 0));
        // The last second of a year and the first of the next.
        assert_eq!(utc_from_unix(1_798_761_599), at(2026, 12, 31, 23, 59, 59));
        assert_eq!(utc_from_unix(1_798_761_600), at(2027, 1, 1, 0, 0, 0));
        assert_eq!(utc_from_unix(1_796_808_939), at(2026, 12, 9, 9, 35, 39));
    }

    #[test]
    fn offers_a_well_formed_name_right_now() {
        let name = default_file_name();
        assert_eq!(name.len(), "OmniView_20261209_093539.png".len());
        assert!(name.starts_with("OmniView_2"));
        assert!(name.ends_with(".png"));
        assert!(name[9..17].bytes().all(|b| b.is_ascii_digit()));
        assert!(name[18..24].bytes().all(|b| b.is_ascii_digit()));
    }
}

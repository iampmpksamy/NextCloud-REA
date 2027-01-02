//! The few things about time that are needed here, without a library for it.

use std::time::{SystemTime, UNIX_EPOCH};

pub fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| i64::try_from(d.as_secs()).unwrap_or(0))
}

/// The days since 1970 as year, month and day.
fn date(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let day_of_era = z.rem_euclid(146_097);
    let year_of_era = (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_part = (5 * day_of_year + 2) / 153;
    let month = if month_part < 10 { month_part + 3 } else { month_part - 9 };
    (year_of_era + era * 400 + i64::from(month <= 2), month, day_of_year - (153 * month_part + 2) / 5 + 1)
}

pub fn iso(seconds: i64) -> String {
    let (y, m, d) = date(seconds.div_euclid(86_400));
    let s = seconds.rem_euclid(86_400);
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.000Z", s / 3600, s / 60 % 60, s % 60)
}

/// Only as JavaScript writes it, `2026-01-05T09:00:00.000Z`. Everything else is none, also a day that does not exist.
pub fn read(text: &str) -> Option<i64> {
    if text.len() != 24 || !text.is_ascii() {
        return None;
    }
    let n = |from: usize, to: usize| text[from..to].parse::<i64>().ok();
    let (y, m, d) = (n(0, 4)?, n(5, 7)?, n(8, 10)?);
    let (year, month) = if m > 2 { (y, m - 3) } else { (y - 1, m + 9) };
    let days = 365 * year + year.div_euclid(4) - year.div_euclid(100) + year.div_euclid(400) + (153 * month + 2) / 5 + d - 1 - 719_468;
    let seconds = days * 86_400 + n(11, 13)? * 3600 + n(14, 16)? * 60 + n(17, 19)?;
    (iso(seconds) == text).then_some(seconds)
}

pub fn now_iso() -> String {
    iso(now())
}

#[cfg(test)]
mod tests {
    use super::{iso, read};

    #[test]
    fn writes_times() {
        for seconds in [0, 1_709_210_096, -1, 951_782_400, 4_102_444_799] {
            assert_eq!(read(&iso(seconds)), Some(seconds));
        }
        for wrong in ["", "2026-02-30T09:00:00.000Z", "2026-01-05T24:00:00.000Z", "2026-01-05T09:00:00+00:00", "2026-01-05 09:00:00.000Z", "+026-01-05T09:00:00.000Z"] {
            assert_eq!(read(wrong), None, "{wrong}");
        }
        assert_eq!(iso(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso(1_709_210_096), "2024-02-29T12:34:56.000Z");
        assert_eq!(iso(-1), "1969-12-31T23:59:59.000Z");
        assert_eq!(iso(4_102_444_799), "2099-12-31T23:59:59.000Z");
    }
}

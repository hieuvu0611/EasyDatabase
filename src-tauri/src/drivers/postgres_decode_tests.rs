//! Byte-level tests for the binary decoder (no database needed). The live round-trip
//! against a real server is `postgres_tests::postgres_decodes_every_common_type`.
use super::*;

fn numeric(weight: i16, sign: u16, dscale: u16, digits: &[u16]) -> Vec<u8> {
    let mut b = Vec::new();
    b.extend_from_slice(&i16::try_from(digits.len()).unwrap_or(0).to_be_bytes());
    b.extend_from_slice(&weight.to_be_bytes());
    b.extend_from_slice(&sign.to_be_bytes());
    b.extend_from_slice(&dscale.to_be_bytes());
    for d in digits {
        b.extend_from_slice(&d.to_be_bytes());
    }
    b
}

#[test]
fn numeric_honours_display_scale_and_special_values() {
    assert_eq!(
        decode_binary(NUMERIC, &numeric(0, 0, 2, &[1, 2300])),
        json!("1.23")
    );
    assert_eq!(
        decode_binary(NUMERIC, &numeric(0, 0x4000, 1, &[1, 5000])),
        json!("-1.5")
    );
    assert_eq!(
        decode_binary(NUMERIC, &numeric(-1, 0, 3, &[10])),
        json!("0.001")
    );
    assert_eq!(
        decode_binary(NUMERIC, &numeric(1, 0, 0, &[1])),
        json!("10000")
    );
    assert_eq!(decode_binary(NUMERIC, &numeric(0, 0, 0, &[])), json!("0"));
    assert_eq!(
        decode_binary(NUMERIC, &numeric(0, 0xC000, 0, &[])),
        json!("NaN")
    );
    assert_eq!(
        decode_binary(NUMERIC, &numeric(0, 0xF000, 0, &[])),
        json!("-Infinity")
    );
}

#[test]
fn infinite_dates_and_timestamps_do_not_panic() {
    assert_eq!(
        decode_binary(TIMESTAMP, &i64::MAX.to_be_bytes()),
        json!("infinity")
    );
    assert_eq!(
        decode_binary(TIMESTAMPTZ, &i64::MIN.to_be_bytes()),
        json!("-infinity")
    );
    assert_eq!(
        decode_binary(DATE, &i32::MAX.to_be_bytes()),
        json!("infinity")
    );
    assert_eq!(
        decode_binary(DATE, &0i32.to_be_bytes()),
        json!("2000-01-01")
    );
    assert_eq!(
        decode_binary(TIMESTAMP, &0i64.to_be_bytes()),
        json!("2000-01-01 00:00:00")
    );
    // Out of chrono's range but legal in PostgreSQL: degrade, never panic.
    assert!(decode_binary(TIMESTAMP, &(i64::MAX - 1).to_be_bytes()).is_string());
}

#[test]
fn interval_uses_postgres_style() {
    assert_eq!(format_interval(2 * 3_600_000_000, 1, 0), "1 day 02:00:00");
    assert_eq!(format_interval(0, 0, 14), "1 year 2 mons");
    assert_eq!(
        format_interval(-1_500_000, 3, -14),
        "-1 year -2 mons 3 days -00:00:01.5"
    );
    assert_eq!(format_interval(0, 0, 0), "00:00:00");
}

#[test]
fn non_finite_floats_render_as_text_not_null() {
    assert_eq!(decode_binary(FLOAT8, &f64::NAN.to_be_bytes()), json!("NaN"));
    assert_eq!(
        decode_binary(FLOAT4, &f32::NEG_INFINITY.to_be_bytes()),
        json!("-Infinity")
    );
    assert_eq!(decode_binary(FLOAT8, &1.5f64.to_be_bytes()), json!(1.5));
}

#[test]
fn multi_dimensional_array_with_null_is_nested() {
    let mut b = Vec::new();
    for v in [2i32, 1, 23, 2, 1, 2, 1] {
        b.extend_from_slice(&v.to_be_bytes()); // ndim, has_null, elem oid, (size, lbound) × 2
    }
    for cell in [Some(1i32), None, Some(3), Some(4)] {
        match cell {
            Some(v) => {
                b.extend_from_slice(&4i32.to_be_bytes());
                b.extend_from_slice(&v.to_be_bytes());
            }
            None => b.extend_from_slice(&(-1i32).to_be_bytes()),
        }
    }
    assert_eq!(decode_array(&b), Some(json!([[1, null], [3, 4]])));
}

#[test]
fn arrays_with_nonstandard_lower_bounds_keep_their_dimensions() {
    let mut bytes = Vec::new();
    for value in [2i32, 0, 23, 2, 0, 2, -1] {
        bytes.extend(value.to_be_bytes());
    }
    for value in [1i32, 2, 3, 4] {
        bytes.extend(4i32.to_be_bytes());
        bytes.extend(value.to_be_bytes());
    }
    assert_eq!(
        decode_array(&bytes),
        Some(json!("[0:1][-1:0]={{\"1\",\"2\"},{\"3\",\"4\"}}"))
    );
}

#[test]
fn network_and_binary_types_are_readable() {
    assert_eq!(
        decode_binary(INET, &[2, 32, 0, 4, 192, 168, 1, 1]),
        json!("192.168.1.1")
    );
    assert_eq!(
        decode_binary(CIDR, &[2, 8, 1, 4, 10, 0, 0, 0]),
        json!("10.0.0.0/8")
    );
    assert_eq!(
        decode_binary(MACADDR, &[8, 0, 0x2b, 1, 2, 3]),
        json!("08:00:2b:01:02:03")
    );
    assert_eq!(decode_binary(BYTEA, &[0xde, 0xad]), json!("\\xdead"));
    assert_eq!(decode_binary(BIT, &[0, 0, 0, 3, 0b1010_0000]), json!("101"));
}

#[test]
fn unknown_types_fall_back_to_text_or_hex_never_null() {
    assert_eq!(decode_binary(999_999, b"happy"), json!("happy"));
    assert_eq!(decode_binary(999_999, &[0, 1, 2]), json!("\\x000102"));
    assert_eq!(decode_binary(INT4, &[1, 2]), json!("\\x0102"));
}

#[test]
fn text_types_preserve_control_characters() {
    for oid in [19, 25, 1042, 1043] {
        assert_eq!(decode_binary(oid, b"a\x01b"), json!("a\u{1}b"));
    }
    let mut array = Vec::new();
    for value in [1i32, 0, 25, 1, 1, 3] {
        array.extend(value.to_be_bytes());
    }
    array.extend(b"a\x01b");
    assert_eq!(decode_array(&array), Some(json!(["a\u{1}b"])));
    let mut record = Vec::new();
    for value in [1i32, 25, 3] {
        record.extend(value.to_be_bytes());
    }
    record.extend(b"a\x01b");
    assert_eq!(decode_record(&record), Some(json!(["a\u{1}b"])));
}

#[test]
fn tsquery_and_bc_dates_render_in_parseable_form() {
    let tsq = [0, 0, 0, 3, 2, 2, 1, 0, 0, b'b', 0, 1, 0, 0, b'a', 0];
    assert_eq!(decode_binary(TSQUERY, &tsq), json!("( 'a' & 'b' )"));
    // 0044-03-15 BC = 2000-01-01 − 742_000 days (proleptic Gregorian, year −43).
    let days = chrono::NaiveDate::from_ymd_opt(-43, 3, 15)
        .and_then(|d| {
            i32::try_from((d - chrono::NaiveDate::from_ymd_opt(2000, 1, 1)?).num_days()).ok()
        })
        .unwrap_or_default();
    assert_eq!(
        decode_binary(DATE, &days.to_be_bytes()),
        json!("0044-03-15 BC")
    );
}

#[test]
fn money_units_are_rendered_with_the_session_scale() {
    // 1250 minor units: `12.50` in USD (scale 2), `1250` in VND (scale 0).
    assert_eq!(format_money(1250, 2), "12.50");
    assert_eq!(format_money(1250, 0), "1250");
    assert_eq!(format_money(-5, 3), "-0.005");
}

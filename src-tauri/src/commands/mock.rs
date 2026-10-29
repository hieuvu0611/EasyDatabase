use futures_util::future::BoxFuture;
use futures_util::FutureExt;
use rand::seq::SliceRandom;
use rand::Rng;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use tauri::State;

use crate::error::AppError;
use crate::model::QueryResult;
use crate::state::AppState;

// Helper datasets for generating high-quality mock data
const FIRST_NAMES: &[&str] = &[
    "John",
    "Jane",
    "Alice",
    "Bob",
    "Charlie",
    "David",
    "Emma",
    "Fiona",
    "George",
    "Hannah",
    "Ivan",
    "Julia",
    "Kevin",
    "Lucy",
    "Michael",
    "Nora",
    "Oliver",
    "Penelope",
    "Quincy",
    "Rose",
    "Samuel",
    "Tina",
    "Victor",
    "Wendy",
    "Xavier",
    "Yasmine",
    "Zachary",
    "Liam",
    "Noah",
    "Lucas",
    "Mason",
    "Ethan",
    "Ava",
    "Sophia",
    "Isabella",
    "Mia",
    "Charlotte",
];

const VI_FIRST_NAMES: &[&str] = &[
    "An", "Bình", "Cường", "Dũng", "Hương", "Hải", "Khánh", "Linh", "Minh", "Nam", "Oanh", "Phong",
    "Quỳnh", "Sơn", "Trang", "Tuấn", "Vân", "Việt", "Xuân", "Tú", "Long", "Thảo", "Huy", "Thành",
    "Kiệt", "Khoa", "Phúc", "Trực", "Nghĩa", "Trí",
];

const VI_MIDDLE_NAMES: &[&str] = &[
    "Văn", "Thị", "Đức", "Minh", "Hồng", "Kim", "Ngọc", "Tuấn", "Thanh", "Hoàng", "Khánh", "Hữu",
    "Xuân", "Quốc", "Mạnh", "Gia", "Bảo", "Như", "Cát", "Mỹ",
];

const VI_LAST_NAMES: &[&str] = &[
    "Nguyễn", "Trần", "Lê", "Phạm", "Hoàng", "Huỳnh", "Phan", "Vũ", "Võ", "Đặng", "Bùi", "Đỗ",
    "Hồ", "Ngô", "Dương", "Lý", "Lương", "Qách", "Đinh", "Lâm",
];

const VI_STREETS: &[&str] = &[
    "Nguyễn Huệ",
    "Lê Lợi",
    "Trần Hưng Đạo",
    "Nguyễn Thị Minh Khai",
    "Hai Bà Trưng",
    "Đồng Khởi",
    "Cách Mạng Tháng Tám",
    "Điện Biên Phủ",
    "Lê Duẩn",
    "Nam Kỳ Khởi Nghĩa",
    "Hoàng Sa",
    "Trường Sa",
    "Phan Xích Long",
    "Cộng Hòa",
    "Nguyễn Trãi",
    "Lê Hồng Phong",
    "Nguyễn Tất Thành",
];

const VI_CITIES: &[&str] = &[
    "TP. Hồ Chí Minh",
    "Hà Nội",
    "Đà Nẵng",
    "Cần Thơ",
    "Hải Phòng",
    "Nha Trang",
    "Huế",
    "Vũng Tàu",
    "Đà Lạt",
    "Buôn Ma Thuột",
    "Quy Nhơn",
    "Vinh",
    "Phan Thiết",
];

const EN_FIRST_NAMES: &[&str] = FIRST_NAMES;
const EN_LAST_NAMES: &[&str] = &[
    "Smith", "Doe", "Johnson", "Brown", "Williams", "Jones", "Miller", "Davis", "Wilson", "Taylor",
    "Clark", "Hall", "Thomas", "Moore", "Martin", "Jackson", "White", "Harris", "Sanchez",
    "Ramirez", "Lewis", "Robinson", "Walker", "Young", "Allen", "King", "Wright",
];

const EN_STREETS: &[&str] = &[
    "Main St",
    "Oak Ave",
    "Pine Rd",
    "Maple Dr",
    "Broadway",
    "Elm St",
    "Cedar Ln",
    "Washington St",
    "Park Pl",
    "Lake View",
    "Sunset Blvd",
    "River Rd",
    "Forest Ave",
    "Wall St",
    "Madison Ave",
    "Lexington Ave",
    "Fifth Ave",
];

const EN_CITIES: &[&str] = &[
    "New York",
    "Los Angeles",
    "Chicago",
    "Houston",
    "Phoenix",
    "Philadelphia",
    "San Antonio",
    "San Diego",
    "Dallas",
    "London",
    "Tokyo",
    "Paris",
    "Berlin",
    "Sydney",
];

const LAST_NAMES: &[&str] = &[
    "Smith", "Doe", "Johnson", "Brown", "Williams", "Jones", "Miller", "Davis", "Wilson", "Taylor",
    "Clark", "Hall", "Thomas", "Moore", "Martin", "Jackson", "White", "Harris", "Sanchez",
    "Ramirez", "Lewis", "Robinson", "Walker", "Young", "Allen", "King", "Wright",
];

const DOMAINS: &[&str] = &[
    "gmail.com",
    "yahoo.com",
    "outlook.com",
    "hotmail.com",
    "example.com",
    "company.com",
    "techcorp.io",
    "webmail.net",
];

const STREETS: &[&str] = &[
    "Main St",
    "Oak Ave",
    "Pine Rd",
    "Maple Dr",
    "Broadway",
    "Elm St",
    "Cedar Ln",
    "Washington St",
    "Park Pl",
    "Lake View",
    "Sunset Blvd",
    "River Rd",
    "Forest Ave",
];

const CITIES: &[&str] = &[
    "New York",
    "Los Angeles",
    "Chicago",
    "Houston",
    "Phoenix",
    "Philadelphia",
    "San Antonio",
    "San Diego",
    "Dallas",
    "Hanoi",
    "Ho Chi Minh City",
    "Da Nang",
    "London",
    "Tokyo",
    "Paris",
    "Berlin",
    "Sydney",
];

const LOREM_WORDS: &[&str] = &[
    "lorem",
    "ipsum",
    "dolor",
    "sit",
    "amet",
    "consectetur",
    "adipiscing",
    "elit",
    "sed",
    "do",
    "eiusmod",
    "tempor",
    "incididunt",
    "ut",
    "labore",
    "et",
    "dolore",
    "magna",
    "aliqua",
    "ut",
    "enim",
    "ad",
    "minim",
    "veniam",
    "quis",
    "nostrud",
    "exercitation",
    "ullamco",
    "laboris",
    "nisi",
    "ut",
    "aliquip",
    "ex",
    "ea",
    "commodo",
    "consequat",
    "duis",
    "aute",
    "irure",
    "dolor",
    "in",
    "reprehenderit",
    "in",
    "voluptate",
    "velit",
    "esse",
    "cillum",
    "dolore",
    "eu",
    "fugiat",
    "nulla",
    "pariatur",
];

#[derive(Deserialize, Serialize, Clone, Debug)]
pub struct MockColumnConfig {
    pub name: String,
    pub generator_type: String, // "name" | "email" | "phone" | "address" | "uuid" | "timestamp" | "boolean" | "number" | "lorem" | "custom_list" | "custom_range" | "default" | "foreign_key" | "json" | "image_url" | "username" | "ip_address" | "password"
    pub min_value: Option<f64>,
    pub max_value: Option<f64>,
    pub custom_list: Option<Vec<String>>,
    pub null_percentage: Option<u8>, // 0-100
    pub unique: Option<bool>,
    pub date_range: Option<String>,
    pub text_sequence: Option<bool>,
    pub list_sequential: Option<bool>,
}

#[derive(Deserialize, Serialize, Clone, Debug)]
pub struct MockGenerationOptions {
    pub count: usize,
    pub populate_parents: bool,
    pub locale: Option<String>, // "global" | "vi" | "en"
    pub columns: Vec<MockColumnConfig>,
}

fn quote_table(db_type: &str, table: &str, namespace: Option<&str>) -> String {
    match db_type {
        "postgres" => {
            if let Some(ns) = namespace.map(str::trim).filter(|s| !s.is_empty()) {
                format!(
                    "\"{}\".\"{}\"",
                    ns.replace('"', "\"\""),
                    table.trim_matches('"').replace('"', "\"\"")
                )
            } else if table.contains('.') {
                let parts: Vec<&str> = table.split('.').collect();
                parts
                    .iter()
                    .map(|p| format!("\"{}\"", p.replace('"', "\"\"")))
                    .collect::<Vec<_>>()
                    .join(".")
            } else {
                format!("\"{}\"", table.replace('"', "\"\""))
            }
        }
        "mysql" => format!("`{}`", table.replace('`', "``")),
        _ => table.to_string(),
    }
}

fn quote_column(db_type: &str, col: &str) -> String {
    match db_type {
        "postgres" => format!("\"{}\"", col.replace('"', "\"\"")),
        "mysql" => format!("`{}`", col.replace('`', "``")),
        _ => col.to_string(),
    }
}

// Generate single mock value based on generator type
#[allow(clippy::too_many_arguments)]
fn generate_value(
    col_name: &str,
    data_type: &str,
    gen_type: &str,
    config: &MockColumnConfig,
    unique_set: &mut HashSet<String>,
    counter: i64,
    is_unique: bool,
    locale: &str,
) -> Value {
    let mut rng = rand::thread_rng();

    // Check null percentage first
    if let Some(null_pct) = config.null_percentage {
        if null_pct > 0 && null_pct <= 100 && rng.gen_range(0..100) < null_pct {
            return Value::Null;
        }
    }

    // Uniqueness retry wrapper helper
    let mut retries = 0;
    loop {
        let mut val = match gen_type {
            "name" => {
                if locale == "vi" {
                    let l = VI_LAST_NAMES.choose(&mut rng).copied().unwrap_or("Nguyễn");
                    let m = VI_MIDDLE_NAMES.choose(&mut rng).copied().unwrap_or("Văn");
                    let f = VI_FIRST_NAMES.choose(&mut rng).copied().unwrap_or("An");
                    Value::String(format!("{} {} {}", l, m, f))
                } else if locale == "en" {
                    let f = EN_FIRST_NAMES.choose(&mut rng).copied().unwrap_or("John");
                    let l = EN_LAST_NAMES.choose(&mut rng).copied().unwrap_or("Doe");
                    Value::String(format!("{} {}", f, l))
                } else {
                    let f = FIRST_NAMES.choose(&mut rng).copied().unwrap_or("John");
                    let l = LAST_NAMES.choose(&mut rng).copied().unwrap_or("Doe");
                    Value::String(format!("{} {}", f, l))
                }
            }
            "email" => {
                let (f, l) = if locale == "vi" {
                    (
                        VI_FIRST_NAMES
                            .choose(&mut rng)
                            .copied()
                            .unwrap_or("an")
                            .to_lowercase(),
                        VI_LAST_NAMES
                            .choose(&mut rng)
                            .copied()
                            .unwrap_or("nguyen")
                            .to_lowercase(),
                    )
                } else {
                    (
                        EN_FIRST_NAMES
                            .choose(&mut rng)
                            .copied()
                            .unwrap_or("john")
                            .to_lowercase(),
                        EN_LAST_NAMES
                            .choose(&mut rng)
                            .copied()
                            .unwrap_or("doe")
                            .to_lowercase(),
                    )
                };
                let num = rng.gen_range(10..99);
                let dom = DOMAINS.choose(&mut rng).copied().unwrap_or("example.com");
                let email_name = format!("{}.{}{}", f, l, num)
                    .replace(' ', "")
                    .replace(['đ', 'Đ'], "d");
                let safe_email_name: String = email_name
                    .chars()
                    .map(|c| match c {
                        'à' | 'á' | 'ạ' | 'ả' | 'ã' | 'â' | 'ầ' | 'ấ' | 'ậ' | 'ẩ' | 'ẫ' | 'ă'
                        | 'ằ' | 'ắ' | 'ặ' | 'ẳ' | 'ẵ' => 'a',
                        'è' | 'é' | 'ẹ' | 'ẻ' | 'ẽ' | 'ê' | 'ề' | 'ế' | 'ệ' | 'ể' | 'ễ' => {
                            'e'
                        }
                        'ì' | 'í' | 'ị' | 'ỉ' | 'ĩ' => 'i',
                        'ò' | 'ó' | 'ọ' | 'ỏ' | 'õ' | 'ô' | 'ồ' | 'ố' | 'ộ' | 'ổ' | 'ỗ' | 'ơ'
                        | 'ờ' | 'ớ' | 'ợ' | 'ở' | 'ỡ' => 'o',
                        'ù' | 'ú' | 'ụ' | 'ủ' | 'ũ' | 'ư' | 'ừ' | 'ứ' | 'ự' | 'ử' | 'ữ' => {
                            'u'
                        }
                        'ỳ' | 'ý' | 'ỵ' | 'ỷ' | 'ỹ' => 'y',
                        _ => c,
                    })
                    .collect();
                Value::String(format!("{}@{}", safe_email_name, dom))
            }
            "phone" => {
                if locale == "vi" {
                    let prefixes = &[
                        "090", "091", "098", "096", "097", "032", "035", "086", "070", "079", "089",
                    ];
                    let prefix = prefixes.choose(&mut rng).copied().unwrap_or("098");
                    let suffix: String = (0..7).map(|_| rng.gen_range(0..10).to_string()).collect();
                    Value::String(format!("{}{}", prefix, suffix))
                } else {
                    let area = rng.gen_range(200..999);
                    let prefix = rng.gen_range(200..999);
                    let line = rng.gen_range(1000..9999);
                    Value::String(format!("+1 ({}) {}-{}", area, prefix, line))
                }
            }
            "address" => {
                let num = rng.gen_range(1..999);
                if locale == "vi" {
                    let street = VI_STREETS.choose(&mut rng).copied().unwrap_or("Nguyễn Huệ");
                    let city = VI_CITIES
                        .choose(&mut rng)
                        .copied()
                        .unwrap_or("TP. Hồ Chí Minh");
                    Value::String(format!("{} Đường {}, {}", num, street, city))
                } else if locale == "en" {
                    let street = EN_STREETS.choose(&mut rng).copied().unwrap_or("Main St");
                    let city = EN_CITIES.choose(&mut rng).copied().unwrap_or("New York");
                    Value::String(format!("{} {}, {}", num, street, city))
                } else {
                    let street = STREETS.choose(&mut rng).copied().unwrap_or("Main St");
                    let city = CITIES.choose(&mut rng).copied().unwrap_or("Hanoi");
                    Value::String(format!("{} {}, {}", num, street, city))
                }
            }
            "uuid" => Value::String(uuid::Uuid::new_v4().to_string()),
            "timestamp" => {
                let secs_in_year = 365 * 24 * 60 * 60;
                let offset = rng.gen_range(0..secs_in_year);
                let now = chrono::Utc::now().timestamp();
                let is_future = config.date_range.as_deref().unwrap_or("past") == "future";
                let rand_ts = if is_future {
                    now + offset
                } else {
                    now - offset
                };
                let dt =
                    chrono::DateTime::from_timestamp(rand_ts, 0).unwrap_or_else(chrono::Utc::now);
                Value::String(dt.to_rfc3339())
            }
            "boolean" => Value::Bool(rng.gen::<bool>()),
            "number" | "custom_range" => {
                let mut min = config.min_value.unwrap_or(1.0);
                let mut max = config.max_value.unwrap_or(1000.0);
                if min > max {
                    std::mem::swap(&mut min, &mut max);
                }
                let dt = data_type.to_lowercase();
                if dt.contains("int")
                    || dt.contains("serial")
                    || dt.contains("long")
                    || dt.contains("bit")
                {
                    let min_i = min as i64;
                    let max_i = max as i64;
                    if min_i >= max_i {
                        Value::Number(min_i.into())
                    } else {
                        let r = rng.gen_range(min_i..=max_i);
                        Value::Number(r.into())
                    }
                } else if (min - max).abs() < f64::EPSILON {
                    if let Some(n) = serde_json::Number::from_f64(min) {
                        Value::Number(n)
                    } else {
                        Value::String(format!("{:.4}", min))
                    }
                } else {
                    let r = rng.gen_range(min..=max);
                    if let Some(n) = serde_json::Number::from_f64(r) {
                        Value::Number(n)
                    } else {
                        Value::String(format!("{:.4}", r))
                    }
                }
            }
            "lorem" => {
                let count = rng.gen_range(5..15);
                let mut words = Vec::new();
                for _ in 0..count {
                    words.push(*LOREM_WORDS.choose(&mut rng).unwrap_or(&"lorem"));
                }
                let mut sentence = words.join(" ");
                if !sentence.is_empty() {
                    let mut chars = sentence.chars();
                    if let Some(first) = chars.next() {
                        sentence = format!("{}{}.", first.to_uppercase(), chars.as_str());
                    }
                }
                Value::String(sentence)
            }
            "custom_list" => {
                if let Some(ref list) = config.custom_list {
                    if !list.is_empty() {
                        let is_seq = config.list_sequential.unwrap_or(false);
                        if is_seq {
                            let idx = ((counter - 1) as usize) % list.len();
                            Value::String(list[idx].clone())
                        } else {
                            Value::String(list.choose(&mut rng).cloned().unwrap_or_default())
                        }
                    } else {
                        Value::String("Dummy".to_string())
                    }
                } else {
                    Value::String("Dummy".to_string())
                }
            }
            "json" => {
                let status = ["active", "pending", "inactive"]
                    .choose(&mut rng)
                    .copied()
                    .unwrap_or("active");
                serde_json::json!({
                    "id": counter,
                    "status": status,
                    "verified": rng.gen::<bool>(),
                    "meta": {
                        "updated": true,
                        "code": rng.gen_range(1000..9999)
                    }
                })
            }
            "image_url" => {
                let cn = col_name.to_lowercase();
                if cn.contains("avatar") || cn.contains("profile") || cn.contains("user") {
                    Value::String(format!(
                        "https://i.pravatar.cc/150?img={}",
                        (counter % 70) + 1
                    ))
                } else {
                    Value::String(format!("https://picsum.photos/seed/{}/300/200", counter))
                }
            }
            "username" => {
                let (f, l) = if locale == "vi" {
                    (
                        VI_FIRST_NAMES
                            .choose(&mut rng)
                            .copied()
                            .unwrap_or("an")
                            .to_lowercase(),
                        VI_LAST_NAMES
                            .choose(&mut rng)
                            .copied()
                            .unwrap_or("nguyen")
                            .to_lowercase(),
                    )
                } else {
                    (
                        EN_FIRST_NAMES
                            .choose(&mut rng)
                            .copied()
                            .unwrap_or("john")
                            .to_lowercase(),
                        EN_LAST_NAMES
                            .choose(&mut rng)
                            .copied()
                            .unwrap_or("doe")
                            .to_lowercase(),
                    )
                };
                let name = format!("{}_{}", f, l)
                    .replace(' ', "")
                    .replace(['đ', 'Đ'], "d");
                let safe_name: String = name
                    .chars()
                    .map(|c| match c {
                        'à' | 'á' | 'ạ' | 'ả' | 'ã' | 'â' | 'ầ' | 'ấ' | 'ậ' | 'ẩ' | 'ẫ' | 'ă'
                        | 'ằ' | 'ắ' | 'ặ' | 'ẳ' | 'ẵ' => 'a',
                        'è' | 'é' | 'ẹ' | 'ẻ' | 'ẽ' | 'ê' | 'ề' | 'ế' | 'ệ' | 'ể' | 'ễ' => {
                            'e'
                        }
                        'ì' | 'í' | 'ị' | 'ỉ' | 'ĩ' => 'i',
                        'ò' | 'ó' | 'ọ' | 'ỏ' | 'õ' | 'ô' | 'ồ' | 'ố' | 'ộ' | 'ổ' | 'ỗ' | 'ơ'
                        | 'ờ' | 'ớ' | 'ợ' | 'ở' | 'ỡ' => 'o',
                        'ù' | 'ú' | 'ụ' | 'ủ' | 'ũ' | 'ư' | 'ừ' | 'ứ' | 'ự' | 'ử' | 'ữ' => {
                            'u'
                        }
                        'ỳ' | 'ý' | 'ỵ' | 'ỷ' | 'ỹ' => 'y',
                        _ => c,
                    })
                    .collect();
                Value::String(format!("{}_{}", safe_name, counter))
            }
            "ip_address" => Value::String(format!(
                "{}.{}.{}.{}",
                rng.gen_range(1..223),
                rng.gen_range(0..255),
                rng.gen_range(0..255),
                rng.gen_range(1..254)
            )),
            "password" => {
                let chars: &[u8] =
                    b"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!@#$%^&*";
                let pwd: String = (0..10)
                    .map(|_| {
                        let idx = rng.gen_range(0..chars.len());
                        chars[idx] as char
                    })
                    .collect();
                Value::String(pwd)
            }
            _ => {
                let cn = col_name.to_lowercase();
                let dt = data_type.to_lowercase();
                if cn == "id" || cn.contains("_id") || dt.contains("uuid") {
                    if dt.contains("int") || dt.contains("serial") {
                        Value::Number(counter.into())
                    } else {
                        Value::String(uuid::Uuid::new_v4().to_string())
                    }
                } else if cn.contains("email") {
                    let (f, l) = if locale == "vi" {
                        (
                            VI_FIRST_NAMES
                                .choose(&mut rng)
                                .copied()
                                .unwrap_or("an")
                                .to_lowercase(),
                            VI_LAST_NAMES
                                .choose(&mut rng)
                                .copied()
                                .unwrap_or("nguyen")
                                .to_lowercase(),
                        )
                    } else {
                        (
                            EN_FIRST_NAMES
                                .choose(&mut rng)
                                .copied()
                                .unwrap_or("john")
                                .to_lowercase(),
                            EN_LAST_NAMES
                                .choose(&mut rng)
                                .copied()
                                .unwrap_or("doe")
                                .to_lowercase(),
                        )
                    };
                    let num = rng.gen_range(10..99);
                    let dom = DOMAINS.choose(&mut rng).copied().unwrap_or("example.com");
                    let email_name = format!("{}.{}{}", f, l, num)
                        .replace(' ', "")
                        .replace(['đ', 'Đ'], "d");
                    let safe_email_name: String = email_name
                        .chars()
                        .map(|c| match c {
                            'à' | 'á' | 'ạ' | 'ả' | 'ã' | 'â' | 'ầ' | 'ấ' | 'ậ' | 'ẩ' | 'ẫ'
                            | 'ă' | 'ằ' | 'ắ' | 'ặ' | 'ẳ' | 'ẵ' => 'a',
                            'è' | 'é' | 'ẹ' | 'ẻ' | 'ẽ' | 'ê' | 'ề' | 'ế' | 'ệ' | 'ể' | 'ễ' => {
                                'e'
                            }
                            'ì' | 'í' | 'ị' | 'ỉ' | 'ĩ' => 'i',
                            'ò' | 'ó' | 'ọ' | 'ỏ' | 'õ' | 'ô' | 'ồ' | 'ố' | 'ộ' | 'ổ' | 'ỗ'
                            | 'ơ' | 'ờ' | 'ớ' | 'ợ' | 'ở' | 'ỡ' => 'o',
                            'ù' | 'ú' | 'ụ' | 'ủ' | 'ũ' | 'ư' | 'ừ' | 'ứ' | 'ự' | 'ử' | 'ữ' => {
                                'u'
                            }
                            'ỳ' | 'ý' | 'ỵ' | 'ỷ' | 'ỹ' => 'y',
                            _ => c,
                        })
                        .collect();
                    Value::String(format!("{}@{}", safe_email_name, dom))
                } else if cn.contains("phone") || cn.contains("tel") {
                    if locale == "vi" {
                        let prefixes = &[
                            "090", "091", "098", "096", "097", "032", "035", "086", "070", "079",
                            "089",
                        ];
                        let prefix = prefixes.choose(&mut rng).copied().unwrap_or("098");
                        let suffix: String =
                            (0..7).map(|_| rng.gen_range(0..10).to_string()).collect();
                        Value::String(format!("{}{}", prefix, suffix))
                    } else {
                        let area = rng.gen_range(200..999);
                        let prefix = rng.gen_range(200..999);
                        let line = rng.gen_range(1000..9999);
                        Value::String(format!("+1 ({}) {}-{}", area, prefix, line))
                    }
                } else if cn.contains("name") {
                    if locale == "vi" {
                        let l = VI_LAST_NAMES.choose(&mut rng).copied().unwrap_or("Nguyễn");
                        let m = VI_MIDDLE_NAMES.choose(&mut rng).copied().unwrap_or("Văn");
                        let f = VI_FIRST_NAMES.choose(&mut rng).copied().unwrap_or("An");
                        Value::String(format!("{} {} {}", l, m, f))
                    } else if locale == "en" {
                        let f = EN_FIRST_NAMES.choose(&mut rng).copied().unwrap_or("John");
                        let l = EN_LAST_NAMES.choose(&mut rng).copied().unwrap_or("Doe");
                        Value::String(format!("{} {}", f, l))
                    } else {
                        let f = FIRST_NAMES.choose(&mut rng).copied().unwrap_or("John");
                        let l = LAST_NAMES.choose(&mut rng).copied().unwrap_or("Doe");
                        Value::String(format!("{} {}", f, l))
                    }
                } else if cn.contains("address") {
                    let num = rng.gen_range(1..999);
                    if locale == "vi" {
                        let street = VI_STREETS.choose(&mut rng).copied().unwrap_or("Nguyễn Huệ");
                        let city = VI_CITIES
                            .choose(&mut rng)
                            .copied()
                            .unwrap_or("TP. Hồ Chí Minh");
                        Value::String(format!("{} Đường {}, {}", num, street, city))
                    } else if locale == "en" {
                        let street = EN_STREETS.choose(&mut rng).copied().unwrap_or("Main St");
                        let city = EN_CITIES.choose(&mut rng).copied().unwrap_or("New York");
                        Value::String(format!("{} {}, {}", num, street, city))
                    } else {
                        let street = STREETS.choose(&mut rng).copied().unwrap_or("Main St");
                        let city = CITIES.choose(&mut rng).copied().unwrap_or("Hanoi");
                        Value::String(format!("{} {}, {}", num, street, city))
                    }
                } else if cn.contains("created")
                    || cn.contains("updated")
                    || dt.contains("date")
                    || dt.contains("time")
                {
                    let secs_in_year = 365 * 24 * 60 * 60;
                    let offset = rng.gen_range(0..secs_in_year);
                    let now = chrono::Utc::now().timestamp();
                    let is_future = config.date_range.as_deref().unwrap_or("past") == "future";
                    let rand_ts = if is_future {
                        now + offset
                    } else {
                        now - offset
                    };
                    let dt = chrono::DateTime::from_timestamp(rand_ts, 0)
                        .unwrap_or_else(chrono::Utc::now);
                    Value::String(dt.to_rfc3339())
                } else if dt.contains("bool") {
                    Value::Bool(rng.gen::<bool>())
                } else if dt.contains("int")
                    || dt.contains("serial")
                    || dt.contains("float")
                    || dt.contains("double")
                    || dt.contains("decimal")
                    || dt.contains("numeric")
                {
                    if dt.contains("int") || dt.contains("serial") {
                        Value::Number(rng.gen_range(1..1000).into())
                    } else {
                        let r = rng.gen_range(1.0..1000.0);
                        if let Some(n) = serde_json::Number::from_f64(r) {
                            Value::Number(n)
                        } else {
                            Value::String(format!("{:.2}", r))
                        }
                    }
                } else {
                    let count = rng.gen_range(3..8);
                    let mut words = Vec::new();
                    for _ in 0..count {
                        words.push(*LOREM_WORDS.choose(&mut rng).unwrap_or(&"lorem"));
                    }
                    Value::String(words.join(" "))
                }
            }
        };

        if config.text_sequence.unwrap_or(false) {
            if let Value::String(s) = val {
                val = Value::String(format!("{}_{}", s, counter));
            }
        }

        if !is_unique || val == Value::Null {
            return val;
        }

        let val_str = match &val {
            Value::Null => "null".to_string(),
            Value::Bool(b) => b.to_string(),
            Value::Number(n) => n.to_string(),
            Value::String(s) => s.clone(),
            _ => serde_json::to_string(&val).unwrap_or_default(),
        };

        if unique_set.insert(val_str) || retries > 100 {
            return val;
        }
        retries += 1;
    }
}

/// Project parent-key rows from `res` onto child FK column names.
fn parent_key_rows(
    res: &QueryResult,
    child_cols: &[String],
    parent_cols: &[String],
) -> Vec<HashMap<String, Value>> {
    let pairs: Vec<(&String, usize)> = child_cols
        .iter()
        .zip(parent_cols)
        .filter_map(|(c, p)| res.column_index(p).map(|idx| (c, idx)))
        .collect();
    res.rows
        .iter()
        .map(|row| {
            pairs
                .iter()
                .filter_map(|(c, idx)| row.get(*idx).map(|v| ((*c).clone(), v.clone())))
                .collect()
        })
        .collect()
}

// Internal recursive function to handle foreign key table generation returning BoxFuture
fn generate_mock_data_internal(
    conn_id: String,
    table: String,
    namespace: Option<String>,
    options: MockGenerationOptions,
    state: AppState,
    depth: usize,
) -> BoxFuture<'static, Result<(), AppError>> {
    async move {
        if depth > 3 {
            return Ok(());
        }

        let driver = state.driver(&conn_id)?;
        let db_type = state.db_type(&conn_id)?;
        let ns = namespace.as_deref();

        // 1. Describe table
        let db_columns = driver.describe_table_in(ns, &table).await?;

        // 2. Fetch foreign keys
        let fks = driver.list_foreign_keys_in(ns, &table).await.unwrap_or_default();

        // 3. Resolve parent keys.
        let mut fk_parent_rows: HashMap<String, Vec<HashMap<String, Value>>> = HashMap::new();

        for fk in &fks {
            let child_cols: Vec<String> = fk.columns.split(',').map(|s| s.trim().to_string()).collect();
            let parent_cols: Vec<String> = fk.referenced_columns.split(',').map(|s| s.trim().to_string()).collect();

            if child_cols.is_empty() || parent_cols.is_empty() {
                continue;
            }

            // Query parent values
            let parent_cols_quoted: Vec<String> = parent_cols.iter().map(|c| quote_column(&db_type, c)).collect();
            let parent_table_quoted = quote_table(&db_type, &fk.referenced_table, ns);
            let select_sql = format!(
                "SELECT DISTINCT {} FROM {} LIMIT 100",
                parent_cols_quoted.join(", "),
                parent_table_quoted
            );

            let mut parent_rows = Vec::new();
            if let Ok(res) = driver.run_query_in(ns, &select_sql).await {
                parent_rows.extend(parent_key_rows(&res, &child_cols, &parent_cols));
            }

            // If empty and populate_parents is true, recursively generate parent records
            if parent_rows.is_empty() && options.populate_parents {
                let parent_opts = MockGenerationOptions {
                    count: 10,
                    populate_parents: true,
                    locale: options.locale.clone(),
                    columns: vec![],
                };

                let conn_id_clone = conn_id.clone();
                let ref_table = fk.referenced_table.clone();
                let namespace_clone = namespace.clone();
                let state_clone = state.clone();

                if let Err(e) = generate_mock_data_internal(
                    conn_id_clone,
                    ref_table,
                    namespace_clone,
                    parent_opts,
                    state_clone,
                    depth + 1,
                ).await {
                    println!("Failed to recursively generate parent table: {}", e.0);
                }

                // Query parent keys again after recursive populate
                if let Ok(res) = driver.run_query_in(ns, &select_sql).await {
                    parent_rows.extend(parent_key_rows(&res, &child_cols, &parent_cols));
                }
            }

            fk_parent_rows.insert(fk.name.clone(), parent_rows);
        }

        // Determine columns to insert
        let mut column_configs = options.columns.clone();
        if column_configs.is_empty() {
            for col in &db_columns {
                column_configs.push(MockColumnConfig {
                    name: col.name.clone(),
                    generator_type: "default".to_string(),
                    min_value: None,
                    max_value: None,
                    custom_list: None,
                    null_percentage: None,
                    unique: Some(col.is_pk),
                    date_range: None,
                    text_sequence: None,
                    list_sequential: None,
                });
            }
        }

        // Determine starting index for auto-increment keys
        let mut pkey_counters = HashMap::new();
        for col in &db_columns {
            if col.is_pk && (col.data_type.to_lowercase().contains("int") || col.data_type.to_lowercase().contains("serial")) {
                let col_quoted = quote_column(&db_type, &col.name);
                let table_quoted = quote_table(&db_type, &table, ns);
                let max_sql = format!(
                    "SELECT {} FROM {} ORDER BY {} DESC LIMIT 1",
                    col_quoted, table_quoted, col_quoted
                );
                let mut start_val = 1;
                if let Ok(res) = driver.run_query_in(ns, &max_sql).await {
                    if let Some(num) = res.cell(0, &col.name).and_then(Value::as_i64) {
                        start_val = num + 1;
                    }
                }
                pkey_counters.insert(col.name.clone(), start_val);
            }
        }

        let mut columns_to_insert = Vec::new();
        for cfg in &column_configs {
            columns_to_insert.push(cfg.name.clone());
        }

        // Generate rows within a boxed local block so `rng` (not Send) is dropped before we await `bulk_insert`
        let generated_rows = {
            let mut rng = rand::thread_rng();
            let locale = options.locale.as_deref().unwrap_or("global");
            let mut unique_cache: HashMap<String, HashSet<String>> = HashMap::new();
            let mut rows = Vec::new();

            for i in 0..options.count {
                let mut temp_row_map: HashMap<String, Value> = HashMap::new();

                // A. Populate foreign key references
                for fk in &fks {
                    let child_cols: Vec<String> = fk.columns.split(',').map(|s| s.trim().to_string()).collect();
                    if let Some(parent_rows) = fk_parent_rows.get(&fk.name) {
                        if !parent_rows.is_empty() {
                            if let Some(chosen_parent_row) = parent_rows.choose(&mut rng) {
                                for (c_col, val) in chosen_parent_row {
                                    temp_row_map.insert(c_col.clone(), val.clone());
                                }
                            }
                        } else {
                            for c_col in &child_cols {
                                if let Some(db_col) = db_columns.iter().find(|c| c.name == *c_col) {
                                    if !db_col.nullable {
                                        return Err(AppError::new(format!(
                                            "Foreign key constraint violation: Column '{}' in table '{}' is NOT NULL, but parent table '{}' has no records.",
                                            c_col, table, fk.referenced_table
                                        )));
                                    }
                                }
                                temp_row_map.insert(c_col.clone(), Value::Null);
                            }
                        }
                    }
                }

                // B. Generate remaining columns
                for cfg in &column_configs {
                    if temp_row_map.contains_key(&cfg.name) {
                        continue;
                    }

                    let db_col = db_columns.iter().find(|c| c.name == cfg.name);
                    let data_type = db_col.map(|c| c.data_type.as_str()).unwrap_or("mixed");

                    let unique_set = unique_cache.entry(cfg.name.clone()).or_default();
                    let counter_val = pkey_counters.get(&cfg.name).copied().unwrap_or(1) + (i as i64);

                    let gen_type = if db_col.is_some() && fks.iter().any(|fk| fk.columns.split(',').map(|s| s.trim()).any(|c| c == cfg.name)) {
                        "foreign_key"
                    } else {
                        cfg.generator_type.as_str()
                    };

                    let is_unique = cfg.unique.unwrap_or(false) || db_col.map(|c| c.is_pk).unwrap_or(false);

                    let val = if gen_type == "foreign_key" {
                        Value::Null
                    } else {
                        generate_value(&cfg.name, data_type, gen_type, cfg, unique_set, counter_val, is_unique, locale)
                    };

                    let is_nullable = db_col.map(|c| c.nullable).unwrap_or(true);
                    let final_val = if val == Value::Null && !is_nullable {
                        let mut dummy_cfg = cfg.clone();
                        dummy_cfg.null_percentage = Some(0);
                        generate_value(&cfg.name, data_type, "default", &dummy_cfg, unique_set, counter_val, is_unique, locale)
                    } else {
                        val
                    };

                    temp_row_map.insert(cfg.name.clone(), final_val);
                }

                // Order the generated values
                let mut row_values = Vec::new();
                for col_name in &columns_to_insert {
                    let val = temp_row_map.get(col_name).cloned().unwrap_or(Value::Null);
                    row_values.push(val);
                }
                rows.push(row_values);
            }
            Ok::<Vec<Vec<Value>>, AppError>(rows)
        }?;

        // 5. Bulk insert
        driver.bulk_insert_in(ns, &table, &columns_to_insert, generated_rows).await?;

        Ok(())
    }.boxed()
}

pub const MAX_MOCK_COUNT: usize = 10_000;

pub fn validate_mock_options(options: &MockGenerationOptions) -> Result<(), AppError> {
    if options.count == 0 || options.count > MAX_MOCK_COUNT {
        return Err(AppError::new(format!(
            "Mock data count must be between 1 and {MAX_MOCK_COUNT}."
        )));
    }
    Ok(())
}

#[tauri::command]
pub async fn generate_mock_data(
    conn_id: String,
    table: String,
    options: MockGenerationOptions,
    namespace: Option<String>,
    state: State<'_, AppState>,
) -> Result<(), AppError> {
    validate_mock_options(&options)?;

    if state.is_read_only(&conn_id) {
        return Err(AppError::new(
            "Database connection is in Read-Only mode. Generating mock data is blocked.",
        ));
    }

    let app_state = state.inner().clone();
    generate_mock_data_internal(conn_id, table, namespace, options, app_state, 0).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn test_validate_mock_options() {
        let valid = MockGenerationOptions {
            count: 100,
            populate_parents: false,
            locale: None,
            columns: vec![],
        };
        assert!(validate_mock_options(&valid).is_ok());

        let zero = MockGenerationOptions {
            count: 0,
            ..valid.clone()
        };
        assert!(validate_mock_options(&zero).is_err());

        let max = MockGenerationOptions {
            count: MAX_MOCK_COUNT,
            ..valid.clone()
        };
        assert!(validate_mock_options(&max).is_ok());

        let too_many = MockGenerationOptions {
            count: MAX_MOCK_COUNT + 1,
            ..valid
        };
        assert!(validate_mock_options(&too_many).is_err());
    }

    #[test]
    fn parent_key_rows_maps_parent_columns_to_child_names() {
        let res = QueryResult {
            columns: vec!["id".into(), "org_id".into()],
            rows: vec![vec![json!(1), json!(10)], vec![json!(2), json!(20)]],
            rows_affected: None,
            execution_log: None,
        };
        let rows = parent_key_rows(&res, &["user_id".into()], &["id".into()]);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].get("user_id"), Some(&json!(1)));
        assert_eq!(rows[1].get("user_id"), Some(&json!(2)));
    }
}

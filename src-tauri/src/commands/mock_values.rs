use super::*;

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

// Generate single mock value based on generator type
#[allow(clippy::too_many_arguments)]
pub(super) fn generate_value(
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

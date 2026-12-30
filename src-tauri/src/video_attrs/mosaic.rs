use regex::Regex;
use std::sync::LazyLock;
use unicode_normalization::UnicodeNormalization;

const STOP: &str = "PART VOL EP DISC CD DVD BD HD FHD UHD SD SEASON EPISODE IMG DSC DSCN DSCF VID MVI PXL SCAN PAGE CH
CHAPTER NO MP AAC AC DTS WEB BLURAY HEVC AVC FPS KBPS TRACK PIC PHOTO SCREENSHOT WX QQ MMEXPORT WIN
REV TS FLAC MKV AVI COPY NEW TMP TEMP VER VERSION BOOK LESSON CLASS DAY WEEK YEAR SAMPLE PREVIEW
TRAILER CAM GOPR DJI CIMG PICT BIT RIP BDRIP DVDRIP WEBRIP WEBDL HDRIP HDTV HDR XVID DIVX RMVB WMV WEBM FLV";
const EXCLUDED: &str = "MD MDX MDL MDS MDSR MDHG MDHT MDWP MSD MKY MPG MCY MTVQ PMC PMX PMA PMS PMD TM TMW TMQ TMY JD JDSY JDYP JDKR
XK XKG XKQP XKVP XKTV XSJ XSJKY LY QQCM QQOG RAS RS IDG GDCM BLX SWAG FC HEYZO MADOU CM CLIP VLOG VIDEO MOVIE FILM TRIP TEST";

pub(super) fn extract(stem: &str) -> String {
    static SITE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?:^|[^A-Z0-9-])(?:WWW\.)?[A-Z0-9]+\.(?:COM|NET|ORG|CC|LA|ME|TV|XYZ|TOP|CLUB|VIP|INFO)(?:$|[^A-Z0-9])").unwrap()
    });
    static CODE: LazyLock<Regex> = LazyLock::new(|| {
        let maker =
            "1PONDO|1PON|CARIBBEANCOMPR|CARIBBEANCOM|CARIBPR|CARIB|PACOPACOMAMA|PACO|10MUSUME|10MU";
        Regex::new(&format!(r"(?:^|[^A-Z0-9])(?:({maker})[-_ ]?([0-9]{{6}})[-_ ]([0-9]{{2,3}})|([0-9]{{6}})[-_]([0-9]{{2,3}})[-_ ]({maker})|HEYZO[-_ ]?(?:HD[-_ ]?)?([0-9]{{3,4}})|FC2[-_ ]?(?:PPV[-_ ]?)?([0-9]{{5,8}})|([0-9]{{0,3}}[A-Z]{{2,8}})([-_]?)([0-9]{{2,6}}))")).unwrap()
    });
    let upper = stem.nfkc().collect::<String>().to_ascii_uppercase();
    let text = SITE.replace_all(&upper, " ");
    for c in CODE.captures_iter(&text) {
        if text[c.get(0).unwrap().end()..].starts_with(|x: char| x.is_ascii_digit()) {
            continue;
        }
        if let Some(m) = c.get(1) {
            return format!("{}-{}-{}", m.as_str(), &c[2], &c[3]);
        }
        if let Some(m) = c.get(6) {
            return format!("{}-{}-{}", m.as_str(), &c[4], &c[5]);
        }
        if let Some(n) = c.get(7) {
            return format!("HEYZO-{}", n.as_str());
        }
        if let Some(n) = c.get(8) {
            return format!("FC2-PPV-{}", n.as_str());
        }
        let pre = &c[9];
        let letters = pre.trim_start_matches(|c: char| c.is_ascii_digit());
        let tight = c[10].is_empty();
        let n = &c[11];
        if STOP.split_whitespace().any(|s| s == letters)
            || (tight && (letters.len() > 6 || n.len() < 3))
        {
            continue;
        }
        if n.len() >= 5 && n.starts_with('0') {
            return format!(
                "{}-{:0>3}",
                if tight { letters } else { pre },
                n.trim_start_matches('0')
            );
        }
        return format!("{pre}-{n}");
    }
    String::new()
}

fn standard(code: &str) -> bool {
    static RE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^([0-9]{0,3})([A-Z]{2,6})-([0-9]{2,5})$").unwrap());
    let code = code.trim().to_ascii_uppercase();
    RE.captures(&code).is_some_and(|c| {
        &c[1] != "91"
            && !EXCLUDED.split_whitespace().any(|s| s == &c[2])
            && !(c[3].len() == 4 && (c[3].starts_with("19") || c[3].starts_with("20")))
    })
}

fn uncensored_code(text: &str) -> bool {
    static CODE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)(?:^|[^a-z0-9])(?:fc2[-_ ]?ppv[-_ ]?\d+|(?:fc2[-_ ]?\d{5,7}|\d{6}[-_]\d{3}|heyzo[-_ ]?(?:hd[-_ ]?)?\d{4})(?:$|\D)|[nk]\d{4}(?:$|[^a-z0-9]))|1pondo|10musume|pacopacomama|一本道|加勒比(?:$|[^海])|东京热|東京熱").unwrap()
    });
    let lower = text.to_ascii_lowercase();
    CODE.is_match(text)
        || lower.match_indices("carib").any(|(pos, _)| {
            let tail = &lower[pos + 5..];
            !tail.starts_with("bean") || tail.starts_with("beancom")
        })
}

fn text_hint(text: &str) -> bool {
    text.contains("流出")
        || ["无码", "無碼"].iter().any(|word| {
            text.match_indices(word).any(|(i, _)| {
                !["非", "没有", "沒有"]
                    .iter()
                    .any(|neg| text[..i].ends_with(neg))
            })
        })
}

pub(super) fn detect(path: &str, code: &str, tags: &[String], plot: &str) -> &'static str {
    static UN: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)无码|無碼|破解|流出|uncensored|步兵|无修正|無修正|-uc(?:$|[^a-z0-9])|-u(?:$|[\s._\-\[\])])").unwrap()
    });
    static DIR: LazyLock<Regex> =
        LazyLock::new(|| Regex::new("(?i)^无$|^無$|无码|無碼|步兵|uncensored").unwrap());
    static CEN: LazyLock<Regex> = LazyLock::new(|| Regex::new("有码|有碼|骑兵|騎兵").unwrap());
    let path = path.nfkc().collect::<String>();
    let mut parts = path.split(['/', '\\']).map(str::trim);
    let name = parts.next_back().unwrap_or_default();
    let stem = name.rsplit_once('.').map_or(name, |(s, _)| s);
    if UN.is_match(stem)
        || uncensored_code(stem)
        || uncensored_code(code)
        || tags.iter().any(|t| text_hint(t))
        || text_hint(plot)
        || parts.clone().any(|s| DIR.is_match(s))
    {
        "uncensored"
    } else if parts.any(|s| {
        matches!(s, "骑" | "騎") || CEN.is_match(s) || s.to_ascii_lowercase().contains("censored")
    }) || CEN.is_match(stem)
        || standard(code)
        || standard(&extract(stem))
    {
        "censored"
    } else {
        ""
    }
}

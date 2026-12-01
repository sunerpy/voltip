//! What a local model writes besides words (docs/dictation.md §10.10): Google's MedASR spells out
//! dictated punctuation as `{period}`, `{comma}`, `{new paragraph}` and section headers as
//! `[EXAM TYPE]`. [`convert`] turns that into the text a person would have typed: the marks after
//! their word, a blank line for a new paragraph, each header at the start of a line as
//! `EXAM TYPE:`. It runs once per recognised text, after the model's pieces are joined
//! (`voltip_asr_local::LocalTranscriber`), so it is the dictionary's and the polish's input.

use std::borrow::Cow;

use serde::{Deserialize, Serialize};

/// How a model marks what is not a word.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Markup {
    /// Plain text: what the model writes is the text.
    #[default]
    None,
    /// MedASR's dictation marks (`{period}`, `[EXAM TYPE]`).
    MedAsr,
}

/// The dictated marks MedASR writes and what each stands for. Seen in its output on 2026-11-30:
/// period, comma, colon, new paragraph; the rest are the other dictation commands of its kind.
const MARKS: [(&str, Mark); 9] = [
    ("period", Mark::Punct('.')),
    ("comma", Mark::Punct(',')),
    ("colon", Mark::Punct(':')),
    ("semicolon", Mark::Punct(';')),
    ("question mark", Mark::Punct('?')),
    ("exclamation point", Mark::Punct('!')),
    ("exclamation mark", Mark::Punct('!')),
    ("new paragraph", Mark::Paragraph),
    ("new line", Mark::Line),
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Mark {
    Punct(char),
    Paragraph,
    Line,
}

/// `text` as `markup` says to read it. Text without any mark comes back borrowed.
pub fn convert(markup: Markup, text: &str) -> Cow<'_, str> {
    match markup {
        Markup::None => Cow::Borrowed(text),
        Markup::MedAsr if !text.contains(['{', '[']) => Cow::Borrowed(text),
        Markup::MedAsr => Cow::Owned(medasr(text)),
    }
}

/// One piece of MedASR's output.
enum Token<'a> {
    Word(&'a str),
    Mark(Mark),
    Header(&'a str),
    /// A `{…}` this table does not know: kept as written, for the person to read.
    Unknown(&'a str),
}

fn tokens(text: &str) -> Vec<Token<'_>> {
    let mut out = Vec::new();
    let mut rest = text;
    while let Some(start) = rest.find(['{', '[']) {
        words(&rest[..start], &mut out);
        let open = &rest[start..];
        let close = if open.starts_with('{') { '}' } else { ']' };
        let Some(end) = open.find(close) else {
            // An opening without its close is a word.
            words(open, &mut out);
            rest = "";
            break;
        };
        let inner = open[1..end].trim();
        if close == '}' {
            let mark = MARKS.iter().find(|(name, _)| inner.eq_ignore_ascii_case(name)).map(|(_, m)| *m);
            out.push(mark.map_or(Token::Unknown(&open[..=end]), Token::Mark));
        } else if is_header(inner) {
            out.push(Token::Header(inner));
        } else {
            words(&open[..=end], &mut out);
        }
        rest = &open[end + 1..];
    }
    words(rest, &mut out);
    out
}

fn words<'a>(text: &'a str, out: &mut Vec<Token<'a>>) {
    out.extend(text.split_whitespace().map(Token::Word));
}

/// A section header: capitals, digits and the few signs a header name uses, with a capital.
fn is_header(inner: &str) -> bool {
    !inner.is_empty()
        && inner.chars().any(|c| c.is_ascii_uppercase())
        && inner.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || matches!(c, ' ' | '/' | '&' | '-'))
}

fn medasr(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    // Whether the next word needs a space before it (false at the start of a line).
    let mut spaced = false;
    // A header was just written: its own colon stands, a dictated one right after is dropped.
    let mut after_header = false;
    for token in tokens(text) {
        match token {
            Token::Word(word) | Token::Unknown(word) => {
                if spaced {
                    out.push(' ');
                }
                out.push_str(word);
                spaced = true;
                after_header = false;
            }
            Token::Mark(Mark::Punct(':')) if after_header => after_header = false,
            Token::Mark(Mark::Punct(mark)) => {
                trim_end_spaces(&mut out);
                out.push(mark);
                spaced = true;
                after_header = false;
            }
            Token::Mark(Mark::Paragraph) => {
                end_line(&mut out);
                if !out.is_empty() && !out.ends_with("\n\n") {
                    out.push('\n');
                }
                spaced = false;
                after_header = false;
            }
            Token::Mark(Mark::Line) => {
                end_line(&mut out);
                spaced = false;
                after_header = false;
            }
            Token::Header(name) => {
                end_line(&mut out);
                out.push_str(&name.split_whitespace().collect::<Vec<_>>().join(" "));
                out.push(':');
                spaced = true;
                after_header = true;
            }
        }
    }
    trim_end_spaces(&mut out);
    while out.ends_with('\n') {
        out.pop();
    }
    out
}

fn trim_end_spaces(out: &mut String) {
    while out.ends_with(' ') {
        out.pop();
    }
}

/// End the current line, unless the text is empty or already at the start of a line.
fn end_line(out: &mut String) {
    trim_end_spaces(out);
    if !out.is_empty() && !out.ends_with('\n') {
        out.push('\n');
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// MedASR's output for a dictated CT report (transcribe.cpp 0.4.1, medasr-Q8_0.gguf,
    /// 2026-11-30): each header on a line of its own, the dictated marks after their word, a blank
    /// line where the speaker said "new paragraph", and no doubled colon after a header.
    #[test]
    fn a_dictated_report_reads_as_typed() {
        let raw = "[EXAM TYPE] CT chest PE protocol {period} [INDICATION] 54-year-old female, shortness of breath, evaluate for PE {period} [TECHNIQUE] Standard protocol {period} [FINDINGS] {colon} Pulmonary vasculature {colon} The main PA is patent {period} There are filling defects in the segmental branches of the right lower lobe {comma} compatible with acute PE {period} No saddle embolus {period} Lungs {colon} No pneumothorax {period} Small bilateral effusions {comma} right greater than left {period} {new paragraph} [IMPRESSION] {colon} Acute segmental PE, right lower lobe {period}";
        assert_eq!(
            convert(Markup::MedAsr, raw),
            "EXAM TYPE: CT chest PE protocol.\n\
             INDICATION: 54-year-old female, shortness of breath, evaluate for PE.\n\
             TECHNIQUE: Standard protocol.\n\
             FINDINGS: Pulmonary vasculature: The main PA is patent. There are filling defects in the segmental branches of the right lower lobe, compatible with acute PE. No saddle embolus. Lungs: No pneumothorax. Small bilateral effusions, right greater than left.\n\
             \n\
             IMPRESSION: Acute segmental PE, right lower lobe."
        );
    }

    /// Without dictated marks MedASR writes ordinary punctuation: the text stays as it is, borrowed.
    #[test]
    fn plain_text_is_left_alone() {
        let raw = "Biopsy is a medical procedure in which a sample of tissue is removed from the body for examination. Osteoporosis is a condition in which bones become weak and brittle, increasing the risk of fractures.";
        assert!(matches!(convert(Markup::MedAsr, raw), Cow::Borrowed(t) if t == raw));
        assert!(matches!(convert(Markup::None, "x {period} [A]"), Cow::Borrowed("x {period} [A]")), "a model without markup is never touched");
    }

    /// A header MedASR put in the middle of a sentence (seen 2026-11-30) still starts a line: the
    /// conversion does not guess, and the text is the person's to check.
    #[test]
    fn a_header_inside_a_sentence_starts_a_line() {
        let raw = "Oxygen saturation is 98% on room air. The [DIAGNOSES] Includes cholecystitis, gastritis, and acid reflux.";
        assert_eq!(convert(Markup::MedAsr, raw), "Oxygen saturation is 98% on room air. The\nDIAGNOSES: Includes cholecystitis, gastritis, and acid reflux.");
    }

    /// The other dictation commands, a new line, unknown marks kept as written, brackets that are
    /// not a header, and an opening without its close.
    #[test]
    fn marks_lines_and_what_is_not_a_mark() {
        assert_eq!(convert(Markup::MedAsr, "Any pain {question mark} No {exclamation point} Mild {semicolon} stable"), "Any pain? No! Mild; stable");
        assert_eq!(convert(Markup::MedAsr, "Line one {new line} line two {NEW PARAGRAPH} {new paragraph} end"), "Line one\nline two\n\nend");
        assert_eq!(convert(Markup::MedAsr, "Dose {slash} day"), "Dose {slash} day");
        assert_eq!(convert(Markup::MedAsr, "See note [a] and [ICU 2] now"), "See note [a] and\nICU 2: now");
        assert_eq!(convert(Markup::MedAsr, "Open { brace and [ bracket"), "Open { brace and [ bracket");
        assert_eq!(convert(Markup::MedAsr, "  {period}  "), ".");
        assert_eq!(convert(Markup::MedAsr, "{new paragraph} [FINDINGS] Clear {period} {new paragraph}"), "FINDINGS: Clear.");
    }
}

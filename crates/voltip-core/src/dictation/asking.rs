//! What spoken words about a selection ask for (docs/dictation.md §39.3). One key serves a change of
//! the selected text and a question about it, and the model that answers says which of the two it
//! was. It is wrong now and then, and one of its two mistakes costs the user their text: a rewrite
//! written over what they only asked about. So the words are read here as well. What reads as a
//! question, or asks for new text or a summary, is never written over the selection by itself: it
//! is shown, and a rewrite among such answers waits for the user's word.

use crate::engines::ChineseScript;

/// Words of a question wherever they stand.
const QUESTIONS: [&str; 26] = [
    "什么",
    "怎么",
    "怎样",
    "如何",
    "为何",
    "哪",
    "谁",
    "啥",
    "多少",
    "多久",
    "多长",
    "几点",
    "几号",
    "有几",
    "第几",
    "是不是",
    "有没有",
    "会不会",
    "要不要",
    "对不对",
    "该不该",
    "合不合",
    "算不算",
    "是否",
    "请问",
    "请教",
];

/// Words an English question starts with.
const QUESTIONS_EN: [&str; 44] = [
    "what",
    "what's",
    "how",
    "how's",
    "why",
    "who",
    "who's",
    "whose",
    "whom",
    "when",
    "where",
    "which",
    "is",
    "isn't",
    "are",
    "aren't",
    "am",
    "was",
    "wasn't",
    "were",
    "does",
    "doesn't",
    "do",
    "don't",
    "did",
    "didn't",
    "has",
    "hasn't",
    "have",
    "haven't",
    "had",
    "should",
    "shouldn't",
    "shall",
    "would",
    "wouldn't",
    "will",
    "can",
    "can't",
    "could",
    "couldn't",
    "may",
    "might",
    "any",
];

/// Question words that ask nothing: 「改成谁都能看懂的话」.
const NOT_ASKED: [&str; 8] = ["谁都", "谁也", "哪里都", "哪儿都", "哪都", "什么都", "怎么都", "多少有"];

/// Openings that dress a request up as a question: what follows is what is asked for.
const POLITE: [&str; 19] = [
    "能不能",
    "可不可以",
    "可不可",
    "能否",
    "可否",
    "可以",
    "能",
    "麻烦",
    "请",
    "帮我",
    "帮忙",
    "给我",
    "can you",
    "could you",
    "would you",
    "will you",
    "can we",
    "could we",
    "please",
];

/// How other languages dress a request up as a question, at its start: whether it is one of a change
/// is not read here.
const POLITE_ELSEWHERE: [&str; 26] = [
    "puedes",
    "puede",
    "podrías",
    "podrias",
    "podría",
    "podria",
    "peux-tu",
    "pouvez-vous",
    "pourrais-tu",
    "pourriez-vous",
    "tu peux",
    "vous pouvez",
    "kannst du",
    "könntest du",
    "können sie",
    "könnten sie",
    "würdest du",
    "würden sie",
    "você pode",
    "pode",
    "poderia",
    "puoi",
    "potresti",
    "можешь",
    "можете",
    "не могли бы",
];

/// The same in Japanese and Korean, wherever it stands: 「してもらえますか」, 「해 줄 수 있을까」.
const POLITE_WITHIN: [&str; 19] = [
    "てくれ",
    "でくれ",
    "てもらえ",
    "でもらえ",
    "ていただけ",
    "でいただけ",
    "てほしい",
    "てください",
    "でください",
    "くできま",
    "にできま",
    "줄 수 있",
    "줄수 있",
    "주실 수 있",
    "줄래",
    "주실래",
    "주세요",
    "주시겠",
    "주면",
];

/// Openings that say nothing.
const FILLERS: [&str; 9] = ["你", "再", "那", "有的话", "如果有", "要是有", "就", "hey", "just"];

/// A clause of a nod and nothing else, once 「吧」 and the like are off: 「改短一点，好吧？」.
const NODS_ALONE: [&str; 10] = ["好", "好的", "行", "可以", "看", "ok", "okay", "right", "all right", "alright"];

/// Words between two requests in one breath: 「检查一下有没有错别字并改正」.
const AND_THEN: [&str; 6] = ["并且", "并", "然后", "顺便", "有的话", "有就"];

/// Endings that ask for a nod after a request (「改短一点，好吗」), and may ask for an opinion.
const NODS: [&str; 9] = ["好不好", "行不行", "可不可以", "可以吗", "行吗", "好吗", "可以么", "行么", "好么"];

/// Endings that say nothing.
const ENDINGS: [&str; 5] = ["吧", "嘛", "呗", "谢谢", "please"];

/// Words that ask for a change of the text at hand.
const CHANGES: [&str; 45] = [
    "改", "换成", "替换", "翻译", "译成", "译为", "润色", "重写", "缩短", "缩写", "精简", "精炼", "简化", "扩写", "展开", "删", "去掉", "去除", "加上", "加个",
    "加一", "加点", "加几", "加入", "添加", "增加", "补充", "补上", "插入", "调整", "整理", "排版", "排成", "分成", "拆成", "合并", "转成", "转为", "变成",
    "写成", "列成", "修正", "修饰", "一点", "一些",
];

/// The same in English, whole words.
const CHANGES_EN: [&str; 50] = [
    "make",
    "rewrite",
    "translate",
    "fix",
    "shorten",
    "change",
    "correct",
    "polish",
    "rephrase",
    "reword",
    "turn",
    "convert",
    "remove",
    "delete",
    "drop",
    "add",
    "replace",
    "expand",
    "lengthen",
    "format",
    "reformat",
    "simplify",
    "tighten",
    "trim",
    "improve",
    "edit",
    "cut",
    "capitalize",
    "sort",
    "reorder",
    "split",
    "merge",
    "swap",
    "insert",
    "proofread",
    "paraphrase",
    "adjust",
    "revise",
    "clean",
    "put",
    "more",
    "less",
    "shorter",
    "longer",
    "simpler",
    "clearer",
    "nicer",
    "friendlier",
    "politer",
    "say",
];

/// Requests for text of its own: new, a summary, or something to read about the selection.
const TO_READ: [&str; 54] = [
    "备选",
    "候选",
    "写一段",
    "写一个",
    "写一封",
    "写一条",
    "写一篇",
    "写一份",
    "写一句",
    "写一首",
    "写一些",
    "写个",
    "写封",
    "写段",
    "写条",
    "写篇",
    "写份",
    "写句",
    "写几",
    "想一个",
    "想一句",
    "想个",
    "想几",
    "起一个",
    "起个",
    "取一个",
    "取个",
    "拟一",
    "拟个",
    "拟份",
    "列出",
    "列一下",
    "总结",
    "概括",
    "归纳",
    "提炼",
    "提取",
    "摘要",
    "回复",
    "回答",
    "回他",
    "回她",
    "检查",
    "看看",
    "找出",
    "分析",
    "评价",
    "评估",
    "点评",
    "解释",
    "讲讲",
    "讲解",
    "说说",
    "告诉我",
];

/// The same in English, at the start of what is asked for.
const TO_READ_EN: [&str; 32] = [
    "write a ",
    "write an ",
    "write me ",
    "write some ",
    "write back",
    "write one ",
    "draft",
    "compose",
    "suggest",
    "come up with",
    "summarize",
    "summarise",
    "sum up",
    "summary",
    "list ",
    "extract",
    "explain",
    "describe",
    "tell me",
    "give me",
    "show me",
    "reply",
    "respond",
    "answer",
    "check",
    "find ",
    "count ",
    "analyze",
    "analyse",
    "evaluate",
    "review",
    "compare",
];

/// What such a request ends with: 「给点修改建议」 has a word of a change in it and asks for none.
const ENDS_TO_READ: [&str; 7] = ["建议", "意见", "看法", "想法", "区别", "意思", "含义"];

/// Whether `spoken` leaves the text it is about alone: it asks something, or for text of its own.
/// What it asks for last counts: a change asked for after a question is a change. `false` promises
/// nothing: what the model says of it stands.
pub(crate) fn leaves_the_selection(spoken: &str) -> bool {
    let words = crate::script::normalize(ChineseScript::Simplified, spoken).to_lowercase().replace('’', "'");
    let mut clauses: Vec<Clause<'_>> = Vec::new();
    for clause in words.split_inclusive(ends_a_clause).map(Clause::read) {
        match clauses.last_mut() {
            // 「把时间改成四点，行吗」: the nod is about what came before.
            Some(before) if clause.words.is_empty() => before.marked |= clause.marked,
            _ if clause.words.is_empty() && !clause.asked => {}
            _ => clauses.push(clause),
        }
    }
    if clauses.iter().any(Clause::asks) {
        // 「什么意思，翻译一下」 asks for the meaning, twice.
        let meaning = clauses.iter().any(|clause| clause.asks() && clause.words.contains("意思"));
        return meaning || !clauses.last().is_some_and(Clause::demands_a_change);
    }
    let to_read = |clause: &Clause<'_>| {
        TO_READ.iter().any(|word| clause.words.contains(word))
            || TO_READ_EN.iter().any(|start| clause.words.starts_with(start))
            || ENDS_TO_READ.iter().any(|end| clause.words.ends_with(end))
    };
    let last_to_read = clauses.last().is_some_and(|clause| ENDS_TO_READ.iter().any(|end| clause.words.ends_with(end)));
    last_to_read || (clauses.iter().any(to_read) && !clauses.iter().any(Clause::changes))
}

fn ends_a_clause(c: char) -> bool {
    matches!(c, '，' | ',' | '。' | '.' | '！' | '!' | '？' | '?' | '；' | ';' | '、' | '\n')
}

/// One part of what was said, lower case and Simplified.
struct Clause<'a> {
    /// Without what only dresses it up.
    words: &'a str,
    /// An opening made a request of it.
    polite: bool,
    /// It ends in 吗.
    asked: bool,
    /// It ends in a question mark, or in words that ask for a nod.
    marked: bool,
}

impl<'a> Clause<'a> {
    fn read(text: &'a str) -> Self {
        let blank = |c: char| c.is_whitespace() || ends_a_clause(c) || matches!(c, '~' | '～' | '…');
        let mut marked = text.trim_end().ends_with(['？', '?']);
        let mut words = text.trim_matches(blank);
        let mut polite = false;
        loop {
            let opening = |list: &[&'static str]| {
                list.iter().find_map(|opening| {
                    let rest = words.strip_prefix(opening)?;
                    // 「just」 is no opening of 「justify」.
                    (!opening.is_ascii() || !rest.starts_with(|c: char| c.is_ascii_alphanumeric())).then_some(rest)
                })
            };
            let (rest, asks) = match (opening(&POLITE), opening(&FILLERS)) {
                (Some(rest), _) => (rest, true),
                (None, Some(rest)) => (rest, false),
                (None, None) => break,
            };
            // 「可以吗」 and 「好吗」 alone are the question itself.
            if rest.trim_matches(blank).chars().count() < 2 {
                break;
            }
            polite |= asks;
            words = rest.trim_start_matches(blank);
        }
        while let Some(rest) = ENDINGS.iter().find_map(|ending| words.strip_suffix(ending)) {
            words = rest.trim_end_matches(blank);
        }
        let mut asked = false;
        if NODS_ALONE.contains(&words) {
            // With nothing before it, it asks about the text itself.
            asked = marked;
            words = "";
        } else if let Some(rest) = NODS.iter().find_map(|nod| words.strip_suffix(nod)) {
            // 「写得好吗」 asks about the text.
            asked = rest.ends_with('得') || rest.is_empty();
            marked = true;
            words = rest.trim_end_matches(blank);
        } else if let Some(rest) = words.strip_suffix(['吗', '么']).filter(|rest| !rest.ends_with(['什', '怎', '这', '那'])) {
            asked = true;
            words = rest;
        }
        Self { words, polite, asked, marked }
    }

    /// It is a question: by its words, or by how it ends unless what it asks for is a change.
    fn asks(&self) -> bool {
        let first = self.words.split_whitespace().next().unwrap_or_default();
        if self.has_a_question_word() || QUESTIONS_EN.contains(&first) || self.words.ends_with('呢') {
            return true;
        }
        let opening = self.words.trim_start_matches(['¿', '¡']);
        if POLITE_WITHIN.iter().any(|word| self.words.contains(word)) || POLITE_ELSEWHERE.iter().any(|start| opening.starts_with(start)) {
            return false;
        }
        if self.words.ends_with(['か', '까']) {
            return true;
        }
        if !self.changes() {
            return self.asked || self.marked;
        }
        // 「可以改短一点吗」 and 「改短一点，好吗」 ask for a change; 「这样改可以吗」 asks about one.
        !self.polite && (self.asked || (self.marked && !self.starts_with_a_change()))
    }

    /// It has a word that asks something: not one that means everyone, and not one in what the text
    /// is to ask (「加一句问他什么时候有空」).
    fn has_a_question_word(&self) -> bool {
        let words = match self.words.split_once('问') {
            Some((before, _)) if self.starts_with_a_change() => before,
            _ => self.words,
        };
        let words = NOT_ASKED.iter().fold(words.to_owned(), |words, phrase| words.replace(phrase, ""));
        QUESTIONS.iter().any(|word| words.contains(word))
    }

    /// It tells the assistant to change the text, by itself or after the question it opens with.
    fn demands_a_change(&self) -> bool {
        let demands = |clause: &Self| {
            clause.changes()
                && !clause.asks()
                && !ENDS_TO_READ.iter().any(|end| clause.words.ends_with(end))
                && (clause.starts_with_a_change() || (clause.polite && !TO_READ.iter().any(|word| clause.words.contains(word))))
        };
        demands(self)
            || AND_THEN.iter().any(|and| {
                self.words.rsplit_once(and).is_some_and(|(before, after)| {
                    // 「合并」 is one word.
                    !before.ends_with('合') && !after.is_empty() && demands(&Clause::read(after))
                })
            })
    }

    /// It has a word of a change in it.
    fn changes(&self) -> bool {
        CHANGES.iter().any(|word| self.words.contains(word))
            || self.words.starts_with(['把', '将']) && self.words.contains(['成', '为'])
            || ["write it", "write this", "write that", "write in"].iter().any(|start| self.words.starts_with(start))
            || self.words.split(|c: char| !c.is_ascii_alphanumeric()).any(|word| CHANGES_EN.contains(&word))
    }

    fn starts_with_a_change(&self) -> bool {
        let first = self.words.split_whitespace().next().unwrap_or_default();
        self.words.starts_with(['把', '将']) || CHANGES.iter().any(|word| self.words.starts_with(word)) || CHANGES_EN.contains(&first)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Asked about a selection with one model or another, each of these came back as a rewrite now
    /// and then, which took the selection's place.
    #[test]
    fn regression_a_question_about_the_selection_leaves_it_alone() {
        for spoken in [
            "这段是什么意思",
            "有没有错别字",
            "有错别字吗？",
            "语气会不会太重",
            "语气客气吗",
            "这样写合适吗",
            "这样改可以吗",
            "这样改，可以吗？",
            "写得好吗",
            "写得好不好？",
            "这样行么",
            "读起来通顺吗",
            "你觉得语气重吗",
            "能看懂吗",
            "可以吗",
            "这句话用英文怎么说",
            "日语怎么讲",
            "哪里可以改进",
            "帮我看看哪里需要改",
            "谁负责回滚",
            "大概多少字",
            "会议是几点",
            "李雷负责啥",
            "这么说是不是太生硬了",
            "那标题呢",
            "请问灰度发布的意思",
            "這段話有沒有錯字",
            "語氣會不會太重",
            "這樣寫可以嗎",
            "这段太长了，读者会看吗？",
            "What does this mean?",
            "what's wrong with it",
            "is this polite enough",
            "Does this sound rude?",
            "any typos here",
            "how should I reply",
            "can this be misread",
            "Is this correct?",
            "これは丁寧ですか",
        ] {
            assert!(leaves_the_selection(spoken), "{spoken}");
        }
    }

    #[test]
    fn a_request_for_text_of_its_own_leaves_the_selection_alone() {
        for spoken in [
            "帮我写一个回复",
            "写一段拒绝他的话",
            "帮我想个标题",
            "起个名字",
            "回复他说我同意",
            "总结一下要点",
            "用一句话概括",
            "提取里面的时间",
            "列出要点",
            "给点修改建议",
            "能不能帮我写封邮件回他",
            "帮我總結一下",
            "检查一下语法",
            "解释一下",
            "summarize this",
            "Could you draft a reply?",
            "please write a short answer",
            "tell me the deadline",
            "check the grammar",
        ] {
            assert!(leaves_the_selection(spoken), "{spoken}");
        }
    }

    /// Everything that asks for a change goes by what the model says, however politely it is put.
    #[test]
    fn a_request_for_a_change_is_the_models_to_judge() {
        for spoken in [
            "改得正式一点",
            "翻译成英文",
            "翻译成英文？",
            "缩短一半",
            "整理成列表",
            "语气客气一些",
            "把错别字改一下",
            "把第二句删掉",
            "最后加一句感谢的话",
            "重新写一下",
            "重写一遍",
            "扩写一下",
            "缩写一下",
            "用英文写一遍",
            "太啰嗦了精简一下",
            "写得有说服力一点",
            "说得委婉点",
            "再短一点",
            "第一句不要了",
            "转成繁体",
            "写成通知的样子",
            "把回复改得客气一点",
            "把这段概括成一句话",
            "检查并改正错别字",
            "看看这段，改得正式一点",
            "能不能改得简洁一点",
            "能不能短一点？",
            "可以帮我翻译成英文吗",
            "可以帮我翻译成英文吗？",
            "你能把它改短吗",
            "这段太长了，能改短一点吗？",
            "改短一点好吗",
            "把时间改成四点，行吗？",
            "麻烦润色一下，谢谢",
            "這段改短一點",
            "可以翻譯成英文嗎",
            "make it shorter",
            "Can you make this shorter?",
            "could you please translate it into French?",
            "Could you write it in French?",
            "rewrite it more formally",
            "check and fix the grammar",
            "please fix the typos",
            "sound more friendly",
            "justify the text",
            "",
            "。",
        ] {
            assert!(!leaves_the_selection(spoken), "{spoken}");
        }
    }

    /// Each of these was read as a question for a question word somewhere in it, or for how it ends:
    /// the rewrite it asks for was held back, and the model was told to answer instead.
    #[test]
    fn regression_a_request_for_a_change_beside_a_question_is_a_request() {
        for spoken in [
            "看看有没有错别字，有的话帮我改掉",
            "有没有错别字有的话改掉",
            "检查一下有没有错别字并改正",
            "这段是不是太长了，帮我精简一下",
            "这段是不是太长了？精简一下。",
            "语气会不会太重，改得客气一点",
            "语气会不会太重，把回复改得客气一点",
            "加一句问他什么时候有空",
            "改成谁都能看懂的话",
            "改短一点，好吧？",
            "改短一点，行？",
            "這段是不是太長了，幫我精簡一下",
            "Where it says Tuesday, change it to Thursday.",
            "Is this too long? Make it shorter.",
            "Make it shorter, okay?",
            "Can we make this shorter?",
            "もっと短くしてもらえますか",
            "英語に翻訳してくれますか。",
            "短くしてくれる？",
            "英語にできますか",
            "더 짧게 해 줄 수 있을까",
            "더 짧게 해 주세요",
            "¿Puedes hacerlo más corto?",
            "Peux-tu raccourcir ce texte ?",
            "Kannst du das kürzer machen?",
        ] {
            assert!(!leaves_the_selection(spoken), "{spoken}");
        }
    }

    /// The question is what is asked last, or the change is only what it is about.
    #[test]
    fn a_question_that_names_a_change_is_still_a_question() {
        for spoken in [
            "把时间改成四点，是不是更好",
            "改成什么样比较好",
            "翻译成英文怎么说",
            "换成哪个词更合适",
            "加一句会不会更好",
            "一些词是什么意思",
            "这句话什么意思，翻译一下",
            "哪里不好，给点修改建议",
            "哪些可以合并",
            "OK？",
            "这样写好吧？",
            "これはどういう意味ですか",
            "이거 무슨 뜻입니까",
            "¿Qué significa esto?",
            "Est-ce que c'est poli ?",
            "Ist das höflich?",
        ] {
            assert!(leaves_the_selection(spoken), "{spoken}");
        }
    }
}
